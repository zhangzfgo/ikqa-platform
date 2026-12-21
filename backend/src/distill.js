import { writeAudit } from './audit.js';
import { getDb } from './db.js';
import { complete, resolveConfig } from './llm.js';
import { desensitize, nowStamp } from './util.js';

const DISTILL_SYSTEM = `你是企业知识蒸馏器。把给定段落里的事实尽量抽全，不要只摘开头，也不要合并成笼统摘要。
每条表格行、每个数字、每条定义、每条要求、每个专名事实各写一条。
不要补充常识，不要编造数字、日期、人名或口径。
输出 JSON 数组，每项字段为 subject、statement、location、kind。
kind 只能是 definition、rule、number、fact。
statement 使用段落中的原文，可去掉多余空格，但不得改数字。
location 必须原样使用输入中的位置标签。`;

function compactText(text) {
  return String(text || '').replace(/\s+/g, '').toLowerCase();
}

export function rulePointsFromChunks(chunks) {
  const points = [];
  for (const chunk of chunks) {
    const parts = String(chunk.content).split(/(?<=[。！？；\n])/).map((item) => item.trim()).filter((item) => compactText(item).length >= 6);
    const picked = parts.filter((sentence) => /是指|时限为|代号为|不得|须|不含|包含|规定|责任|流程|\d/.test(sentence));
    const selected = (picked.length >= Math.ceil(parts.length / 2) ? picked : parts).slice(0, 12);
    selected.forEach((statement) => {
      const subject = statement.match(/^(.{2,18}?)(?:是指|时限为|代号为|为|：|:)/)?.[1] || compactText(statement).slice(0, 12);
      const kind = /是指|代号为|时限为/.test(statement) ? 'definition' : (/\d/.test(statement) ? 'number' : 'rule');
      points.push({ chunkId: chunk.id, subject, statement, location: chunk.location, kind });
    });
  }
  return points.slice(0, 800);
}

export function writePoints(db, materialId, versionId, points, provider) {
  db.prepare('DELETE FROM distilled_points WHERE version_id = ?').run(versionId);
  const stmt = db.prepare(`
    INSERT INTO distilled_points (material_id, version_id, chunk_id, seq, kind, subject, statement, source_location, provider, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const stamp = nowStamp();
  points.forEach((point, index) => {
    stmt.run(materialId, versionId, point.chunkId || null, index + 1, point.kind || 'fact', String(point.subject).slice(0, 40), point.statement, point.location, point.provider || provider, stamp);
  });
  return points.length;
}

export function backfillRuleDistill() {
  const db = getDb();
  const versions = db.prepare(`
    SELECT v.id, v.material_id FROM material_versions v
    WHERE v.is_current = 1 AND NOT EXISTS (SELECT 1 FROM distilled_points p WHERE p.version_id = v.id)
  `).all();
  for (const version of versions) {
    const chunks = db.prepare('SELECT id, location, content FROM chunks WHERE version_id = ? ORDER BY seq').all(version.id);
    writePoints(db, version.material_id, version.id, rulePointsFromChunks(chunks), 'rules');
  }
  return versions.length;
}

function numbersOf(text) {
  return String(text || '').match(/\d+(?:\.\d+)?%?/g) || [];
}

function grounded(statement, content) {
  const left = compactText(statement);
  const right = compactText(content);
  if (!left || !right) return false;
  if (right.includes(left) || (right.length >= 8 && left.includes(right))) return true;
  const window = Math.min(8, left.length);
  for (let i = 0; i <= right.length - window; i += 1) {
    if (left.includes(right.slice(i, i + window))) return true;
  }
  return false;
}

function findChunk(row, chunks) {
  const location = String(row.location || '').trim();
  const exact = chunks.find((chunk) => chunk.location === location);
  if (exact) return exact;
  const compactLocation = compactText(location);
  const byLocation = chunks.find((chunk) => {
    const current = compactText(chunk.location);
    return current && compactLocation && (current === compactLocation || current.includes(compactLocation) || compactLocation.includes(current));
  });
  if (byLocation) return byLocation;
  const needle = compactText(row.statement).slice(0, 12);
  if (needle.length < 6) return null;
  return chunks.find((chunk) => compactText(chunk.content).includes(needle)) || null;
}

function chunkBatches(chunks, maxChars = 5500) {
  const groups = [];
  let current = [];
  let size = 0;
  for (const chunk of chunks) {
    const weight = chunk.content.length + chunk.location.length + 12;
    if (current.length && size + weight > maxChars) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(chunk);
    size += weight;
  }
  if (current.length) groups.push(current);
  return groups;
}

function dedupePoints(points) {
  const kept = [];
  for (const point of points) {
    const key = compactText(point.statement);
    if (key.length < 6) continue;
    const existing = kept.find((item) => {
      const other = compactText(item.statement);
      return other === key || (key.length >= 12 && (other.includes(key) || key.includes(other)));
    });
    if (!existing) kept.push(point);
    else if (point.statement.length > existing.statement.length) Object.assign(existing, point);
  }
  return kept.slice(0, 800);
}

function parsePoints(raw, chunks) {
  const start = String(raw || '').indexOf('[');
  const end = String(raw || '').lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let rows = [];
  try {
    rows = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const points = [];
  for (const row of rows) {
    const chunk = findChunk(row, chunks);
    const statement = desensitize(String(row.statement || '').replace(/[ \t]{2,}/g, ' ').trim()).text;
    if (!chunk || compactText(statement).length < 6 || statement.length > 800) continue;
    if (numbersOf(statement).some((num) => !compactText(chunk.content).includes(compactText(num)))) continue;
    if (!grounded(statement, chunk.content)) continue;
    const kind = ['definition', 'rule', 'number', 'fact'].includes(row.kind) ? row.kind : 'fact';
    points.push({
      chunkId: chunk.id,
      subject: String(row.subject || statement).replace(/\s+/g, '').slice(0, 40),
      statement,
      location: chunk.location,
      kind
    });
  }
  return points;
}

export async function distillVersionWithAi(versionId, actor) {
  const db = getDb();
  const version = db.prepare(`
    SELECT v.id, v.material_id, m.title FROM material_versions v
    JOIN materials m ON m.id = v.material_id WHERE v.id = ?
  `).get(versionId);
  if (!version) return { provider: 'rules', count: 0 };
  const chunks = db.prepare('SELECT id, location, content FROM chunks WHERE version_id = ? ORDER BY seq').all(versionId);
  const config = resolveConfig();
  if (!config.enabled) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM distilled_points WHERE version_id = ?').get(versionId).n;
    return { provider: 'rules', count, enabled: false };
  }
  const aiPoints = [];
  let failed = 0;
  for (const batch of chunkBatches(chunks)) {
    const packet = batch.map((chunk) => `位置：${chunk.location}\n${chunk.content}`).join('\n\n');
    try {
      const raw = await complete([
        { role: 'system', content: DISTILL_SYSTEM },
        { role: 'user', content: `材料《${version.title}》。请覆盖本段全部事实，不要遗漏表格和后半部分。\n\n${packet}` }
      ], { timeout: 90000, temperature: 0, maxTokens: 4096 });
      const points = parsePoints(raw, batch);
      if (points.length) aiPoints.push(...points);
      else failed += 1;
    } catch {
      failed += 1;
    }
  }
  const covered = new Set(aiPoints.map((point) => point.chunkId));
  const fallback = rulePointsFromChunks(chunks).filter((point) => !covered.has(point.chunkId)).map((point) => ({ ...point, provider: 'rules' }));
  const points = dedupePoints([...aiPoints.map((point) => ({ ...point, provider: 'ai' })), ...fallback]);
  if (!aiPoints.length) {
    return {
      provider: 'rules',
      count: db.prepare('SELECT COUNT(*) AS n FROM distilled_points WHERE version_id = ?').get(versionId).n,
      fallback: true,
      error: failed ? '部分段落的模型蒸馏失败，已保留规则要点' : ''
    };
  }
  writePoints(db, version.material_id, versionId, points, 'ai');
  if (actor) {
    writeAudit({
      actor,
      action: '知识蒸馏',
      targetType: 'material',
      targetId: version.material_id,
      detail: `《${version.title}》全文分 ${chunkBatches(chunks).length} 段蒸馏，模型要点 ${aiPoints.length} 条，补齐 ${fallback.length} 条`,
      ip: 'local'
    });
  }
  return { provider: 'ai', count: points.length, model: config.model, batches: chunkBatches(chunks).length, failed };
}

export async function distillMaterial(materialId, actor) {
  const current = getDb().prepare('SELECT id FROM material_versions WHERE material_id = ? AND is_current = 1').get(materialId);
  if (!current) return { provider: 'rules', count: 0 };
  return distillVersionWithAi(current.id, actor);
}

export async function distillAllCurrent(actor) {
  const rows = getDb().prepare(`
    SELECT v.id FROM material_versions v
    JOIN materials m ON m.id = v.material_id
    WHERE v.is_current = 1 AND m.status IN ('active', 'revising')
  `).all();
  const results = [];
  for (const row of rows) results.push(await distillVersionWithAi(row.id, actor));
  return {
    total: results.length,
    ai: results.filter((item) => item.provider === 'ai').length,
    rules: results.filter((item) => item.provider !== 'ai').length
  };
}
