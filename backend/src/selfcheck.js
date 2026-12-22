import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const dbFile = path.join(os.tmpdir(), `ikqa-selfcheck-${Date.now()}.db`);
process.env.IKQA_DB = dbFile;

const require = createRequire(import.meta.url);
const { seedDemoCorpus, seedIfEmpty } = await import('./seed.js');
const { closeDb, getDb } = await import('./db.js');
const { runEval } = await import('./eval.js');
const { answerQuestion } = await import('./qa.js');
const { createMaterial, addVersion, setMaterialStatus, getMaterial, activeCount, deleteMaterial } = await import('./materials.js');
const { addCaliberVersion } = await import('./calibers.js');
const { generateReport, listConclusions } = await import('./report.js');
const { verifyAudit, verifyQa } = await import('./audit.js');
const { parseUpload, rebuildPdfPage } = await import('./parse.js');

seedIfEmpty();
seedDemoCorpus();
const failures = [];
function check(name, ok, extra = '') {
  if (!ok) failures.push(`${name}${extra ? `：${extra}` : ''}`);
  else console.log(`通过  ${name}`);
}

const report = await runEval();
for (const item of report.results) {
  check(`评测 ${item.id} ${item.title}`, item.passed, item.passed ? '' : item.answer.slice(0, 180));
}

const admin = session('admin');
const staff = session('staff');
const liaison = getDb().prepare(`SELECT id FROM materials WHERE title = '项目联络名录'`).get();
const stored = getMaterial(admin, liaison.id);
const flat = stored.versions.map((item) => item.content).join('\n');
check('联络名录已脱敏', !flat.includes('13812348000') && !flat.includes('zhouheng@example.com') && flat.includes('138****8000') && flat.includes('周*'));

let leaked = false;
try {
  getMaterial(staff, liaison.id);
  leaked = true;
} catch (error) {
  check('业务人员看不到受限材料', error.status === 404);
}
if (leaked) check('业务人员看不到受限材料', false);

const created = createMaterial(admin, {
  title: '窗口服务指引',
  category: '制度流程',
  level: 'public',
  content: '窗口服务指引\n材料补正时限是指3个工作日。逾期未补正的退回申请。',
  force: true
}, 'selfcheck');
check('入库即蒸馏要点', created.material.versions.some((item) => item.isCurrent && item.points.length > 0));
const first = await answerQuestion({ user: staff, question: '材料补正时限是多久', persist: false });
check('新材料立即可被问答', first.outcome === 'hit' && first.answer.includes('3个工作日'), first.answer.slice(0, 160));
addVersion(admin, created.material.id, { content: '窗口服务指引\n材料补正时限是指8个工作日。逾期未补正的退回申请。', changeNote: '按新通知调整补正时限' }, 'selfcheck');
const second = await answerQuestion({ user: staff, question: '材料补正时限是多久', persist: false });
check('更新后回答改走新版本', second.outcome === 'hit' && second.answer.includes('8个工作日') && second.answer.includes('v2') && !second.answer.includes('3个工作日'), second.answer.slice(0, 180));

const alive = activeCount();
setMaterialStatus(admin, created.material.id, 'offline', 'selfcheck');
const offline = await answerQuestion({ user: staff, question: '材料补正时限是多久', persist: false });
check('下线后不再被引用', offline.outcome !== 'hit' && !offline.answer.includes('8个工作日'), offline.answer.slice(0, 120));
check('下线后不计入条目', activeCount() === alive - 1, `之前 ${alive} 之后 ${activeCount()}`);
let staffDenied = false;
try {
  deleteMaterial(staff, created.material.id, 'selfcheck');
} catch (error) {
  staffDenied = error.status === 403;
}
check('业务人员不能删除材料', staffDenied);
deleteMaterial(admin, created.material.id, 'selfcheck');
let removed = false;
try {
  getMaterial(admin, created.material.id);
} catch (error) {
  removed = error.status === 404;
}
const leftover = getDb().prepare('SELECT COUNT(*) AS n FROM chunks WHERE material_id = ?').get(created.material.id).n
  + getDb().prepare('SELECT COUNT(*) AS n FROM distilled_points WHERE material_id = ?').get(created.material.id).n;
check('材料可删除', removed && leftover === 0, `残留 ${leftover}`);

const dup = createMaterial(admin, {
  title: '知识中台产品简介复印稿',
  category: '产品资料',
  level: 'public',
  content: '知识中台产品简介\n本平台用于集中管理制度、口径、纪要和数据表，支持自然语言提问，并在答案中给出材料名称和段落位置。\n授权范围内没有依据时，会明确告知未查询到相关知识点，不会编造结论。'
}, 'selfcheck');
check('相似材料会先确认', dup.needConfirm === true && dup.similar.length > 0);

const au = getDb().prepare(`SELECT id FROM calibers WHERE code = 'CAL-AU'`).get();
let rejected = false;
try {
  addCaliberVersion(admin, au.id, { definition: '近1个自然日', scope: '测试', effectiveFrom: '2024-01-01', changeNote: '试图回插' }, 'selfcheck');
} catch (error) {
  rejected = error.status === 400;
}
check('口径生效期不允许回插覆盖', rejected);

const frozen = listConclusions(admin).find((item) => item.title.includes('2024年8月'));
check('历史结论保持旧口径', Boolean(frozen) && frozen.body.summary.includes('CAL-AU v1') && frozen.body.summary.includes('近30个自然日') && frozen.locked);

const generated = generateReport(admin, { topic: '2025年9月知识条目和提问量', businessDate: '2026-12-18' }, 'selfcheck');
check('汇报带出处且不补数', generated.body.summary.includes('128') && generated.body.summary.includes('出处') && generated.body.citations.length > 0);

const chain = verifyAudit();
const qaChain = verifyQa();
check('审计哈希链', chain.ok, chain.reason || '');
check('问答哈希链', qaChain.ok, qaChain.reason || '');
let immutable = false;
try {
  getDb().prepare(`UPDATE audit_logs SET detail = 'tamper' WHERE id = 1`).run();
} catch {
  immutable = true;
}
check('审计不能改', immutable);

const XLSX = require('xlsx');
const book = XLSX.utils.book_new();
const sheet = XLSX.utils.aoa_to_sheet([['指标', '数值'], ['补正时限', '3个工作日']]);
XLSX.utils.book_append_sheet(book, sheet, '表1');
const xlsxUnits = await parseUpload('样例.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
check('Excel 可解析到行', xlsxUnits.some((unit) => unit.content.includes('补正时限') && unit.location.includes('第')));
const txtUnits = await parseUpload('样例.txt', Buffer.from('第一段说明。\n\n第二段继续。', 'utf8'));
check('TXT 可解析到段', txtUnits.length === 2);
const pdfLines = rebuildPdfPage([
  { str: '指标', transform: [1, 0, 0, 1, 40, 700], width: 24, height: 12 },
  { str: '128', transform: [1, 0, 0, 1, 220, 700], width: 24, height: 12 },
  { str: '知识', transform: [1, 0, 0, 1, 40, 680], width: 24, height: 12 },
  { str: '条目', transform: [1, 0, 0, 1, 64, 680], width: 24, height: 12 }
]);
check('PDF 按行还原表格列', pdfLines.split('\n')[0] === '指标 | 128' && pdfLines.split('\n')[1] === '知识条目');

if (failures.length) {
  console.error(`\n未通过 ${failures.length} 项`);
  for (const item of failures) console.error(`- ${item}`);
  process.exitCode = 1;
} else {
  console.log(`\n自查全部通过，评测准确率 ${report.accuracy}`);
}
closeDb();
fs.rmSync(dbFile, { force: true });
fs.rmSync(`${dbFile}-wal`, { force: true });
fs.rmSync(`${dbFile}-shm`, { force: true });

function session(username) {
  const row = getDb().prepare('SELECT * FROM users WHERE username = ?').get(username);
  return { id: row.id, role: row.role, display_name: row.display_name, displayName: row.display_name };
}
