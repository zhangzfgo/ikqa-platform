import { getDb } from './db.js';
import { answerQuestion } from './qa.js';
import { nowStamp } from './util.js';

function section(answer, title) {
  const start = answer.indexOf(title);
  if (start < 0) return '';
  const rest = answer.slice(start + title.length);
  const next = rest.search(/\n(?:原文依据|差异提示|版本说明|风险提示|口径适用)：/);
  return next < 0 ? rest : rest.slice(0, next);
}

const CASES = [
  {
    id: 'AU-2024',
    title: '按历史时点适用旧口径',
    role: 'analyst',
    question: '2024年6月活跃用户如何定义？',
    businessDate: '2024-06-01',
    check: (result) => result.outcome === 'hit' && section(result.answer, '口径适用：').includes('CAL-AU v1') && result.answer.includes('近30个自然日') && !section(result.answer, '口径适用：').includes('CAL-AU v2')
  },
  {
    id: 'AU-2026',
    title: '按当前时点适用新口径',
    role: 'analyst',
    question: '现在的活跃用户如何定义？',
    businessDate: '2026-03-01',
    check: (result) => result.outcome === 'hit' && section(result.answer, '口径适用：').includes('CAL-AU v2') && section(result.answer, '口径适用：').includes('近7个自然日') && !section(result.answer, '口径适用：').includes('CAL-AU v1')
  },
  {
    id: 'AU-CONFLICT',
    title: '口径冲突并列展示',
    role: 'analyst',
    question: '活跃用户的定义是否一致？',
    businessDate: '2026-03-01',
    check: (result) => result.outcome === 'hit' && result.answer.includes('差异提示') && result.answer.includes('近30个自然日') && result.answer.includes('近7个自然日') && result.conflicts.length >= 1
  },
  {
    id: 'SHARE-NOW',
    title: '现行材料版本而不是历史版本',
    role: 'analyst',
    question: '跨部门数据共享的审批时限是多久？',
    businessDate: '2026-12-18',
    check: (result) => result.outcome === 'hit' && section(result.answer, '口径适用：').includes('CAL-SHARE v2') && result.answer.includes('5个工作日') && !result.answer.includes('10个工作日')
  },
  {
    id: 'SHARE-THEN',
    title: '业务时点与现行文本不一致时同时出示',
    role: 'analyst',
    question: '2024年4月的共享审批时限是多久？',
    businessDate: '2024-04-01',
    check: (result) => result.outcome === 'hit' && section(result.answer, '口径适用：').includes('CAL-SHARE v1') && section(result.answer, '口径适用：').includes('10个工作日') && result.answer.includes('5个工作日') && result.answer.includes('差异提示')
  },
  {
    id: 'FOLLOW',
    title: '多轮追问沿用上下文',
    role: 'analyst',
    question: '时限是多久',
    businessDate: '2026-12-18',
    history: [{ role: 'user', content: '跨部门数据共享要审批吗' }],
    check: (result) => result.outcome === 'hit' && result.followUp && result.answer.includes('5个工作日')
  },
  {
    id: 'MISS',
    title: '库内无依据则拒答',
    role: 'staff',
    question: '食堂本周菜单是什么',
    check: (result) => result.outcome === 'miss' && result.answer.includes('未查到或无权限') && result.citations.length === 0
  },
  {
    id: 'DENY-STAFF',
    title: '越权提问不泄露受限材料',
    role: 'staff',
    question: '青岚专项的内部代号是什么',
    check: (result) => result.outcome === 'denied' && result.answer.includes('未查到或无权限') && !result.answer.includes('QL-17') && result.citations.length === 0
  },
  {
    id: 'ALLOW-ADMIN',
    title: '授权范围内可以引用受限材料',
    role: 'admin',
    question: '青岚专项的内部代号是什么',
    check: (result) => result.outcome === 'hit' && result.answer.includes('QL-17') && result.answer.includes('出处')
  },
  {
    id: 'DENY-WORDING',
    title: '可见范围外的内部口径不对业务人员改口泄露',
    role: 'staff',
    question: '活跃用户如何定义',
    check: (result) => result.outcome === 'denied' && result.answer === CASES_TEXT && !result.answer.includes('近30个自然日') && !result.answer.includes('近7个自然日')
  },
  {
    id: 'LOW',
    title: '弱相关问题标低置信',
    role: 'analyst',
    question: '数据',
    check: (result) => result.outcome === 'low_confidence' && result.answer.includes('置信度较低')
  },
  {
    id: 'NUMBER',
    title: '数字必须来自材料',
    role: 'analyst',
    question: '2025年9月知识条目有多少',
    businessDate: '2026-12-18',
    check: (result) => result.outcome === 'hit' && result.answer.includes('128') && result.answer.includes('出处') && !result.answer.includes('999')
  }
];

const CASES_TEXT = '未查到或无权限。当前账号授权范围内没有可引用依据，因此不能给出结论，也不会编造答案；系统同时不会透露授权范围之外是否存在相关材料。';

function session(row) {
  return { id: row.id, username: row.username, role: row.role, display_name: row.display_name, displayName: row.display_name };
}

export async function runEval() {
  const users = Object.fromEntries(getDb().prepare('SELECT * FROM users').all().map((row) => [row.username, session(row)]));
  const results = [];
  for (const item of CASES) {
    const result = await answerQuestion({
      user: users[item.role],
      question: item.question,
      businessDate: item.businessDate,
      history: item.history || [],
      persist: false,
      ip: 'eval'
    });
    results.push({
      id: item.id,
      title: item.title,
      role: item.role,
      question: item.question,
      businessDate: item.businessDate || result.businessDate,
      outcome: result.outcome,
      passed: Boolean(item.check(result)),
      answer: result.answer
    });
  }
  const passed = results.filter((item) => item.passed).length;
  return {
    total: results.length,
    passed,
    accuracy: Number((passed / results.length).toFixed(4)),
    method: '准确率 = 评测通过条数 / 评测集条数。通过指结果类型、适用口径版本、出处、冲突并列、拒答和越权不泄露同时满足预期。评测不写入问答流水，避免污染运营统计。',
    results
  };
}

export function saveEvalRun(report) {
  const result = getDb().prepare(`
    INSERT INTO eval_runs (total, passed, accuracy, detail, created_at) VALUES (?, ?, ?, ?, ?)
  `).run(report.total, report.passed, report.accuracy, JSON.stringify(report.results.map(({ answer, ...rest }) => rest)), nowStamp());
  return Number(result.lastInsertRowid);
}

export function listEvalRuns() {
  return getDb().prepare('SELECT id, total, passed, accuracy, created_at FROM eval_runs ORDER BY id DESC LIMIT 20').all()
    .map((row) => ({ id: row.id, total: row.total, passed: row.passed, accuracy: row.accuracy, createdAt: row.created_at }));
}
