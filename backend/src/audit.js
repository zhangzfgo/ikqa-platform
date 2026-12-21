import { createHash } from 'node:crypto';
import { getDb } from './db.js';
import { nowStamp } from './util.js';

function canonical(obj) {
  const sorted = {};
  for (const key of Object.keys(obj).sort()) sorted[key] = obj[key];
  return JSON.stringify(sorted);
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function appendChain(table, payload, columns) {
  const db = getDb();
  const prev = db.prepare(`SELECT row_hash FROM ${table} ORDER BY id DESC LIMIT 1`).get();
  const prevHash = prev?.row_hash || 'GENESIS';
  const body = { ...payload, prev_hash: prevHash };
  const rowHash = sha256(canonical(body));
  const fields = [...columns, 'prev_hash', 'row_hash'];
  const stmt = db.prepare(`INSERT INTO ${table} (${fields.join(',')}) VALUES (${fields.map(() => '?').join(',')})`);
  const result = stmt.run(...fields.map((field) => (field === 'row_hash' ? rowHash : body[field])));
  return Number(result.lastInsertRowid);
}

export function writeAudit({ actor, action, targetType, targetId, detail, ip }) {
  return appendChain('audit_logs', {
    actor_id: actor?.id ?? 0,
    actor_name: actor?.display_name || actor?.name || '系统',
    action,
    target_type: targetType,
    target_id: String(targetId ?? ''),
    detail: String(detail || '').slice(0, 500),
    ip: ip || 'local',
    created_at: nowStamp()
  }, ['actor_id', 'actor_name', 'action', 'target_type', 'target_id', 'detail', 'ip', 'created_at']);
}

export function writeQaRecord(record) {
  return appendChain('qa_records', record, [
    'user_id', 'conversation_id', 'question', 'question_norm', 'answer', 'outcome',
    'public_outcome', 'business_date', 'citations', 'risks', 'version_note', 'created_at'
  ]);
}

export function verifyChain(table, pick) {
  const rows = getDb().prepare(`SELECT * FROM ${table} ORDER BY id ASC`).all();
  let prev = 'GENESIS';
  for (const row of rows) {
    if (row.prev_hash !== prev) {
      return { ok: false, brokenAt: row.id, reason: 'prev_hash 不连续' };
    }
    const expect = sha256(canonical({ ...pick(row), prev_hash: row.prev_hash }));
    if (expect !== row.row_hash) {
      return { ok: false, brokenAt: row.id, reason: 'row_hash 不一致' };
    }
    prev = row.row_hash;
  }
  return { ok: true, rows: rows.length };
}

export function verifyAudit() {
  return verifyChain('audit_logs', (row) => ({
    actor_id: row.actor_id,
    actor_name: row.actor_name,
    action: row.action,
    target_type: row.target_type,
    target_id: row.target_id,
    detail: row.detail,
    ip: row.ip,
    created_at: row.created_at
  }));
}

export function verifyQa() {
  return verifyChain('qa_records', (row) => ({
    user_id: row.user_id,
    conversation_id: row.conversation_id,
    question: row.question,
    question_norm: row.question_norm,
    answer: row.answer,
    outcome: row.outcome,
    public_outcome: row.public_outcome,
    business_date: row.business_date,
    citations: row.citations,
    risks: row.risks,
    version_note: row.version_note,
    created_at: row.created_at
  }));
}
