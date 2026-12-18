import express from 'express';
import { db } from './db.js';
import { workspaceEnabled } from './p25-flags.js';
import {
  cloneRepo,
  createWorkspace,
  destroyWorkspace,
  getWorkspace,
  listFiles,
  readFile,
  repositoryView,
  searchCode,
  submitDesign,
  writeFile
} from './workspace-service.js';

/**
 * P2.5 临时工作区接口（契约 pms-workspace-contract §4.4）：
 * - 只接受 Bearer 令牌身份（每用户 pms_pat_），工具参数不能覆盖操作人；
 * - 令牌域 workspace:read / workspace:write 由 enforceTokenScopes 统一裁剪；
 * - 总开关 PMS_P25_WORKSPACE 默认关闭，关闭时统一 404 FEATURE_DISABLED；
 * - 只做文件系统与 Git 只读操作，不执行 shell/构建/测试，不接受任意路径与任意 URL。
 */

const wrap = (handler) => (req, res, next) => {
  try {
    const result = handler(req, res);
    if (result && typeof result.catch === 'function') result.catch(next);
  } catch (error) {
    next(error);
  }
};

const tokenOnly = (req, res, next) => {
  if (req.authMode !== 'token' || !req.user) {
    return res.status(401).json({
      message: '临时工作区只接受 Bearer 令牌身份，请使用 pms_pat_ 令牌',
      code: 'WORKSPACE_TOKEN_REQUIRED'
    });
  }
  next();
};

const requireEnabled = (req, res, next) => {
  if (!workspaceEnabled()) {
    return res.status(404).json({
      message: '临时工作区未启用（PMS_P25_WORKSPACE=0）',
      code: 'FEATURE_DISABLED'
    });
  }
  next();
};

export function createWorkspaceRouter() {
  const router = express.Router();
  router.use(tokenOnly);
  router.use(requireEnabled);

  /** 列出 allowlist 仓库（只读） */
  router.get(
    '/repositories',
    wrap((req, res) => {
      const rows = db
        .prepare('SELECT * FROM codeRepositories WHERE enabled = 1 ORDER BY key ASC')
        .all();
      res.json({ repositories: rows.map(repositoryView) });
    })
  );

  /** 创建临时工作区 */
  router.post(
    '/',
    wrap((req, res) => {
      const body = req.body || {};
      const job = createWorkspace(req, {
        requirementId: body.requirementId,
        repoKey: body.repoKey,
        branch: body.branch,
        ttlMinutes: body.ttlMinutes
      });
      res.status(201).json({ job });
    })
  );

  /** 查看状态、剩余时间与配额 */
  router.get(
    '/:jobKey',
    wrap((req, res) => {
      res.json({ job: getWorkspace(req, req.params.jobKey) });
    })
  );

  /** 主动销毁并清理 */
  router.delete(
    '/:jobKey',
    wrap((req, res) => {
      res.json(destroyWorkspace(req, req.params.jobKey, { reason: '用户主动销毁' }));
    })
  );

  /** 浅克隆指定分支 */
  router.post(
    '/:jobKey/clone',
    wrap(async (req, res) => {
      const body = req.body || {};
      const result = await cloneRepo(req, req.params.jobKey, {
        repoKey: body.repoKey,
        branch: body.branch
      });
      res.json(result);
    })
  );

  /** 浏览 repo/ 与 design/ */
  router.get(
    '/:jobKey/files',
    wrap((req, res) => {
      res.json(
        listFiles(req, req.params.jobKey, {
          path: req.query.path,
          depth: req.query.depth,
          limit: req.query.limit
        })
      );
    })
  );

  /** 关键词检索（按字面匹配，不支持正则） */
  router.get(
    '/:jobKey/search',
    wrap((req, res) => {
      res.json(
        searchCode(req, req.params.jobKey, {
          query: req.query.query,
          glob: req.query.glob,
          maxResults: req.query.maxResults
        })
      );
    })
  );

  /** 读取文本文件 */
  router.get(
    '/:jobKey/file',
    wrap((req, res) => {
      res.json(
        readFile(req, req.params.jobKey, {
          path: req.query.path,
          maxBytes: req.query.maxBytes
        })
      );
    })
  );

  /** 写设计稿（仅 design/） */
  router.put(
    '/:jobKey/file',
    wrap((req, res) => {
      const body = req.body || {};
      res.json(
        writeFile(req, req.params.jobKey, {
          path: body.path,
          content: body.content,
          mode: body.mode
        })
      );
    })
  );

  /** 回传设计稿：只生成需求草稿附件，人工确认后才能提交评审 */
  router.post(
    '/:jobKey/submit-design',
    wrap((req, res) => {
      const body = req.body || {};
      res.json(
        submitDesign(req, req.params.jobKey, {
          title: body.title,
          summary: body.summary,
          artifactPaths: body.artifactPaths
        })
      );
    })
  );

  return router;
}
