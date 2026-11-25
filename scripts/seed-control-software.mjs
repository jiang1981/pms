import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { offsetDate, offsetIso } from '../server/date.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const dbPath = path.join(rootDir, 'data', 'pms.db');
const backupDir = path.join(rootDir, 'data', 'backups');

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function pad(value) {
  return String(value).padStart(2, '0');
}

function backupDatabase() {
  fs.mkdirSync(backupDir, { recursive: true });
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let target = path.join(backupDir, `pms-before-control-software-${stamp}.db`);
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupDir, `pms-before-control-software-${stamp}-${suffix}.db`);
    suffix += 1;
  }
  // VACUUM INTO 生成一致性快照，避免直接拷贝 WAL 文件时拿到写了一半的数据
  db.exec(`VACUUM INTO '${target.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  return target;
}

function nextSoftwareCode() {
  const year = new Date().getFullYear();
  const rows = db.prepare('SELECT code FROM controlSoftware').all();
  const pattern = new RegExp(`^SW-${year}-(\\d+)$`);
  const highest = rows.reduce((max, row) => {
    const match = row.code?.match(pattern);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `SW-${year}-${String(highest + 1).padStart(3, '0')}`;
}

// 版本状态沿用 SOFTWARE_VERSION_STATUS 现有枚举：pending / approved / rejected / released
const SOFTWARE_SEEDS = [
  {
    name: 'Ignition 集中监控平台',
    category: 'SCADA',
    vendor: 'Inductive Automation',
    currentVersion: '8.1.32',
    status: 'published',
    owner: '周扬',
    location: '一号产线 · 总装控制室',
    licenseType: '订阅授权',
    licenseExpiry: offsetDate(35),
    description:
      '总装段集中监控与报警平台，替代原 iFIX 部分画面，接入 6 台 PLC、2 条机器人线体的实时数据与历史趋势。',
    createdAt: offsetIso(-380, 9, 40),
    updatedAt: offsetIso(-18, 16, 20),
    versions: [
      {
        version: '8.1.32',
        releaseDate: offsetDate(-18),
        releasedAt: offsetIso(-18, 16, 20),
        status: 'released',
        notes: '完成总装段画面迁移与报警分级配置，接入 6 台 PLC 的 OPC UA 实时通道。',
        operator: '周扬',
        projectName: '设备预测性维护平台一期建设'
      },
      {
        version: '8.1.28',
        releaseDate: offsetDate(-170),
        releasedAt: offsetIso(-170, 15, 10),
        status: 'released',
        notes: '第一阶段上线：总装控制室集中监控与班次报表，覆盖 3 条主线体。',
        operator: '周扬'
      },
      {
        version: '8.1.35',
        releaseDate: offsetDate(15),
        status: 'pending',
        notes: '计划升级到 8.1.35，启用新版趋势组件与报警短信通道。',
        operator: '周扬',
        risk: '升级需重启网关服务，预计监控中断 10 分钟，须避开交接班时段。',
        rollback: '保留 8.1.32 完整工程与网关配置备份，异常时回退并恢复历史库。'
      }
    ]
  },
  {
    name: 'PanelView Plus 操作终端',
    category: 'HMI',
    vendor: 'Rockwell Automation',
    currentVersion: '12.0',
    status: 'trial',
    owner: '顾行',
    location: '二号产线 · 包装段',
    licenseType: '永久授权',
    licenseExpiry: null,
    description: '包装段现场人机界面，负责灌装线启停、配方下发与故障复位，覆盖 3 条灌装线的操作终端。',
    createdAt: offsetIso(-310, 10, 10),
    updatedAt: offsetIso(-45, 17, 30),
    versions: [
      {
        version: '12.1',
        releaseDate: offsetDate(8),
        status: 'approved',
        notes: '新增配方双人确认与操作日志导出，评审通过后等待现场发布窗口。',
        operator: '顾行',
        reviewer: '罗川',
        reviewNote: '画面与操作权限符合现场要求，配方确认流程评审通过，安排在停产窗口发布。',
        reviewedAt: offsetIso(-2, 10, 40),
        risk: '配方确认逻辑变更涉及操作习惯，需提前对班组长做一次培训。',
        rollback: '保留 12.0 面板工程备份，异常时用存储卡恢复旧版运行文件。'
      },
      {
        version: '12.0',
        releaseDate: offsetDate(-45),
        releasedAt: offsetIso(-45, 17, 30),
        status: 'released',
        notes: '包装段终端统一升级至 12.0，配方权限收敛到班组长账号。',
        operator: '顾行'
      },
      {
        version: '11.0',
        releaseDate: offsetDate(-300),
        releasedAt: offsetIso(-300, 16, 0),
        status: 'released',
        notes: '包装段 HMI 首次上线，完成三线画面标准化与配方下发。',
        operator: '顾行'
      }
    ]
  },
  {
    name: 'CODESYS 控制器程序包',
    category: 'PLC 编程',
    vendor: 'CODESYS Group',
    currentVersion: 'V3.5.19',
    status: 'published',
    owner: '周扬',
    location: '全厂 · 工程站',
    licenseType: '永久授权',
    licenseExpiry: null,
    description: '基于 CODESYS 的控制器程序开发与版本管理，覆盖拧紧枪扭矩采集、产线联锁与安全回路程序。',
    createdAt: offsetIso(-350, 11, 0),
    updatedAt: offsetIso(-90, 15, 50),
    versions: [
      {
        version: 'V3.5.19',
        releaseDate: offsetDate(-90),
        releasedAt: offsetIso(-90, 15, 50),
        status: 'released',
        notes: '拧紧枪扭矩曲线采集周期由 50ms 优化至 20ms，补充超差曲线自动判定程序。',
        operator: '周扬',
        projectName: '完整流程测试22',
        requirementCode: 'REQ-2026-008'
      },
      {
        version: 'V3.5.18',
        releaseDate: offsetDate(-240),
        releasedAt: offsetIso(-240, 16, 30),
        status: 'released',
        notes: '产线联锁程序基线版本，统一各工位安全回路变量命名。',
        operator: '周扬'
      },
      {
        version: 'V3.5.20',
        releaseDate: offsetDate(20),
        status: 'pending',
        notes: '计划引入基于 EtherCAT 的新采集模块驱动，需同步更新 PLC 程序与网关配置。',
        operator: '周扬',
        risk: '驱动版本与现网 EtherCAT 从站兼容性未验证，可能影响扭矩数据采集。',
        rollback: '保留 V3.5.19 程序与从站配置备份，异常时回退到旧驱动。'
      }
    ]
  },
  {
    name: '工业边缘数据采集网关',
    category: '工业数据',
    vendor: '研华科技',
    currentVersion: '2.3',
    status: 'pending',
    owner: '林一',
    location: '数据采集服务器 · DMZ',
    licenseType: '订阅授权',
    licenseExpiry: offsetDate(120),
    description: '车间边缘侧数据采集网关，支持 Modbus TCP 与 OPC UA 协议转换，为数据中台提供设备运行数据。',
    createdAt: offsetIso(-260, 9, 20),
    updatedAt: offsetIso(-30, 16, 10),
    versions: [
      {
        version: '2.5',
        releaseDate: offsetDate(7),
        status: 'pending',
        notes: '计划升级网关固件至 2.5，新增断点续传与点位批量导入能力。',
        operator: '林一',
        risk: '固件升级期间采集会中断，需确认数据中台侧的补数策略。',
        rollback: '保留 2.3 固件与点位配置导出，异常时回退并重新导入点位。'
      },
      {
        version: '2.4',
        releaseDate: offsetDate(-30),
        status: 'rejected',
        notes: '升级到 2.4 以支持新增加的 Modbus 从站设备。',
        operator: '林一',
        risk: '新固件在高并发采集场景下的内存占用未做压测。',
        rollback: '回退至 2.3 固件并恢复网关配置备份。',
        reviewer: '顾行',
        reviewNote: '缺少 48 小时稳定性压测数据，补充采集峰值与内存占用记录后重新提交。',
        reviewedAt: offsetIso(-28, 11, 0)
      },
      {
        version: '2.3',
        releaseDate: offsetDate(-30),
        releasedAt: offsetIso(-30, 16, 10),
        status: 'released',
        notes: '完成园区 A/B 栋计量表接入，支持 Modbus TCP 批量采集与断线重连。',
        operator: '林一',
        projectName: '园区能耗分析平台一期建设'
      }
    ]
  }
];

const insertSoftware = db.prepare(`
  INSERT INTO controlSoftware
  (code, name, category, vendor, currentVersion, status, owner, location, licenseType,
   licenseExpiry, description, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertVersion = db.prepare(`
  INSERT INTO softwareVersions
  (softwareId, version, releaseDate, notes, operator, status, risk, rollback,
   reviewer, reviewNote, reviewedAt, releasedAt, createdAt, projectId)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const findSoftware = db.prepare('SELECT id, code, name FROM controlSoftware WHERE name = ?');
const findVersion = db.prepare('SELECT id FROM softwareVersions WHERE softwareId = ? AND version = ?');
const findProject = db.prepare('SELECT id, name FROM projects WHERE name = ?');
const linkProject = db.prepare('UPDATE softwareVersions SET projectId = ? WHERE id = ? AND projectId IS NULL');
const findRequirement = db.prepare('SELECT id, code FROM requirements WHERE code = ?');
const linkRequirement = db.prepare(
  'UPDATE requirements SET softwareVersionId = ? WHERE id = ? AND softwareVersionId IS NULL'
);

const backupPath = backupDatabase();
console.log(`数据库已备份：${path.relative(rootDir, backupPath)}`);

const report = {
  softwareCreated: 0,
  softwareSkipped: 0,
  versionsCreated: 0,
  versionsSkipped: 0,
  projectLinks: 0,
  missingProjects: [],
  missingRequirements: [],
  requirementLinks: 0,
  createdSoftware: [],
  createdVersions: []
};

db.exec('BEGIN');
try {
  for (const seed of SOFTWARE_SEEDS) {
    const existing = findSoftware.get(seed.name);
    let softwareId;
    let code;
    if (existing) {
      softwareId = Number(existing.id);
      code = existing.code;
      report.softwareSkipped += 1;
    } else {
      code = nextSoftwareCode();
      const result = insertSoftware.run(
        code,
        seed.name,
        seed.category,
        seed.vendor,
        seed.currentVersion,
        seed.status,
        seed.owner,
        seed.location,
        seed.licenseType,
        seed.licenseExpiry,
        seed.description,
        seed.createdAt,
        seed.updatedAt
      );
      softwareId = Number(result.lastInsertRowid);
      report.softwareCreated += 1;
      report.createdSoftware.push({ id: softwareId, code, name: seed.name });
    }

    for (const version of seed.versions) {
      let versionId;
      const existsVersion = findVersion.get(softwareId, version.version);
      if (existsVersion) {
        versionId = Number(existsVersion.id);
        report.versionsSkipped += 1;
      } else {
        let projectId = null;
        if (version.projectName) {
          const project = findProject.get(version.projectName);
          if (project) projectId = Number(project.id);
          else report.missingProjects.push(version.projectName);
        }
        const status = version.status || 'released';
        const result = insertVersion.run(
          softwareId,
          version.version,
          version.releaseDate,
          version.notes || '',
          version.operator || seed.owner,
          status,
          version.risk || '',
          version.rollback || '',
          version.reviewer || null,
          version.reviewNote || '',
          version.reviewedAt || null,
          version.releasedAt || null,
          version.createdAt || seed.updatedAt,
          projectId
        );
        versionId = Number(result.lastInsertRowid);
        report.versionsCreated += 1;
        report.createdVersions.push({
          softwareName: seed.name,
          version: version.version,
          status,
          projectName: version.projectName || ''
        });
        if (projectId) report.projectLinks += 1;
      }

      if (version.requirementCode) {
        const requirement = findRequirement.get(version.requirementCode);
        if (!requirement) {
          report.missingRequirements.push(version.requirementCode);
        } else if (Number(linkRequirement.run(versionId, requirement.id).changes) > 0) {
          report.requirementLinks += 1;
        }
      }
    }
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

console.log('== 本次执行结果 ==');
console.log(
  `新增软件 ${report.softwareCreated} 条，跳过已存在 ${report.softwareSkipped} 条；` +
    `新增版本 ${report.versionsCreated} 条，跳过已存在 ${report.versionsSkipped} 条。`
);
console.log(`新关联项目 ${report.projectLinks} 处，新关联需求 ${report.requirementLinks} 处。`);
if (report.missingProjects.length) {
  console.log(`未找到项目，已跳过关联：${Array.from(new Set(report.missingProjects)).join('、')}`);
}
if (report.missingRequirements.length) {
  console.log(
    `未找到需求，已跳过关联：${Array.from(new Set(report.missingRequirements)).join('、')}`
  );
}
for (const software of report.createdSoftware) {
  console.log(`新增软件：${software.code} ${software.name}`);
}
for (const version of report.createdVersions) {
  console.log(
    `新增版本：${version.softwareName} v${version.version}（${version.status}）` +
      (version.projectName ? ` · 关联项目「${version.projectName}」` : '')
  );
}
if (!report.softwareCreated && !report.versionsCreated && !report.requirementLinks) {
  console.log('没有需要新增的工控软件数据，脚本已幂等退出。');
}

const summary = db
  .prepare(
    `SELECT s.code, s.name, s.category, s.status, s.currentVersion,
            COUNT(v.id) AS versionCount,
            SUM(CASE WHEN v.projectId IS NOT NULL THEN 1 ELSE 0 END) AS linkedVersions
     FROM controlSoftware s
     LEFT JOIN softwareVersions v ON v.softwareId = s.id
     WHERE s.id IN (${SOFTWARE_SEEDS.map(() => '?').join(',')})
     GROUP BY s.id
     ORDER BY s.id`
  )
  .all(...SOFTWARE_SEEDS.map((seed) => findSoftware.get(seed.name)?.id).filter(Boolean));
console.log('== 工控软件数据概览 ==');
for (const row of summary) {
  console.log(
    `${row.code} ${row.name}（${row.category}）· ${row.status} · 当前 ${row.currentVersion} · ` +
      `${row.versionCount} 个版本 · ${row.linkedVersions || 0} 个关联项目`
  );
}

db.close();
