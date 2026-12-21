import { writeAudit } from './audit.js';
import { getDb, transaction } from './db.js';
import { rulePointsFromChunks, writePoints } from './distill.js';
import {
  CATEGORIES, LEVELS, NOT_FOUND, allowedLevels, canManageKnowledge, desensitize,
  httpError, jaccard, nowStamp, shingles, unitsFromPlain
} from './util.js';

function assertManager(user) {
  if (!canManageKnowledge(user.role)) throw httpError(403, '当前角色不能维护知识');
}

function assertMeta({ title, category, level }) {
  if (!title || !String(title).trim()) throw httpError(400, '请填写材料标题');
  if (!CATEGORIES.includes(category)) throw httpError(400, '分类不在约定范围内');
  if (!LEVELS.includes(level)) throw httpError(400, '可见级别不正确');
}

export function prepareUnits(units) {
  const prepared = [];
  let desenseCount = 0;
  const types = {};
  for (const unit of units || []) {
    const raw = String(unit.content || '').trim();
    if (!raw) continue;
    const masked = desensitize(raw);
    desenseCount += masked.count;
    for (const hit of masked.hits) types[hit.type] = (types[hit.type] || 0) + hit.count;
    prepared.push({ location: unit.location || `第${prepared.length + 1}段`, content: masked.text });
  }
  if (!prepared.length) throw httpError(400, '未解析出可入库的正文');
  return {
    units: prepared,
    content: prepared.map((item) => item.content).join('\n'),
    desenseCount,
    desenseTypes: Object.entries(types).map(([type, count]) => ({ type, count }))
  };
}

export function findSimilar(content, excludeId = null) {
  const mine = shingles(content);
  const rows = getDb().prepare(`
    SELECT m.id, m.title, m.category, m.level, m.status, v.content
    FROM materials m
    JOIN material_versions v ON v.id = m.current_version_id
    WHERE m.status IN ('active', 'revising', 'offline')
  `).all();
  return rows
    .filter((row) => row.id !== excludeId)
    .map((row) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      level: row.level,
      status: row.status,
      score: Number(jaccard(mine, shingles(row.content)).toFixed(4))
    }))
    .filter((row) => row.score >= 0.42)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

function insertChunks(db, materialId, versionId, units) {
  const stmt = db.prepare('INSERT INTO chunks (material_id, version_id, seq, location, content) VALUES (?, ?, ?, ?, ?)');
  units.forEach((unit, index) => stmt.run(materialId, versionId, index + 1, unit.location, unit.content));
}

export function createMaterial(user, input, ip) {
  assertManager(user);
  assertMeta(input);
  const prepared = prepareUnits(input.units?.length ? input.units : unitsFromPlain(input.content || ''));
  const similar = findSimilar(prepared.content);
  if (similar.length && !input.force) {
    return { needConfirm: true, similar, desenseCount: prepared.desenseCount, desenseTypes: prepared.desenseTypes };
  }
  const stamp = input.createdAt || nowStamp();
  const materialId = transaction((db) => {
    const material = db.prepare(`
      INSERT INTO materials (title, category, level, source_type, status, file_name, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)
    `).run(
      String(input.title).trim(),
      input.category,
      input.level,
      input.sourceType || 'online',
      input.fileName || '',
      user.id,
      stamp,
      stamp
    );
    const id = Number(material.lastInsertRowid);
    const version = db.prepare(`
      INSERT INTO material_versions (material_id, version_no, content, change_note, is_current, desense_count, created_by, created_at)
      VALUES (?, 1, ?, ?, 1, ?, ?, ?)
    `).run(id, prepared.content, input.changeNote || '首次入库', prepared.desenseCount, user.id, stamp);
    const versionId = Number(version.lastInsertRowid);
    insertChunks(db, id, versionId, prepared.units);
    const chunks = db.prepare('SELECT id, location, content FROM chunks WHERE version_id = ? ORDER BY seq').all(versionId);
    writePoints(db, id, versionId, rulePointsFromChunks(chunks), 'rules');
    db.prepare('UPDATE materials SET current_version_id = ? WHERE id = ?').run(versionId, id);
    return id;
  });
  writeAudit({
    actor: user,
    action: '材料入库',
    targetType: 'material',
    targetId: materialId,
    detail: `入库《${String(input.title).trim()}》v1，分类${input.category}，级别${input.level}，脱敏${prepared.desenseCount}处`,
    ip
  });
  return { needConfirm: false, material: getMaterial(user, materialId), desenseCount: prepared.desenseCount, desenseTypes: prepared.desenseTypes, similar };
}

export function addVersion(user, materialId, input, ip) {
  assertManager(user);
  const existing = mustSee(user, materialId);
  if (existing.status === 'merged') throw httpError(400, '已合并材料不能再追加版本');
  if (!input.changeNote || !String(input.changeNote).trim()) throw httpError(400, '更正或更新必须填写留痕说明');
  const prepared = prepareUnits(input.units?.length ? input.units : unitsFromPlain(input.content || ''));
  const stamp = input.createdAt || nowStamp();
  const versionNo = transaction((db) => {
    const current = db.prepare('SELECT COALESCE(MAX(version_no), 0) AS n FROM material_versions WHERE material_id = ?').get(materialId);
    const nextNo = Number(current.n) + 1;
    db.prepare('UPDATE material_versions SET is_current = 0 WHERE material_id = ?').run(materialId);
    const version = db.prepare(`
      INSERT INTO material_versions (material_id, version_no, content, change_note, is_current, desense_count, created_by, created_at)
      VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    `).run(materialId, nextNo, prepared.content, String(input.changeNote).trim(), prepared.desenseCount, user.id, stamp);
    const versionId = Number(version.lastInsertRowid);
    insertChunks(db, materialId, versionId, prepared.units);
    const chunks = db.prepare('SELECT id, location, content FROM chunks WHERE version_id = ? ORDER BY seq').all(versionId);
    writePoints(db, materialId, versionId, rulePointsFromChunks(chunks), 'rules');
    db.prepare(`UPDATE materials SET current_version_id = ?, updated_at = ?, status = 'active', file_name = COALESCE(?, file_name) WHERE id = ?`)
      .run(versionId, stamp, input.fileName || null, materialId);
    return nextNo;
  });
  writeAudit({
    actor: user,
    action: '材料更新',
    targetType: 'material',
    targetId: materialId,
    detail: `《${existing.title}》新增版本 v${versionNo}，未覆盖历史版本，脱敏${prepared.desenseCount}处。说明：${String(input.changeNote).trim().slice(0, 80)}`,
    ip
  });
  return { material: getMaterial(user, materialId), desenseCount: prepared.desenseCount, desenseTypes: prepared.desenseTypes };
}

export function deleteMaterial(user, materialId, ip) {
  assertManager(user);
  const existing = mustSee(user, materialId);
  transaction((db) => {
    db.prepare('DELETE FROM distilled_points WHERE material_id = ?').run(materialId);
    db.prepare('DELETE FROM chunks WHERE material_id = ?').run(materialId);
    db.prepare('DELETE FROM material_versions WHERE material_id = ?').run(materialId);
    db.prepare('UPDATE materials SET merged_into_id = NULL WHERE merged_into_id = ?').run(materialId);
    db.prepare('DELETE FROM materials WHERE id = ?').run(materialId);
  });
  writeAudit({
    actor: user,
    action: '材料删除',
    targetType: 'material',
    targetId: materialId,
    detail: `《${existing.title}》已删除，含全部历史版本和蒸馏要点。已产生的问答记录不改写。`,
    ip
  });
  return { id: materialId, title: existing.title };
}

export function setMaterialStatus(user, materialId, status, ip) {
  assertManager(user);
  if (!['active', 'revising', 'offline'].includes(status)) throw httpError(400, '状态不正确');
  const existing = mustSee(user, materialId);
  if (existing.status === 'merged') throw httpError(400, '已合并材料不能直接改状态');
  const stamp = nowStamp();
  getDb().prepare('UPDATE materials SET status = ?, updated_at = ? WHERE id = ?').run(status, stamp, materialId);
  writeAudit({
    actor: user,
    action: '材料状态变更',
    targetType: 'material',
    targetId: materialId,
    detail: `《${existing.title}》状态 ${existing.status} -> ${status}`,
    ip
  });
  return getMaterial(user, materialId);
}

export function mergeMaterial(user, materialId, { intoId, mode }, ip) {
  assertManager(user);
  const source = mustSee(user, materialId);
  const target = mustSee(user, Number(intoId));
  if (source.id === target.id) throw httpError(400, '不能合并到自身');
  if (source.status === 'merged') throw httpError(400, '该材料已经合并');
  const rank = { public: 1, internal: 2, confidential: 3 };
  if (rank[source.level] > rank[target.level]) throw httpError(400, '不能把更高密级材料并入更低密级材料');
  if (mode === 'as_version') {
    addVersion(user, target.id, {
      content: source.current.content,
      changeNote: `由《${source.title}》合并进入，保留为新版本`
    }, ip);
  } else if (mode !== 'redirect') {
    throw httpError(400, '请选择合并方式');
  }
  getDb().prepare(`UPDATE materials SET status = 'merged', merged_into_id = ?, updated_at = ? WHERE id = ?`)
    .run(target.id, nowStamp(), source.id);
  writeAudit({
    actor: user,
    action: '材料合并',
    targetType: 'material',
    targetId: source.id,
    detail: `《${source.title}》合并到《${target.title}》（${mode === 'as_version' ? '作为新版本' : '仅归并条目'}），合并后不再计入条目数`,
    ip
  });
  return getMaterial(user, source.id);
}

export function listMaterials(user, query = {}) {
  const levels = allowedLevels(user.role);
  const rows = getDb().prepare(`
    SELECT m.*, u.display_name AS creator_name,
           (SELECT COUNT(*) FROM material_versions mv WHERE mv.material_id = m.id) AS version_count
    FROM materials m
    LEFT JOIN users u ON u.id = m.created_by
    WHERE m.level IN (${levels.map(() => '?').join(',')})
    ORDER BY m.updated_at DESC, m.id DESC
  `).all(...levels);
  return rows.filter((row) => {
    if (query.category && row.category !== query.category) return false;
    if (query.level && row.level !== query.level) return false;
    if (query.status && row.status !== query.status) return false;
    if (query.keyword) {
      const kw = String(query.keyword).trim();
      if (kw && !`${row.title} ${row.category}`.includes(kw)) return false;
    }
    return true;
  }).map(brief);
}

function brief(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    level: row.level,
    sourceType: row.source_type,
    status: row.status,
    mergedIntoId: row.merged_into_id,
    fileName: row.file_name,
    versionCount: row.version_count,
    creatorName: row.creator_name || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function mustSee(user, id) {
  const row = getDb().prepare('SELECT * FROM materials WHERE id = ?').get(id);
  if (!row || !allowedLevels(user.role).includes(row.level)) throw httpError(404, NOT_FOUND);
  return { ...brief({ ...row, version_count: 0, creator_name: '' }), title: row.title, status: row.status, level: row.level, current: currentVersion(id) };
}

function currentVersion(materialId) {
  return getDb().prepare('SELECT * FROM material_versions WHERE material_id = ? AND is_current = 1').get(materialId);
}

export function getMaterial(user, id) {
  const row = getDb().prepare(`
    SELECT m.*, u.display_name AS creator_name,
           (SELECT COUNT(*) FROM material_versions mv WHERE mv.material_id = m.id) AS version_count
    FROM materials m LEFT JOIN users u ON u.id = m.created_by
    WHERE m.id = ?
  `).get(id);
  if (!row || !allowedLevels(user.role).includes(row.level)) throw httpError(404, NOT_FOUND);
  const versions = getDb().prepare(`
    SELECT v.*, u.display_name AS creator_name
    FROM material_versions v LEFT JOIN users u ON u.id = v.created_by
    WHERE v.material_id = ? ORDER BY v.version_no DESC
  `).all(id);
  const chunks = getDb().prepare('SELECT id, version_id, seq, location, content FROM chunks WHERE material_id = ? ORDER BY version_id, seq').all(id);
  const points = getDb().prepare('SELECT id, version_id, chunk_id, kind, subject, statement, source_location, provider FROM distilled_points WHERE material_id = ? ORDER BY seq').all(id);
  return {
    ...brief(row),
    versions: versions.map((version) => ({
      id: version.id,
      versionNo: version.version_no,
      changeNote: version.change_note,
      isCurrent: Boolean(version.is_current),
      desenseCount: version.desense_count,
      creatorName: version.creator_name || '',
      createdAt: version.created_at,
      content: version.content,
      chunks: chunks.filter((chunk) => chunk.version_id === version.id).map((chunk) => ({
        id: chunk.id,
        seq: chunk.seq,
        location: chunk.location,
        content: chunk.content
      })),
      points: points.filter((point) => point.version_id === version.id).map((point) => ({
        id: point.id,
        chunkId: point.chunk_id,
        kind: point.kind,
        subject: point.subject,
        statement: point.statement,
        location: point.source_location,
        provider: point.provider
      }))
    }))
  };
}

export function corpus(levels, { includeHistorical = false } = {}) {
  if (!levels.length) return [];
  const statusSql = "m.status IN ('active', 'revising')";
  const currentSql = includeHistorical ? '1 = 1' : 'v.is_current = 1';
  return getDb().prepare(`
    SELECT c.id AS chunk_id, c.location, c.content, m.id AS material_id, m.title, m.category, m.level, m.status,
           v.id AS version_id, v.version_no, v.created_at AS version_created_at
    FROM chunks c
    JOIN material_versions v ON v.id = c.version_id
    JOIN materials m ON m.id = c.material_id
    WHERE ${statusSql} AND ${currentSql} AND m.level IN (${levels.map(() => '?').join(',')})
  `).all(...levels);
}

export function corpusDistilled(levels) {
  if (!levels.length) return [];
  return getDb().prepare(`
    SELECT p.statement AS content, p.source_location AS location, p.subject, c.id AS chunk_id,
           m.id AS material_id, m.title, m.category, m.level, m.status,
           v.id AS version_id, v.version_no, v.created_at AS version_created_at
    FROM distilled_points p
    JOIN chunks c ON c.id = p.chunk_id
    JOIN material_versions v ON v.id = p.version_id
    JOIN materials m ON m.id = p.material_id
    WHERE v.is_current = 1 AND m.status IN ('active', 'revising') AND m.level IN (${levels.map(() => '?').join(',')})
  `).all(...levels);
}

export function activeCount(levels = null) {
  if (!levels) {
    return getDb().prepare("SELECT COUNT(*) AS n FROM materials WHERE status IN ('active', 'revising')").get().n;
  }
  if (!levels.length) return 0;
  return getDb().prepare(`SELECT COUNT(*) AS n FROM materials WHERE status IN ('active', 'revising') AND level IN (${levels.map(() => '?').join(',')})`).get(...levels).n;
}

export function countByLevel() {
  return getDb().prepare("SELECT level, COUNT(*) AS n FROM materials WHERE status IN ('active', 'revising') GROUP BY level").all();
}
