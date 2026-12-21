import { writeAudit } from './audit.js';
import { getDb } from './db.js';
import { composeAnswer, retrieveEvidence } from './qa.js';
import { allowedLevels, httpError, nowStamp } from './util.js';

function snapshotOf(evidence, composed) {
  return {
    businessDate: evidence.date,
    keywords: evidence.keywords,
    judge: evidence.visibleJudge,
    calibers: (composed?.citations || []).filter((item) => item.type === 'caliber').map((item) => ({
      code: item.code,
      versionNo: item.versionNo,
      effectiveFrom: item.effectiveFrom,
      effectiveTo: item.effectiveTo
    }))
  };
}

export function generateReport(user, input, ip) {
  const topic = String(input.topic || '').trim();
  if (!topic) throw httpError(400, '请填写汇报主题');
  const evidence = retrieveEvidence({ user, question: topic, businessDate: input.businessDate, history: [] });
  const composed = evidence.visibleJudge === 'none'
    ? {
      answer: '依据不足。按该主题在当前授权范围和业务时点没有可引用材料，本汇报不补写数字或结论。',
      citations: [],
      conflicts: [],
      risks: ['依据不足，未生成实质性结论。'],
      versionNotes: [],
      caliberLines: []
    }
    : composeAnswer(evidence);
  if (evidence.visibleJudge === 'none' && evidence.hiddenJudge === 'hit') {
    composed.risks.push('当前授权范围不足以支撑该主题。报告不说明授权范围外是否存在材料。');
    writeAudit({
      actor: user,
      action: '汇报越权拦截',
      targetType: 'report',
      targetId: '',
      detail: `生成汇报时授权范围外有匹配，未写入报告。主题：${topic.slice(0, 80)}`,
      ip
    });
  }
  const title = input.title?.trim() || `${topic.slice(0, 24)}分析摘页`;
  const body = {
    org: '澄江市政务数据中心（虚构）',
    title,
    topic,
    businessDate: evidence.date,
    generatedAt: nowStamp(),
    author: user.display_name,
    summary: composed.answer,
    caliberLines: composed.caliberLines,
    conflicts: composed.conflicts,
    risks: composed.risks,
    versionNotes: composed.versionNotes,
    citations: composed.citations
  };
  const snapshot = snapshotOf(evidence, composed);
  const citationVersions = JSON.stringify(composed.citations.map((item) => ({
    type: item.type,
    materialId: item.materialId || null,
    versionId: item.versionId,
    versionNo: item.versionNo
  })));
  const result = getDb().prepare(`
    INSERT INTO reports (title, topic, business_date, body, snapshot, citation_versions, risks, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(title, topic, evidence.date, JSON.stringify(body), JSON.stringify(snapshot), citationVersions, JSON.stringify(composed.risks), user.id, body.generatedAt);
  const id = Number(result.lastInsertRowid);
  writeAudit({
    actor: user,
    action: '生成汇报',
    targetType: 'report',
    targetId: id,
    detail: `按业务时点 ${evidence.date} 实时检索生成《${title}》，引用 ${composed.citations.length} 条`,
    ip
  });
  return presentReport(getDb().prepare('SELECT * FROM reports WHERE id = ?').get(id), user);
}

export function listReports(user) {
  const rows = getDb().prepare('SELECT * FROM reports WHERE created_by = ? ORDER BY id DESC').all(user.id);
  return rows.map((row) => presentReport(row, user));
}

function presentReport(row) {
  const body = JSON.parse(row.body);
  const citations = JSON.parse(row.citation_versions || '[]');
  return {
    id: row.id,
    title: row.title,
    topic: row.topic,
    businessDate: row.business_date,
    createdAt: row.created_at,
    risks: JSON.parse(row.risks || '[]'),
    body,
    stale: isStale(citations),
    published: Boolean(getDb().prepare('SELECT id FROM conclusions WHERE source_report_id = ?').get(row.id))
  };
}

function isStale(citations) {
  for (const cite of citations) {
    if (cite.type === 'material' && cite.materialId) {
      const material = getDb().prepare('SELECT current_version_id, status FROM materials WHERE id = ?').get(cite.materialId);
      if (!material || material.status === 'offline' || material.status === 'merged') return true;
      if (material.current_version_id !== cite.versionId) return true;
    }
    if (cite.type === 'caliber' && cite.versionId) {
      const version = getDb().prepare('SELECT id FROM caliber_versions WHERE id = ?').get(cite.versionId);
      if (!version) return true;
    }
  }
  return false;
}

export function publishConclusion(user, reportId, ip) {
  const row = getDb().prepare('SELECT * FROM reports WHERE id = ? AND created_by = ?').get(reportId, user.id);
  if (!row) throw httpError(404, '汇报不存在');
  const existed = getDb().prepare('SELECT id FROM conclusions WHERE source_report_id = ?').get(reportId);
  if (existed) throw httpError(400, '该汇报已发布为历史结论，不能重复发布或改写');
  const audience = audienceOf(JSON.parse(row.body).citations);
  const result = getDb().prepare(`
    INSERT INTO conclusions (title, business_date, body, snapshot, source_report_id, audience, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(row.title, row.business_date, row.body, row.snapshot, row.id, audience, user.id, nowStamp());
  writeAudit({
    actor: user,
    action: '发布历史结论',
    targetType: 'conclusion',
    targetId: Number(result.lastInsertRowid),
    detail: `由汇报 ${reportId} 发布。此后口径变更不回溯改写该结论`,
    ip
  });
  return listConclusions(user).find((item) => item.id === Number(result.lastInsertRowid));
}

function audienceOf(citations) {
  const rank = { public: 1, internal: 2, confidential: 3 };
  let audience = 'public';
  for (const cite of citations || []) {
    if (cite.level && rank[cite.level] > rank[audience]) audience = cite.level;
  }
  return audience;
}

export function listConclusions(user) {
  const levels = allowedLevels(user.role);
  const rows = getDb().prepare(`SELECT * FROM conclusions WHERE audience IN (${levels.map(() => '?').join(',')}) ORDER BY id DESC`).all(...levels);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    businessDate: row.business_date,
    createdAt: row.created_at,
    body: JSON.parse(row.body),
    snapshot: JSON.parse(row.snapshot),
    locked: true,
    note: '已发布结论按发布当时的口径和材料版本冻结，后续口径变更不会重算本页。'
  }));
}

export function insertFrozenConclusion({ title, businessDate, body, snapshot, createdBy, createdAt }) {
  getDb().prepare(`
    INSERT INTO conclusions (title, business_date, body, snapshot, source_report_id, audience, created_by, created_at)
    VALUES (?, ?, ?, ?, NULL, 'internal', ?, ?)
  `).run(title, businessDate, JSON.stringify(body), JSON.stringify(snapshot), createdBy, createdAt);
}
