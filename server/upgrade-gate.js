import { db } from './db.js';
import { leafTasks } from './domain.js';
import { closeCheck, pendingAcceptanceCount } from './project-state-machine.js';
import { p5Config } from './artifact-service.js';
import { p5GateMode } from './p5-flags.js';

/**
 * P5 项目完成门禁（契约 §7）：
 * 软件未停用 → 版本已评审 → 制品 ready + 签名 → 项目 completed / 叶子全验收 / 结项无 error → 通道空闲。
 * 例外只允许 in_progress/on_hold 且“任务全验收、仅差结项”，需 upgrade:override_gate + 原因，且仍走审批。
 * 门禁结果写入发布单 projectGate 快照；部署前重算。
 */

const OVERRIDABLE_CODES = ['PROJECT_NOT_COMPLETED', 'ACCEPTANCE_PENDING', 'CLOSE_CHECK_FAILED'];

function issue(code, message, { overridable = false, fatal = false, label = '', count = 0 } = {}) {
  return { code, label: label || code, message, overridable, fatal, count };
}

function activeReleaseOf({ softwareId, channel, platform, releaseId }) {
  return db
    .prepare(
      `SELECT id, code, status FROM upgradeReleases
       WHERE softwareId = ? AND channel = ? AND platform = ? AND status IN ('approved', 'deploying', 'paused')
         AND id != ? LIMIT 1`
    )
    .get(Number(softwareId), channel, platform, Number(releaseId) || 0);
}

function openP0Issues(projectId) {
  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM issues
         WHERE projectId = ? AND severity = 'P0' AND status NOT IN ('resolved', 'closed')`
      )
      .get(Number(projectId)).count || 0
  );
}

function signatureRequiredFor({ channel, signatureMode }) {
  if (signatureMode === 'none') return false;
  if (signatureMode === 'required') return true;
  return channel === 'stable';
}

/**
 * 计算门禁。返回结构可直接落 projectGate：
 * { ok, mode, errors, warnings, override, project, closeCheck, artifact, checkedAt }
 */
export function evaluateUpgradeGate(release, context = {}) {
  const mode = p5GateMode();
  const errors = [];
  const warnings = [];
  const stamp = new Date().toISOString();
  const permissions = Array.isArray(context.permissions) ? context.permissions : [];
  const overrideRequested = context.override === true;
  const overrideReason = String(context.reason || '').trim();

  const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(Number(release.softwareId));
  const version = db
    .prepare('SELECT * FROM softwareVersions WHERE id = ? AND softwareId = ?')
    .get(Number(release.versionId), Number(release.softwareId));
  const artifact = release.artifactId
    ? db.prepare('SELECT * FROM softwareArtifacts WHERE id = ?').get(Number(release.artifactId))
    : null;

  if (!software) errors.push(issue('SOFTWARE_RETIRED', '软件不存在或已删除', { fatal: true }));
  else if (software.status === 'retired') {
    errors.push(issue('SOFTWARE_RETIRED', '软件已停用，不能发布升级', { fatal: true }));
  }

  if (!version) {
    errors.push(issue('VERSION_NOT_APPROVED', '版本不存在或不属于该软件', { fatal: true }));
  } else if (!['approved', 'released'].includes(version.status)) {
    const labels = { pending: '待评审', reviewing: '评审中', rejected: '已驳回' };
    errors.push(
      issue('VERSION_NOT_APPROVED', `版本处于「${labels[version.status] || version.status}」，需评审通过后才能发布`, {
        fatal: true
      })
    );
  }

  if (!artifact) {
    errors.push(issue('ARTIFACT_NOT_READY', '发布单未绑定制品', { fatal: true }));
  } else {
    if (artifact.status !== 'ready') {
      errors.push(
        issue('ARTIFACT_NOT_READY', `制品状态为 ${artifact.status}，不能发布`, { fatal: true })
      );
    }
    if (!artifact.sha256) {
      errors.push(issue('ARTIFACT_NOT_READY', '制品缺少 SHA-256，请重新上传', { fatal: true }));
    }
    if (Number(artifact.versionId) !== Number(release.versionId)) {
      errors.push(issue('ARTIFACT_MISMATCH', '制品与发布单版本不一致', { fatal: true }));
    }
    if (release.platform && artifact.platform !== release.platform) {
      errors.push(issue('ARTIFACT_MISMATCH', '制品平台与发布单平台不一致', { fatal: true }));
    }
    const signatureMode = String(p5Config('artifactSignatureMode', 'optional'));
    if (signatureRequiredFor({ channel: release.channel, signatureMode }) && !artifact.signature) {
      errors.push(
        issue(
          'ARTIFACT_SIGNATURE_REQUIRED',
          `通道 ${release.channel} 要求制品签名（签名模式 ${signatureMode}）`,
          { fatal: true }
        )
      );
    }
  }

  const projectId = release.projectId || version?.projectId || null;
  // 契约 §7 规则 4：平台通用软件允许发布，无项目归属默认只告警（upgradeRequireProject=0）；
  // 配置为 1 的严格模式下才作为致命错误拦截。
  const requireProject = String(p5Config('upgradeRequireProject', '0')) === '1';
  let project = null;
  let close = null;
  if (!projectId) {
    const entry = issue(
      'PROJECT_MISSING',
      requireProject
        ? '发布单未关联项目，禁止发布；请从项目交付登记版本或指定项目'
        : '无项目归属，按平台通用软件放行；审批人可见此提示',
      { label: '无项目归属', fatal: requireProject, overridable: false }
    );
    if (requireProject) errors.push(entry);
    else warnings.push(entry);
  } else {
    project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
    if (!project) {
      const entry = issue(
        'PROJECT_MISSING',
        requireProject
          ? '发布单关联的项目不存在，禁止发布；请重新绑定项目'
          : '发布单关联的项目不存在，按无项目归属处理',
        { label: '项目不存在', fatal: requireProject, overridable: false }
      );
      if (requireProject) errors.push(entry);
      else warnings.push(entry);
    }
  }

  if (project && mode !== 'off') {
    if (project.status === 'aborted') {
      errors.push(issue('PROJECT_ABORTED', '项目已中止，禁止发布升级', { fatal: true }));
    } else if (project.status === 'completed') {
      // 通过
    } else if (project.status === 'planning') {
      errors.push(
        issue('PROJECT_NOT_COMPLETED', '项目仍在规划中，未启动不能发布', { fatal: true })
      );
    } else {
      const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
      const leaves = leafTasks(tasks);
      const unfinished = leaves.filter((task) => Number(task.confirmedProgress ?? task.progress) < 100);
      const pending = pendingAcceptanceCount(project.id);
      close = closeCheck(project.id);
      const blockingErrors = close.errors.filter(
        (item) => !['TASK_UNFINISHED', 'ACCEPTANCE_PENDING'].includes(item.code)
      );
      errors.push(
        issue('PROJECT_NOT_COMPLETED', `项目状态为「${project.status}」，未完成不能发布`, {
          overridable: true,
          label: '项目未完成'
        })
      );
      if (unfinished.length || pending) {
        errors.push(
          issue(
            'ACCEPTANCE_PENDING',
            `${unfinished.length} 个叶子任务未完成，${pending} 条验收待处理`,
            { overridable: true, label: '验收未完成', count: unfinished.length + pending }
          )
        );
      }
      if (blockingErrors.length) {
        errors.push(
          issue(
            'CLOSE_CHECK_FAILED',
            `结项检查未通过：${blockingErrors.map((item) => item.message).join('；')}`,
            { overridable: true, label: '结项检查未通过', count: blockingErrors.length }
          )
        );
      }
      warnings.push(
        ...close.warnings.map((item) =>
          issue(item.code, item.message, { label: item.label, count: item.count })
        )
      );

      // override 条件：任务全部 100%、无待验收、结项 error 只剩在途审批
      const overrideEligible =
        ['in_progress', 'on_hold'].includes(project.status) &&
        unfinished.length === 0 &&
        pending === 0 &&
        blockingErrors.every((item) => item.code === 'APPROVAL_IN_PROGRESS');
      for (const item of errors) {
        if (item.code === 'PROJECT_NOT_COMPLETED' || item.code === 'ACCEPTANCE_PENDING') {
          item.overridable = overrideEligible;
        }
      }
    }

    const p0 = openP0Issues(project.id);
    if (p0) {
      const blocking = String(p5Config('upgradeBlockOnP0Issues', '0')) === '1';
      const entry = issue('P0_ISSUES_OPEN', `${p0} 个 P0 Issue 未闭环`, {
        overridable: true,
        label: 'P0 Issue 未闭环',
        count: p0
      });
      if (blocking) errors.push(entry);
      else warnings.push(entry);
    }
  }

  const busy = activeReleaseOf({
    softwareId: release.softwareId,
    channel: release.channel,
    platform: release.platform,
    releaseId: release.id
  });
  if (busy) {
    errors.push(
      issue('CHANNEL_BUSY', `通道 ${release.channel}/${release.platform} 已有生效发布 ${busy.code}`, {
        fatal: true,
        label: '通道占用'
      })
    );
  }

  const hasPermission = permissions.includes('upgrade:override_gate');
  const allOverridable = errors.length > 0 && errors.every((item) => item.overridable);
  let overrideApplied = false;
  // off 只跳过项目门禁检查，不代表可以放行制品/软件/通道类致命错误
  if (overrideRequested && errors.length && mode !== 'off') {
    if (mode !== 'strict' && hasPermission && overrideReason.length >= 5 && allOverridable) {
      overrideApplied = true;
    }
  }
  if (overrideApplied) {
    for (const item of errors) warnings.push({ ...item, overridden: true, fatal: false });
    errors.length = 0;
  }

  return {
    ok: errors.length === 0,
    mode,
    errors,
    warnings,
    override: {
      requested: overrideRequested,
      applied: overrideApplied,
      allowed: mode === 'override' && hasPermission && allOverridable && overrideReason.length >= 5,
      reason: overrideReason,
      actorHasPermission: hasPermission
    },
    project: project
      ? { id: project.id, code: project.code, name: project.name, status: project.status }
      : null,
    projectId: project?.id ?? projectId ?? null,
    closeCheck: close
      ? { ok: close.ok, errors: close.errors, warnings: close.warnings, taskStats: close.taskStats }
      : null,
    artifact: artifact
      ? {
          id: artifact.id,
          platform: artifact.platform,
          status: artifact.status,
          sha256: artifact.sha256,
          signature: Boolean(artifact.signature),
          signatureAlgo: artifact.signatureAlgo
        }
      : null,
    checkedAt: stamp
  };
}

export { OVERRIDABLE_CODES };
