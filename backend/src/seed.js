import { hashKey, hashPassword } from './auth.js';
import { writeAudit } from './audit.js';
import { createCaliber, addCaliberVersion } from './calibers.js';
import { getDb } from './db.js';
import { addVersion, createMaterial } from './materials.js';
import { insertFrozenConclusion } from './report.js';
import { nowStamp } from './util.js';

export const DEMO_API_KEY = 'ikqa-demo-open-key';

const adminActor = () => {
  const row = getDb().prepare(`SELECT * FROM users WHERE username = 'admin'`).get();
  return { id: row.id, role: row.role, display_name: row.display_name, displayName: row.display_name };
};

export function seedIfEmpty() {
  if (getDb().prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return false;
  seedAll();
  return true;
}

function seedAll() {
  const db = getDb();
  const stamp = nowStamp();
  const people = [
    ['admin', 'Admin@123', '陈屿', 'admin', '平台处'],
    ['editor', 'Editor@123', '林知', 'knowledge_admin', '知识处'],
    ['analyst', 'Analyst@123', '赵析', 'analyst', '分析处'],
    ['staff', 'Staff@123', '苏衡', 'staff', '窗口处']
  ];
  const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, display_name, role, department, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'active', ?)
  `);
  for (const [username, password, name, role, department] of people) {
    insertUser.run(username, hashPassword(password), name, role, department, stamp);
  }
  const actor = adminActor();
  writeAudit({ actor, action: '初始化', targetType: 'system', targetId: 'seed', detail: '初始化四个演示角色，未记录口令', ip: 'local' });

  const definitions = [
    ['HIT', '命中', '在提问人授权范围内，检索最高匹配分大于等于 0.60，且至少命中一个长度不少于 4 的关键词或不少于两个关键词，答案含段落级或口径字段级引用。0.34 至命中阈值之间记为低置信。', JSON.stringify({ hitScore: 0.6, lowScore: 0.34 }), '2023-01-01', '初始统计口径'],
    ['ITEM', '知识条目', '状态为有效或修订中的材料计 1 条。已下线、已合并不计；同一材料的历史版本不重复计数。', '{}', '2023-01-01', '初始条目口径'],
    ['COVERAGE', '覆盖率', '统计周期内命中答案引用过的去重材料数，除以当前查看人可见的有效知识条目数。', '{}', '2023-01-01', '初始覆盖率口径']
  ];
  const insertStat = db.prepare(`
    INSERT INTO stat_definitions (code, version_no, name, definition, params, effective_from, change_note, created_by, created_at)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of definitions) insertStat.run(...item, actor.id, stamp);

  db.prepare('INSERT INTO api_clients (name, key_hash, created_at) VALUES (?, ?, ?)').run('演示办公渠道', hashKey(DEMO_API_KEY), stamp);
  writeAudit({ actor, action: '开放接口登记', targetType: 'api_client', targetId: '演示办公渠道', detail: '登记演示密钥的哈希，明文仅在使用说明中出现', ip: 'local' });
}

export function seedDemoCorpus() {
  const db = getDb();
  const actor = adminActor();
  createCaliber(actor, {
    code: 'CAL-AU',
    name: '活跃用户',
    category: '业务口径',
    level: 'internal',
    definition: '近30个自然日内至少登录平台1次的注册用户且不含试用账号',
    scope: '统计处对外报表',
    effectiveFrom: '2023-01-01',
    changeNote: '建立活跃用户口径',
    createdAt: '2023-01-01 09:00:00'
  }, 'local');
  const au = db.prepare(`SELECT id FROM calibers WHERE code = 'CAL-AU'`).get();
  addCaliberVersion(actor, au.id, {
    definition: '近7个自然日内至少登录平台1次的注册用户且不含试用账号',
    scope: '统计处对外报表',
    effectiveFrom: '2025-01-01',
    changeNote: '统计窗口由30日调整为7日，试用账号仍不计入',
    createdAt: '2024-12-20 09:00:00'
  }, 'local');

  createCaliber(actor, {
    code: 'CAL-SHARE',
    name: '共享审批时限',
    category: '业务口径',
    level: 'internal',
    definition: '10个工作日',
    scope: '跨部门数据共享申请',
    effectiveFrom: '2024-01-01',
    changeNote: '建立共享审批时限',
    createdAt: '2024-01-01 09:00:00'
  }, 'local');
  const share = db.prepare(`SELECT id FROM calibers WHERE code = 'CAL-SHARE'`).get();
  addCaliberVersion(actor, share.id, {
    definition: '5个工作日',
    scope: '跨部门数据共享申请',
    effectiveFrom: '2025-06-01',
    changeNote: '审批时限由10个工作日调整为5个工作日',
    createdAt: '2025-05-20 09:00:00'
  }, 'local');

  createCaliber(actor, {
    code: 'CAL-ITEM',
    name: '知识条目',
    category: '业务口径',
    level: 'public',
    definition: '状态为有效或修订中的材料数且不含已下线和已合并材料，历史版本不重复计数',
    scope: '平台运营统计',
    effectiveFrom: '2023-01-01',
    changeNote: '建立知识条目口径',
    createdAt: '2023-01-01 09:30:00'
  }, 'local');

  createMaterial(actor, {
    title: '数据共享管理办法',
    category: '制度流程',
    level: 'internal',
    sourceType: 'online',
    force: true,
    createdAt: '2024-03-01 09:00:00',
    changeNote: '首次入库',
    content: `数据共享管理办法（2024年文本）\n第一条 为规范跨部门数据共享，制定本办法。\n第二条 本办法适用于澄江市政务数据中心组织的数据共享活动。\n第三条 共享审批时限是指10个工作日。跨部门数据共享须经数据管理部门备案。`
  }, 'local');
  const method = db.prepare(`SELECT id FROM materials WHERE title = '数据共享管理办法'`).get();
  addVersion(actor, method.id, {
    createdAt: '2025-06-01 09:00:00',
    changeNote: '依据澄数发〔2025〕12号缩短审批时限，并增加脱敏要求。历史文本保留为 v1。',
    content: `数据共享管理办法（2025年修订）\n第一条 为规范跨部门数据共享，制定本办法。\n第二条 本办法适用于澄江市政务数据中心组织的数据共享活动。\n第三条 共享审批时限是指5个工作日。跨部门数据共享须经数据管理部门审批。\n第四条 涉及个人信息的材料入库前须完成脱敏，未脱敏内容不得提交到不可控的外部服务。\n第五条 共享数据不得用于申请用途之外的目的。`
  }, 'local');

  createMaterial(actor, {
    title: '用户活跃统计口径-统计处说明',
    category: '业务口径',
    level: 'internal',
    sourceType: 'online',
    force: true,
    createdAt: '2024-02-01 10:00:00',
    content: `统计处说明\n活跃用户是指近30个自然日内至少登录平台1次的注册用户且不含试用账号。\n统计范围为本市政务用户。若与其他处室原文不一致，应同时保留并注明出处。`
  }, 'local');
  createMaterial(actor, {
    title: '用户活跃统计口径-产品处说明',
    category: '业务口径',
    level: 'internal',
    sourceType: 'online',
    force: true,
    createdAt: '2025-02-01 10:00:00',
    content: `产品处说明\n活跃用户是指近7个自然日内至少登录平台1次的注册用户且包含试用账号。\n该说法与统计处材料不一致，两处原文都要保留，不能只选择其中一处。`
  }, 'local');
  createMaterial(actor, {
    title: '2025年第三季度运行会纪要',
    category: '会议纪要',
    level: 'internal',
    sourceType: 'online',
    force: true,
    createdAt: '2025-10-08 15:00:00',
    content: `2025年第三季度运行会纪要\n会议确认现行数据共享审批按2025年修订文本执行。\n截至2025年9月，知识条目128条，季度提问量3460次，命中率81%。\n纪要只记录会上已核对的数字，会后不另行补数。`
  }, 'local');
  createMaterial(actor, {
    title: '2025年9月平台运行数据表',
    category: '数据表',
    level: 'internal',
    sourceType: 'file',
    fileName: '2025年9月平台运行数据表.csv',
    force: true,
    createdAt: '2025-10-09 09:00:00',
    units: [
      { location: '运行数据 第1行', content: '指标 | 数值 | 统计截至' },
      { location: '运行数据 第2行', content: '知识条目 | 128 | 2025-09-30' },
      { location: '运行数据 第3行', content: '季度提问量 | 3460 | 2025-09-30' },
      { location: '运行数据 第4行', content: '命中率 | 81% | 2025-09-30' }
    ]
  }, 'local');
  createMaterial(actor, {
    title: '知识中台产品简介',
    category: '产品资料',
    level: 'public',
    sourceType: 'webpage',
    force: true,
    createdAt: '2025-01-15 11:00:00',
    content: `知识中台产品简介\n本平台用于集中管理制度、口径、纪要和数据表，支持自然语言提问，并在答案中给出材料名称和段落位置。\n授权范围内没有依据时，会明确告知未查询到相关知识点，不会编造结论。`
  }, 'local');
  createMaterial(actor, {
    title: '专项工作内部安排',
    category: '项目文档',
    level: 'confidential',
    sourceType: 'online',
    force: true,
    createdAt: '2025-04-01 09:00:00',
    content: `专项工作内部安排\n青岚专项的内部代号为QL-17。\n该事项仅限专项组成员查阅，不在公开简介中列示。`
  }, 'local');
  createMaterial(actor, {
    title: '项目联络名录',
    category: '项目文档',
    level: 'confidential',
    sourceType: 'online',
    force: true,
    createdAt: '2025-04-02 09:00:00',
    content: `项目联络名录\n联络人：周衡\n手机号：13812348000\n邮箱：zhouheng@example.com\n固定电话：010-12345678\n身份证：320102199001011234`
  }, 'local');

  insertFrozenConclusion({
    title: '2024年8月活跃用户口径通报',
    businessDate: '2024-08-15',
    createdBy: actor.id,
    createdAt: '2024-08-16 10:00:00',
    snapshot: { businessDate: '2024-08-15', calibers: [{ code: 'CAL-AU', versionNo: 1, effectiveFrom: '2023-01-01', effectiveTo: '2024-12-31' }] },
    body: {
      org: '澄江市政务数据中心（虚构）',
      title: '2024年8月活跃用户口径通报',
      topic: '2024年8月活跃用户定义',
      businessDate: '2024-08-15',
      generatedAt: '2024-08-16 10:00:00',
      author: '陈屿',
      summary: '按业务时点 2024-08-15，适用口径 CAL-AU v1（2023-01-01 至 2024-12-31）：活跃用户是指近30个自然日内至少登录平台1次的注册用户且不含试用账号。（出处：口径 CAL-AU v1 · 定义）\n本通报不补写人数。后续口径调整不回溯改写本页。',
      caliberLines: ['适用口径 CAL-AU v1（2023-01-01 至 2024-12-31，适用范围：统计处对外报表）：活跃用户是指近30个自然日内至少登录平台1次的注册用户且不含试用账号。'],
      conflicts: [],
      risks: ['会上未核对绝对人数，本通报不补数。'],
      versionNotes: ['本页发布后冻结，不按后来的 v2 重算。'],
      citations: [{ type: 'caliber', code: 'CAL-AU', versionNo: 1, location: '定义', title: '活跃用户（CAL-AU）' }]
    }
  });
}
