import { writeAudit } from './audit.js';
import { getDb } from './db.js';
import { activeCount, countByLevel } from './materials.js';
import { addDays, allowedLevels, httpError, isManager, today } from './util.js';

export function currentDefinition(code = 'HIT') {
  return getDb().prepare(`
    SELECT * FROM stat_definitions
    WHERE code = ? AND effective_from <= ?
    ORDER BY effective_from DESC, version_no DESC
    LIMIT 1
  `).get(code, today());
}

export function currentStatParams() {
  const row = currentDefinition('HIT');
  const params = row ? JSON.parse(row.params) : { hitScore: 0.6, lowScore: 0.34 };
  return {
    hitScore: Number(params.hitScore ?? 0.6),
    lowScore: Number(params.lowScore ?? 0.34),
    definition: row
  };
}

export function listStatDefinitions() {
  return getDb().prepare('SELECT * FROM stat_definitions ORDER BY code, version_no DESC').all().map(present);
}

function present(row) {
  return {
    id: row.id,
    code: row.code,
    versionNo: row.version_no,
    name: row.name,
    definition: row.definition,
    params: JSON.parse(row.params),
    effectiveFrom: row.effective_from,
    changeNote: row.change_note,
    createdAt: row.created_at
  };
}

export function addStatDefinition(user, input, ip) {
  if (user.role !== 'admin') throw httpError(403, '仅系统管理员可以变更统计口径');
  if (!input.code || !input.name || !input.definition || !input.effectiveFrom || !input.changeNote) {
    throw httpError(400, '请完整填写统计口径');
  }
  const latest = getDb().prepare('SELECT MAX(version_no) AS n FROM stat_definitions WHERE code = ?').get(input.code);
  const versionNo = Number(latest?.n || 0) + 1;
  const params = JSON.stringify(input.params || {});
  const result = getDb().prepare(`
    INSERT INTO stat_definitions (code, version_no, name, definition, params, effective_from, change_note, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
  `).run(input.code, versionNo, input.name.trim(), input.definition.trim(), params, input.effectiveFrom, input.changeNote.trim(), user.id);
  writeAudit({
    actor: user,
    action: '统计口径变更',
    targetType: 'stat_definition',
    targetId: Number(result.lastInsertRowid),
    detail: `${input.code} v${versionNo} 自 ${input.effectiveFrom} 生效。旧口径保留。说明：${input.changeNote.trim().slice(0, 80)}`,
    ip
  });
  return present(getDb().prepare('SELECT * FROM stat_definitions WHERE id = ?').get(Number(result.lastInsertRowid)));
}

export function collectStats(user, { from, to, category } = {}) {
  const start = from || addDays(today(), -29);
  const end = to || today();
  const rows = getDb().prepare(`
    SELECT * FROM qa_records WHERE created_at >= ? AND created_at <= ? ORDER BY created_at
  `).all(`${start} 00:00:00`, `${end} 23:59:59`);
  const manager = isManager(user.role);
  const levels = allowedLevels(user.role);
  const filtered = rows.filter((row) => {
    if (!category) return true;
    const citations = JSON.parse(row.citations || '[]');
    return citations.some((item) => item.category === category);
  });
  const tally = { hit: 0, low_confidence: 0, miss: 0, denied: 0 };
  for (const row of filtered) tally[row.outcome] = (tally[row.outcome] || 0) + 1;
  const questions = filtered.length;
  const rated = questions - (tally.chat || 0);
  const hitRate = rated ? Number((tally.hit / rated).toFixed(4)) : 0;
  const byDayMap = new Map();
  for (const row of filtered) {
    const day = row.created_at.slice(0, 10);
    if (!byDayMap.has(day)) byDayMap.set(day, { day, questions: 0, hit: 0 });
    const bucket = byDayMap.get(day);
    bucket.questions += 1;
    if (row.outcome === 'hit') bucket.hit += 1;
  }
  const byCategoryMap = new Map();
  const citedIds = new Set();
  for (const row of filtered) {
    for (const cite of JSON.parse(row.citations || '[]')) {
      if (cite.type !== 'material') continue;
      if (!levels.includes(cite.level || 'public') && cite.level) continue;
      citedIds.add(cite.materialId);
      const key = cite.category || '未分类';
      byCategoryMap.set(key, (byCategoryMap.get(key) || 0) + 1);
    }
  }
  const visibleMaterials = getDb().prepare(`
    SELECT id, title, category, level FROM materials
    WHERE status IN ('active', 'revising') AND level IN (${levels.map(() => '?').join(',')})
    ORDER BY category, title
  `).all(...levels);
  const neverCited = visibleMaterials.filter((item) => !citedIds.has(item.id));
  const hotMap = new Map();
  for (const row of filtered) hotMap.set(row.question_norm, (hotMap.get(row.question_norm) || 0) + 1);
  const questionByNorm = new Map(filtered.map((row) => [row.question_norm, row.question]));
  const definition = currentDefinition('HIT');
  return {
    range: { from: start, to: end },
    category: category || '',
    definition: definition ? {
      code: definition.code,
      versionNo: definition.version_no,
      name: definition.name,
      definition: definition.definition,
      effectiveFrom: definition.effective_from,
      params: JSON.parse(definition.params)
    } : null,
    rules: [
      '提问量：统计周期内的问答记录条数，多轮对话每一轮各计 1 次。',
      '命中：授权范围内最高匹配分达到当前统计口径中的命中阈值，且答案含至少一条引用。',
      '低置信：有弱相关原文，但未达到命中阈值，答案中会提示不能直接当作结论。',
      '未查询到相关知识点：授权范围内没有可引用依据。对普通用户不区分“库内完全没有”和“超出授权”，避免泄露材料是否存在。',
      '命中率 = 命中数 / 提问量。低置信、未查到、越权拦截都不计入分子。',
      '知识条目：状态为有效或修订中的材料数，不含已下线、已合并条目，也不把历史版本重复计数。',
      '覆盖率分母是当前用户可见的有效知识条目。按主题筛选时，只统计引用了该主题的提问。',
      manager ? '管理员可另见越权拦截次数，该拆分不改变命中率分子和分母。' : '越权拦截在本视图中并入未查询到相关知识点。'
    ],
    summary: {
      questions,
      hit: tally.hit,
      lowConfidence: tally.low_confidence,
      miss: manager ? tally.miss : tally.miss + tally.denied,
      denied: manager ? tally.denied : undefined,
      hitRate
    },
    byDay: [...byDayMap.values()],
    byCategory: [...byCategoryMap.entries()].map(([name, count]) => ({ category: name, citations: count })),
    hot: [...hotMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([norm, count]) => ({
      question: questionByNorm.get(norm) || norm,
      count
    })),
    coverage: {
      activeItems: visibleMaterials.length,
      citedItems: visibleMaterials.filter((item) => citedIds.has(item.id)).length,
      rate: visibleMaterials.length ? Number((visibleMaterials.filter((item) => citedIds.has(item.id)).length / visibleMaterials.length).toFixed(4)) : 0,
      neverCited: neverCited.map((item) => ({ id: item.id, title: item.title, category: item.category, level: item.level })),
      globalActiveItems: manager ? activeCount() : undefined,
      byLevel: manager ? countByLevel() : undefined
    }
  };
}

export function statsCsv(stats) {
  const lines = [['部分', '项目', '数值']];
  lines.push(['概览', '起始日期', stats.range.from]);
  lines.push(['概览', '结束日期', stats.range.to]);
  lines.push(['概览', '提问量', stats.summary.questions]);
  lines.push(['概览', '命中', stats.summary.hit]);
  lines.push(['概览', '低置信', stats.summary.lowConfidence]);
  lines.push(['概览', '未查询到相关知识点', stats.summary.miss]);
  if (stats.summary.denied !== undefined) lines.push(['概览', '越权拦截', stats.summary.denied]);
  lines.push(['概览', '命中率', stats.summary.hitRate]);
  lines.push(['概览', '可见条目', stats.coverage.activeItems]);
  lines.push(['概览', '已引用条目', stats.coverage.citedItems]);
  for (const row of stats.byDay) lines.push(['按日', row.day, row.questions]);
  for (const row of stats.byCategory) lines.push(['按主题引用次数', row.category, row.citations]);
  for (const row of stats.hot) lines.push(['高频问题', row.question, row.count]);
  for (const row of stats.coverage.neverCited) lines.push(['周期内未被引用', row.title, row.category]);
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\n')}`;
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
