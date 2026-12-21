import { writeAudit } from './audit.js';
import { getDb, transaction } from './db.js';
import { CATEGORIES, LEVELS, NOT_FOUND, addDays, allowedLevels, canManageKnowledge, httpError, nowStamp } from './util.js';

function assertManager(user) {
  if (!canManageKnowledge(user.role)) throw httpError(403, '当前角色不能维护口径');
}

export function listCalibers(user) {
  const levels = allowedLevels(user.role);
  if (!levels.length) return [];
  const rows = getDb().prepare(`
    SELECT * FROM calibers WHERE level IN (${levels.map(() => '?').join(',')}) ORDER BY code
  `).all(...levels);
  return rows.map((row) => decorate(row));
}

function decorate(row) {
  const versions = getDb().prepare('SELECT * FROM caliber_versions WHERE caliber_id = ? ORDER BY version_no DESC').all(row.id);
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    level: row.level,
    status: row.status,
    createdAt: row.created_at,
    versions: versions.map(presentVersion)
  };
}

function presentVersion(row) {
  return {
    id: row.id,
    versionNo: row.version_no,
    definition: row.definition,
    scope: row.scope,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    changeNote: row.change_note,
    createdAt: row.created_at
  };
}

export function getCaliber(user, id) {
  const row = getDb().prepare('SELECT * FROM calibers WHERE id = ?').get(id);
  if (!row || !allowedLevels(user.role).includes(row.level)) throw httpError(404, NOT_FOUND);
  return decorate(row);
}

export function createCaliber(user, input, ip) {
  assertManager(user);
  if (!/^[A-Z][A-Z0-9-]{1,30}$/.test(input.code || '')) throw httpError(400, '口径编码需为大写字母、数字或短横线');
  if (!input.name || !input.definition || !input.scope || !input.effectiveFrom) throw httpError(400, '请完整填写口径名称、定义、适用范围和生效日期');
  if (!CATEGORIES.includes(input.category)) throw httpError(400, '分类不在约定范围内');
  if (!LEVELS.includes(input.level)) throw httpError(400, '可见级别不正确');
  const exists = getDb().prepare('SELECT id FROM calibers WHERE code = ?').get(input.code);
  if (exists) throw httpError(400, '口径编码已存在');
  const stamp = input.createdAt || nowStamp();
  const id = transaction((db) => {
    const caliber = db.prepare(`
      INSERT INTO calibers (code, name, category, level, status, created_by, created_at)
      VALUES (?, ?, ?, ?, 'active', ?, ?)
    `).run(input.code, input.name.trim(), input.category, input.level, user.id, stamp);
    const caliberId = Number(caliber.lastInsertRowid);
    db.prepare(`
      INSERT INTO caliber_versions (caliber_id, version_no, definition, scope, effective_from, effective_to, change_note, created_by, created_at)
      VALUES (?, 1, ?, ?, ?, NULL, ?, ?, ?)
    `).run(caliberId, input.definition.trim(), input.scope.trim(), input.effectiveFrom, input.changeNote || '建立口径', user.id, stamp);
    return caliberId;
  });
  writeAudit({
    actor: user,
    action: '口径建立',
    targetType: 'caliber',
    targetId: id,
    detail: `建立口径 ${input.code} ${input.name}，生效于 ${input.effectiveFrom}`,
    ip
  });
  return getCaliber(user, id);
}

export function addCaliberVersion(user, caliberId, input, ip) {
  assertManager(user);
  const current = getCaliber(user, caliberId);
  if (!input.definition || !input.scope || !input.effectiveFrom || !input.changeNote) {
    throw httpError(400, '新版本需要定义、适用范围、生效日期和变更说明');
  }
  const latest = current.versions[0];
  if (input.effectiveFrom <= latest.effectiveFrom) throw httpError(400, '新生效日期必须晚于上一版本生效日期');
  const stamp = input.createdAt || nowStamp();
  const closeOn = addDays(input.effectiveFrom, -1);
  transaction((db) => {
    db.prepare('UPDATE caliber_versions SET effective_to = ? WHERE id = ?').run(closeOn, latest.id);
    db.prepare(`
      INSERT INTO caliber_versions (caliber_id, version_no, definition, scope, effective_from, effective_to, change_note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `).run(caliberId, latest.versionNo + 1, input.definition.trim(), input.scope.trim(), input.effectiveFrom, input.changeNote.trim(), user.id, stamp);
  });
  writeAudit({
    actor: user,
    action: '口径变更',
    targetType: 'caliber',
    targetId: caliberId,
    detail: `${current.code} 新增 v${latest.versionNo + 1}，生效于 ${input.effectiveFrom}。上一版本截止 ${closeOn}。已发布结论不回溯。说明：${input.changeNote.trim().slice(0, 80)}`,
    ip
  });
  return getCaliber(user, caliberId);
}

export function retireCaliber(user, caliberId, ip) {
  assertManager(user);
  const current = getCaliber(user, caliberId);
  getDb().prepare(`UPDATE calibers SET status = 'retired' WHERE id = ?`).run(caliberId);
  writeAudit({
    actor: user,
    action: '口径停用',
    targetType: 'caliber',
    targetId: caliberId,
    detail: `${current.code} 已停用，历史版本仍可追溯`,
    ip
  });
  return getCaliber(user, caliberId);
}

export function caliberCandidates(levels, { historical = false } = {}) {
  if (!levels.length) return [];
  const rows = getDb().prepare(`
    SELECT c.id AS caliber_id, c.code, c.name, c.category, c.level, c.status,
           v.id AS version_id, v.version_no, v.definition, v.scope, v.effective_from, v.effective_to, v.change_note
    FROM calibers c
    JOIN caliber_versions v ON v.caliber_id = c.id
    WHERE c.status = 'active' AND c.level IN (${levels.map(() => '?').join(',')})
    ORDER BY c.code, v.version_no
  `).all(...levels);
  return rows.map((row) => ({
    kind: 'caliber',
    caliberId: row.caliber_id,
    versionId: row.version_id,
    code: row.code,
    name: row.name,
    title: `${row.name}（${row.code}）`,
    category: row.category,
    level: row.level,
    versionNo: row.version_no,
    definition: row.definition,
    scope: row.scope,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    location: '定义',
    content: `${row.name}是指${row.definition}。适用范围：${row.scope}。口径编码 ${row.code}，版本 v${row.version_no}，生效日期 ${row.effective_from} 至 ${row.effective_to || '长期'}。`
  })).filter((row) => historical || true);
}

export function applicableVersion(versions, date) {
  return versions.find((item) => item.effectiveFrom <= date && (!item.effectiveTo || item.effectiveTo >= date)) || null;
}
