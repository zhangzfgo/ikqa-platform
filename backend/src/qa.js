import { writeAudit, writeQaRecord } from './audit.js';
import { applicableVersion, caliberCandidates } from './calibers.js';
import { getDb } from './db.js';
import { complete, completeStream, resolveConfig } from './llm.js';
import { corpus, corpusDistilled } from './materials.js';
import { currentStatParams } from './stats.js';
import {
  allowedLevels, buildLexicon, clampText, desensitize, extractBusinessDate, httpError,
  isFollowUp, keywordCoversQuestion, keywordsOf, normalizeQuestion, nowStamp, today, wantsHistory
} from './util.js';

const NO_EVIDENCE = '未查到或无权限。当前账号授权范围内没有可引用依据，因此不能给出结论，也不会编造答案；系统同时不会透露授权范围之外是否存在相关材料。';

function actorOf(user) {
  return { id: user.id, display_name: user.displayName || user.display_name, name: user.displayName };
}

function materialCandidates(levels, historical) {
  const chunks = corpus(levels, { includeHistorical: historical }).map((row) => ({
    kind: 'material',
    chunkId: row.chunk_id,
    materialId: row.material_id,
    versionId: row.version_id,
    title: row.title,
    category: row.category,
    level: row.level,
    status: row.status,
    versionNo: row.version_no,
    versionCreatedAt: row.version_created_at,
    location: row.location,
    content: row.content,
    distilled: false
  }));
  if (historical) return chunks;
  const points = corpusDistilled(levels).map((row) => ({
    kind: 'material',
    chunkId: row.chunk_id,
    materialId: row.material_id,
    versionId: row.version_id,
    title: row.title,
    category: row.category,
    level: row.level,
    status: row.status,
    versionNo: row.version_no,
    versionCreatedAt: row.version_created_at,
    location: row.location,
    content: `${row.subject}：${row.content}`,
    distilled: true
  }));
  return [...chunks, ...points];
}

function uniqueRanked(ranked) {
  const seen = new Set();
  const out = [];
  for (const row of ranked.sort((a, b) => b.score - a.score || Number(b.item.distilled) - Number(a.item.distilled))) {
    const key = `${row.item.title}|${row.item.location}|${String(row.item.content).replace(/\s+/g, '').slice(0, 96)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function unsupportedTokens(text, evidence) {
  const numbers = String(text).match(/\d+(?:\.\d+)?%?/g) || [];
  const codes = String(text).match(/[A-Za-z]{2,}-\d+/g) || [];
  const hay = evidence.toLowerCase();
  return [
    ...numbers.filter((item) => !evidence.includes(item)),
    ...codes.filter((item) => !hay.includes(item.toLowerCase()))
  ];
}

export async function polishAnswer(evidence, composed) {
  const evidenceText = evidence.support.map((row) => `${row.item.title}\n${row.item.content}`).join('\n');
  let lead = null;
  try {
    lead = await complete([
      {
        role: 'system',
        content: '你是企业知识问答助手。只根据给定依据写一段简洁中文结论。不要编造数字、代号或口径版本。依据冲突时两种说法都要保留。每句结论后用（出处：材料或口径名）标注。不要使用“口径适用”“原文依据”“差异提示”“版本说明”“风险提示”这些标题。依据不足时只回复：无法根据给定依据回答。'
      },
      { role: 'user', content: `问题：${evidence.expanded}\n业务时点：${evidence.date}\n\n依据：\n${evidenceText.slice(0, 8000)}` }
    ], { timeout: 25000, temperature: 0.1 });
  } catch {
    lead = null;
  }
  if (!lead || /无法根据给定依据回答/.test(lead) || unsupportedTokens(lead, evidenceText).length) {
    return { ...composed, aiUsed: false };
  }
  const cleaned = lead.replace(/口径适用：|原文依据：|差异提示：|版本说明：|风险提示：/g, '').trim().slice(0, 1200);
  if (!cleaned) return { ...composed, aiUsed: false };
  return { ...composed, aiUsed: true, answer: `综合回答：\n${cleaned}\n\n${composed.answer}` };
}

function scoreItem(item, keywords) {
  const hay = `${item.title}\n${item.name || ''}\n${item.code || ''}\n${item.content}`.toLowerCase();
  const matched = keywords.filter((word) => hay.includes(String(word).toLowerCase()));
  return {
    item,
    matched,
    score: keywords.length ? matched.length / keywords.length : 0
  };
}

function judge(best, params) {
  if (!best || !best.matched.length) return 'none';
  const distinctive = best.matched.some((word) => word.length >= 4 || /[a-z0-9]/i.test(word)) || best.matched.length >= 2;
  if (best.score >= params.hitScore && distinctive) return 'hit';
  if (best.score >= params.lowScore) return 'low';
  return 'none';
}

function pickSupport(ranked, level) {
  if (!ranked.length) return [];
  const best = ranked[0].score;
  return ranked.filter((row) => row.score >= Math.max(level === 'hit' ? 0.6 : 0.34, best - 0.34) && row.matched.length)
    .slice(0, 6);
}

function sentences(content, keywords) {
  const parts = String(content).split(/(?<=[。！？；\n])/).map((item) => item.trim()).filter(Boolean);
  const ranked = parts.map((text) => ({ text, n: keywords.filter((word) => text.toLowerCase().includes(String(word).toLowerCase())).length }))
    .sort((a, b) => b.n - a.n);
  const chosen = ranked.filter((item) => item.n > 0).slice(0, 2).map((item) => item.text);
  return chosen.length ? chosen : parts.slice(0, 1);
}

function cite(item) {
  if (item.kind === 'caliber') {
    return {
      type: 'caliber',
      caliberId: item.caliberId,
      versionId: item.versionId,
      title: item.title,
      code: item.code,
      versionNo: item.versionNo,
      level: item.level,
      location: item.applicable ? '定义' : '历史定义',
      effectiveFrom: item.effectiveFrom,
      effectiveTo: item.effectiveTo
    };
  }
    return {
      type: 'material',
      materialId: item.materialId,
      chunkId: item.chunkId,
      versionId: item.versionId,
    title: item.title,
    versionNo: item.versionNo,
    location: item.location,
      status: item.status,
      category: item.category,
      level: item.level
    };
}

function labelOf(item) {
  if (item.kind === 'caliber') return `口径 ${item.code} v${item.versionNo} · ${item.applicable ? '定义' : '历史定义'}`;
  return `《${item.title}》v${item.versionNo} · ${item.location}`;
}

function findConflicts(items) {
  const bag = [];
  const pattern = /([^\s，。；：:]{2,18}?)(?:是指|定义为|时限为|代号为)\s*([^，。；\n]{2,60})/g;
  for (const item of items) {
    const text = item.content;
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      bag.push({ label: match[1].replace(/^(其中|另外|以及)/, ''), value: match[2].trim(), item });
    }
  }
  const groups = new Map();
  for (const entry of bag) {
    const key = entry.label.replace(/口径编码.*/, '').trim();
    if (key.length < 2) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const conflicts = [];
  for (const [label, entries] of groups) {
    const uniq = [];
    for (const entry of entries) {
      if (!uniq.some((item) => item.value === entry.value)) uniq.push(entry);
    }
    if (uniq.length < 2) continue;
    conflicts.push({
      label,
      statements: uniq.map((entry) => ({ value: entry.value, source: labelOf(entry.item), citation: cite(entry.item) }))
    });
  }
  return conflicts.slice(0, 4);
}

function selectCaliberItems(candidates, date, historical) {
  const grouped = new Map();
  for (const item of candidates) {
    if (!grouped.has(item.caliberId)) grouped.set(item.caliberId, []);
    grouped.get(item.caliberId).push(item);
  }
  const selected = [];
  const gaps = [];
  for (const items of grouped.values()) {
    const versions = items.map((item) => ({ ...item, effectiveFrom: item.effectiveFrom, effectiveTo: item.effectiveTo }));
    const applicable = applicableVersion(items, date);
    if (!applicable) {
      gaps.push(items[0]);
      continue;
    }
    const chosen = historical ? items : [applicable];
    for (const item of chosen) {
      selected.push({ ...item, applicable: applicable.versionId === item.versionId, location: applicable.versionId === item.versionId ? '定义' : '历史定义' });
    }
  }
  return { selected, gaps };
}

export function retrieveEvidence({ user, question, businessDate, history = [] }) {
  const date = businessDate || extractBusinessDate(question) || today();
  const expanded = history.length && isFollowUp(question)
    ? `${[...history].reverse().find((item) => item.role === 'user')?.content || ''} ${question}`
    : question;
  const historical = wantsHistory(expanded);
  const visibleLevels = allowedLevels(user.role);
  const hiddenLevels = ['public', 'internal', 'confidential'].filter((level) => !visibleLevels.includes(level));
  const params = currentStatParams();

  const visibleRaw = [...materialCandidates(visibleLevels, false), ...caliberCandidates(visibleLevels)];
  const hiddenRaw = [...materialCandidates(hiddenLevels, false), ...caliberCandidates(hiddenLevels)];
  const { selected: visibleCalibers, gaps } = selectCaliberItems(visibleRaw.filter((item) => item.kind === 'caliber'), date, historical);
  const { selected: hiddenCalibers } = selectCaliberItems(hiddenRaw.filter((item) => item.kind === 'caliber'), date, historical);
  const visible = [...visibleRaw.filter((item) => item.kind === 'material'), ...visibleCalibers];
  const hidden = [...hiddenRaw.filter((item) => item.kind === 'material'), ...hiddenCalibers];
  const lexicon = buildLexicon([...visible, ...hidden].map((item) => `${item.title} ${item.name || ''} ${item.code || ''} ${item.content}`));
  const keywords = keywordsOf(expanded, lexicon);
  const rankedVisible = uniqueRanked(visible.map((item) => scoreItem(item, keywords)).filter((row) => row.score > 0));
  const rankedHidden = uniqueRanked(hidden.map((item) => scoreItem(item, keywords)).filter((row) => row.score > 0));
  const visibleJudge = keywords.length && keywordCoversQuestion(expanded, rankedVisible[0]?.matched) ? judge(rankedVisible[0], params) : 'none';
  const hiddenJudge = keywords.length && keywordCoversQuestion(expanded, rankedHidden[0]?.matched) ? judge(rankedHidden[0], params) : 'none';
  return {
    date,
    expanded,
    followUp: expanded !== question,
    historical,
    keywords,
    params,
    visibleJudge,
    hiddenJudge,
    hiddenIds: hiddenJudge === 'hit' ? [...new Set(rankedHidden.filter((row) => row.item.kind === 'material' && row.score >= params.hitScore).map((row) => row.item.materialId))] : [],
    support: visibleJudge === 'none' ? [] : pickSupport(rankedVisible, visibleJudge),
    gaps: gaps.filter((item) => keywords.some((word) => `${item.name}${item.code}${item.content}`.includes(word)))
  };
}

export function composeAnswer(evidence) {
  const { support, date, gaps, followUp } = evidence;
  const items = support.map((row) => row.item);
  const conflicts = findConflicts(items);
  const risks = [];
  if (evidence.visibleJudge === 'low') risks.push('匹配置信度较低，只展示弱相关原文，不能直接当作确定结论。');
  if (gaps.length) risks.push(`业务时点 ${date} 对「${gaps.map((item) => item.name).join('、')}」没有生效口径，系统不套用其他日期的版本。`);
  if (!items.some((item) => /\d/.test(item.content)) && /多少|几|数量|占比|比率|人数/.test(evidence.expanded)) {
    risks.push('提问涉及数量，但引用材料中没有可核对的数字，系统不补数。');
  }
  const caliberLines = items.filter((item) => item.kind === 'caliber' && item.applicable).map((item) => (
    `适用口径 ${item.code} v${item.versionNo}（${item.effectiveFrom} 至 ${item.effectiveTo || '长期'}，适用范围：${item.scope}）：${item.name}是指${item.definition}。（出处：${labelOf(item)}）`
  ));
  const quoteLines = [];
  for (const row of support) {
    for (const sentence of sentences(row.item.content, evidence.keywords)) {
      quoteLines.push(`${sentence}（出处：${labelOf(row.item)}）`);
    }
  }
  const conflictLines = conflicts.map((conflict) => {
    const lines = conflict.statements.map((item) => `- ${item.value}（出处：${item.source}）`);
    return `「${conflict.label}」存在不一致表述，并列如下，系统不静默取舍：\n${lines.join('\n')}`;
  });
  const versionNotes = versionNotesOf(items);
  if (items.some((item) => item.status === 'revising')) {
    risks.push('部分材料正在修订。本次只使用修订完成前仍有效的版本，不引用未发布内容。');
  }
  const head = evidence.visibleJudge === 'low'
    ? '置信度较低。以下仅罗列授权范围内的弱相关原文，请核对出处后再使用。'
    : `按业务时点 ${date}，在当前授权范围内可引用的依据如下。`;
  const blocks = [head];
  if (followUp) blocks.push('本轮按追问处理，已结合上一问的上下文检索。');
  if (caliberLines.length) blocks.push(`口径适用：\n${caliberLines.join('\n')}`);
  blocks.push(`原文依据：\n${quoteLines.map((line, index) => `${index + 1}. ${line}`).join('\n')}`);
  if (conflictLines.length) blocks.push(`差异提示：\n${conflictLines.join('\n')}`);
  if (versionNotes.length) blocks.push(`版本说明：\n${versionNotes.join('\n')}`);
  if (risks.length) blocks.push(`风险提示：\n${risks.map((item) => `- ${item}`).join('\n')}`);
  const citations = [];
  for (const item of items) {
    const key = item.kind === 'caliber' ? `c${item.versionId}` : `m${item.chunkId}`;
    if (!citations.some((citeItem) => citeItem.key === key)) citations.push({ ...cite(item), key, snippet: sentences(item.content, evidence.keywords)[0] || '' });
  }
  return { answer: blocks.join('\n\n'), citations, conflicts, risks, versionNotes, caliberLines };
}

async function openModelAnswer(question, history, onDelta) {
  const prior = (history || []).slice(-6).map((item) => ({
    role: item.role === 'assistant' ? 'assistant' : 'user',
    content: String(item.content || '').slice(0, 800)
  }));
  const messages = [
    {
      role: 'system',
      content: `你是企业知识问答平台接入的 ${resolveConfig().model}。当前用户授权范围内没有可引用的已入库材料，请直接回答，不要拒绝。
用户问你是什么模型时，直接说明是 ${resolveConfig().model}。
回答第一句写明：知识库里没有可引用依据，下面是模型自身的回答，不是材料原文。
不要编造公司内部文号、出处或“根据某份材料”。不要推测授权范围之外是否存在相关材料。`
    },
    ...prior,
    { role: 'user', content: question }
  ];
  if (onDelta) return completeStream(messages, { temperature: 0.4, timeout: 60000, onDelta });
  return complete(messages, { temperature: 0.4, timeout: 45000 });
}

function passageLocation(item) {
  return String(item.location).match(/第\d+页/)?.[0] || item.location;
}

function passageKey(item) {
  return `${item.kind}|${item.versionId}|${passageLocation(item)}`;
}

function visiblePassages(user, date) {
  const levels = allowedLevels(user.role);
  const materials = materialCandidates(levels, false);
  const { selected } = selectCaliberItems(caliberCandidates(levels), date, false);
  const groups = new Map();
  for (const item of [...materials, ...selected]) {
    const key = passageKey(item);
    const piece = String(item.content || '').trim();
    if (!groups.has(key)) {
      groups.set(key, { ...item, location: passageLocation(item), content: piece });
      continue;
    }
    const group = groups.get(key);
    if (piece && !group.content.includes(piece)) group.content = `${group.content}\n${piece}`;
  }
  return [...groups.values()];
}

function parseModelJson(raw) {
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function knowledgeGate(onDelta) {
  let pending = '';
  let mode = 'wait';
  return {
    push(piece) {
      if (!onDelta) return;
      if (mode === 'text') {
        onDelta(piece);
        return;
      }
      if (mode === 'hold') return;
      pending += piece;
      const text = pending.trimStart();
      if (!text) return;
      if (text.startsWith('{') || text.startsWith('无法根据给定材料回答') || '无法根据给定材料回答'.startsWith(text)) {
        if (text.startsWith('{') || text.startsWith('无法根据给定材料回答')) mode = 'hold';
        return;
      }
      mode = 'text';
      onDelta(pending);
      pending = '';
    },
    held() {
      return mode !== 'text';
    }
  };
}

function groundKnowledgeAnswer(raw, chosen) {
  const text = String(raw || '').trim();
  const parsed = parseModelJson(text);
  let answer = '';
  let wanted = new Set();
  if (parsed) {
    if (!parsed.covered || !String(parsed.answer || '').trim()) return { covered: false };
    answer = String(parsed.answer).trim();
    wanted = new Set((Array.isArray(parsed.passages) ? parsed.passages : []).map(String));
  } else if (!text || text === '无法根据给定材料回答' || text.startsWith('无法根据给定材料回答')) {
    return { covered: false };
  } else {
    answer = text;
  }
  const marked = chosen.filter((item) => answer.includes(`【${item.tag}】`));
  const used = chosen.filter((item) => wanted.has(item.tag));
  const pool = (used.length ? used : marked).slice(0, 8);
  if (!pool.length) return { covered: false };
  const evidenceText = pool.map((item) => item.item.content).join('\n');
  // 先确认引用有效，再排除系统分配的段落编号，避免把编号当成正文数字。
  const tags = new Set(pool.map((entry) => entry.tag));
  const references = [...answer.matchAll(/【(P\d+)】/g)];
  if (references.some((match) => !tags.has(match[1]))) return { covered: false };
  const claims = answer.replace(/【P\d+】/g, '');
  if (unsupportedTokens(claims.normalize('NFKC'), evidenceText.normalize('NFKC')).length) return { covered: false };
  const items = pool.map((item) => item.item);
  const citations = [];
  for (const item of items) {
    const key = item.kind === 'caliber' ? `c${item.versionId}` : `m${item.chunkId}`;
    if (!citations.some((citeItem) => citeItem.key === key)) citations.push({ ...cite(item), key });
  }
  return {
    covered: true,
    extra: {
      answer,
      citations,
      conflicts: findConflicts(items),
      risks: [],
      versionNotes: versionNotesOf(items),
      caliberLines: [],
      aiUsed: true
    }
  };
}

async function answerFromKnowledge(user, question, evidence, history, onDelta) {
  const { date, support, visibleJudge } = evidence;
  const passages = visiblePassages(user, date);
  if (!passages.length) return { covered: false };
  const packed = passages.map((item, index) => ({
    tag: `P${index + 1}`,
    item,
    block: `【P${index + 1}】《${item.title}》${item.location}\n${String(item.content).slice(0, 1400)}`
  }));
  let chosen = packed;
  if (packed.map((item) => item.block).join('\n\n').length > 18000) {
    const catalog = packed.map((item) => `${item.tag}\t《${item.item.title}》${item.item.location}\t${String(item.item.content).replace(/\s+/g, ' ').slice(0, 160)}`).join('\n');
    const picked = parseModelJson(await complete([
      { role: 'system', content: '你只负责从目录中选出能用来回答问题的段落编号，最多 8 个。不能回答就让 passages 为空。只输出 JSON：{"passages":["P1"]}' },
      { role: 'user', content: `问题：${question}\n业务时点：${date}\n\n${catalog.slice(0, 18000)}` }
    ], { timeout: 45000, temperature: 0, maxTokens: 1600 }));
    const ids = Array.isArray(picked?.passages) ? picked.passages.map(String) : [];
    // 目录可能被截断或选段模型可能返回空结果，保留权限范围内已命中的段落。
    const matched = new Set(visibleJudge === 'hit' ? support.map((row) => passageKey(row.item)) : []);
    const hits = packed.filter((entry) => matched.has(passageKey(entry.item)));
    const selected = packed.filter((entry) => ids.includes(entry.tag));
    chosen = [...new Set([...hits, ...selected])].slice(0, 8);
    if (!chosen.length) return { covered: false };
  }
  const prior = (history || []).slice(-4).map((item) => `${item.role === 'assistant' ? '答' : '问'}：${String(item.content || '').slice(0, 300)}`).join('\n');
  const messages = [
    {
      role: 'system',
      content: `你是企业知识问答助手。用户消息里的段落是其有权查看、且已脱敏的知识库内容。请先读完全部段落，再回答。
只要某段出现了问题涉及的事项、条件、时限或处理办法，就必须据此回答，不要说知识库没有。
事实必须来自段落，并在对应句末用【P编号】标注。说法冲突时并列保留。
不要推测授权范围外是否还有材料，也不要补充段落里没有的数字。
确实没有任何相关段落时，只输出：无法根据给定材料回答
能回答时直接输出回答正文，不要 JSON，不要代码块。`
    },
    { role: 'user', content: `${prior ? `最近对话：\n${prior}\n\n` : ''}问题：${question}\n业务时点：${date}\n\n${chosen.map((item) => item.block).join('\n\n')}` }
  ];
  const gate = knowledgeGate(onDelta);
  const raw = onDelta
    ? await completeStream(messages, { timeout: 90000, temperature: 0.1, maxTokens: 1400, onDelta: (piece) => gate.push(piece) })
    : await complete(messages, { timeout: 60000, temperature: 0.1, maxTokens: 1400 });
  const grounded = groundKnowledgeAnswer(raw, chosen);
  if (grounded.covered && onDelta && gate.held()) onDelta(grounded.extra.answer);
  return grounded;
}

function versionNotesOf(items) {
  const map = new Map();
  for (const item of items) {
    if (item.kind !== 'material' || map.has(item.materialId)) continue;
    map.set(item.materialId, `《${item.title}》本次适用当前有效版本 v${item.versionNo}（版本时间 ${item.versionCreatedAt}），材料状态为${item.status === 'revising' ? '修订中' : '有效'}。历史版本已保留，本次不作为结论依据。`);
  }
  return [...map.values()];
}

export async function answerQuestion({ user, question, businessDate, conversationId, history, ip, persist = true, onEvent }) {
  const emit = typeof onEvent === 'function' ? onEvent : () => {};
  const cleanQuestion = desensitize(String(question || '').trim());
  if (!cleanQuestion.text) throw httpError(400, '请输入问题');
  const evidence = retrieveEvidence({ user, question: cleanQuestion.text, businessDate, history });
  let outcome = 'miss';
  if (evidence.visibleJudge === 'hit') outcome = 'hit';
  else if (evidence.visibleJudge === 'low') outcome = 'low_confidence';
  else if (evidence.hiddenJudge === 'hit') outcome = 'denied';

  let extra = { answer: NO_EVIDENCE, citations: [], conflicts: [], risks: [], versionNotes: [], caliberLines: [], aiUsed: false };
  const aiOn = resolveConfig().enabled;
  let knowledgeFailed = false;
  let streamed = false;
  const pushDelta = (text) => {
    if (!text) return;
    streamed = true;
    emit({ type: 'delta', text });
  };
  if (aiOn) {
    emit({ type: 'status', text: '正在阅读你能看到的材料' });
    try {
      const ai = await answerFromKnowledge(user, cleanQuestion.text, evidence, history, onEvent ? pushDelta : null);
      if (ai?.covered) {
        outcome = 'hit';
        extra = ai.extra;
        if (onEvent && !streamed) pushDelta(extra.answer);
      } else if (outcome === 'hit' && evidence.support.length) {
        const originals = new Set(evidence.support.filter(({ item }) => !item.distilled).map(({ item }) => item.chunkId));
        const support = evidence.support.filter(({ item }) => !item.distilled || !originals.has(item.chunkId));
        extra = composeAnswer({ ...evidence, support });
      } else {
        if (streamed) {
          streamed = false;
          emit({ type: 'replace', text: '' });
        }
        if (outcome !== 'denied') outcome = 'miss';
      }
    } catch (error) {
      knowledgeFailed = true;
      outcome = outcome === 'denied' ? 'denied' : 'miss';
      extra = {
        answer: `模型调用失败：${error.message || '请稍后重试'}。本次没有改用关键词摘录。`,
        citations: [],
        conflicts: [],
        risks: [],
        versionNotes: [],
        caliberLines: [],
        aiUsed: false
      };
    }
  }
  if (!aiOn && (outcome === 'hit' || outcome === 'low_confidence')) {
    extra = await polishAnswer(evidence, composeAnswer(evidence));
  }
  if (!knowledgeFailed && (outcome === 'miss' || outcome === 'denied')) {
    try {
      if (onEvent) emit({ type: 'status', text: '材料里没有可直接引用的依据，正在请模型回答' });
      const text = await openModelAnswer(cleanQuestion.text, history, onEvent ? pushDelta : null);
      if (text) {
        extra = { answer: text, citations: [], conflicts: [], risks: [], versionNotes: [], caliberLines: [], aiUsed: true };
      }
    } catch (error) {
      extra = {
        ...extra,
        answer: `${NO_EVIDENCE}\n\n模型调用失败：${error.message || '请稍后重试'}`
      };
    }
  }
  const publicOutcome = outcome === 'hit' ? 'hit' : outcome === 'low_confidence' ? 'low_confidence' : extra.aiUsed ? 'chat' : 'no_evidence';
  const answer = extra.answer;
  if (onEvent && answer && !streamed) emit({ type: 'replace', text: answer });
  else if (onEvent && streamed && answer) emit({ type: 'replace', text: answer });

  const payload = {
    answer,
    outcome,
    publicOutcome,
    businessDate: evidence.date,
    followUp: evidence.followUp,
    keywords: evidence.keywords,
    citations: extra.citations,
    conflicts: extra.conflicts,
    risks: extra.risks,
    versionNotes: extra.versionNotes,
    caliberApplications: extra.caliberLines,
    aiUsed: Boolean(extra.aiUsed)
  };

  if (!persist) return payload;

  const db = getDb();
  let convId = conversationId ? Number(conversationId) : null;
  if (convId) {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(convId, user.id);
    if (!conv) throw httpError(404, '会话不存在');
  } else {
    const stamp = nowStamp();
    const created = db.prepare('INSERT INTO conversations (user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(user.id, clampText(cleanQuestion.text, 24), stamp, stamp);
    convId = Number(created.lastInsertRowid);
  }
  const stamp = nowStamp();
  db.prepare('INSERT INTO messages (conversation_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(convId, 'user', cleanQuestion.text, null, stamp);
  const meta = {
    publicOutcome,
    businessDate: evidence.date,
    citations: extra.citations,
    conflicts: extra.conflicts,
    risks: extra.risks,
    versionNotes: extra.versionNotes,
    followUp: evidence.followUp,
    aiUsed: Boolean(extra.aiUsed)
  };
  db.prepare('INSERT INTO messages (conversation_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(convId, 'assistant', answer, JSON.stringify(meta), stamp);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(stamp, convId);
  writeQaRecord({
    user_id: user.id,
    conversation_id: convId,
    question: cleanQuestion.text,
    question_norm: normalizeQuestion(cleanQuestion.text),
    answer,
    outcome,
    public_outcome: publicOutcome,
    business_date: evidence.date,
    citations: JSON.stringify(extra.citations),
    risks: JSON.stringify(extra.risks),
    version_note: extra.versionNotes.join(' '),
    created_at: stamp
  });
  const auditDetail = outcome === 'denied'
    ? `越权问答已拦截。授权范围外匹配材料编号：${evidence.hiddenIds.join(',') || '口径条目'}。问题：${clampText(cleanQuestion.text)}`
    : `结果=${outcome}，业务时点=${evidence.date}，问题：${clampText(cleanQuestion.text)}`;
  writeAudit({
    actor: actorOf(user),
    action: outcome === 'denied' ? '问答越权拦截' : '问答',
    targetType: 'conversation',
    targetId: convId,
    detail: auditDetail,
    ip
  });
  return { conversationId: convId, ...payload, internalOutcome: undefined };
}

export function listConversations(user) {
  return getDb().prepare('SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50')
    .all(user.id)
    .map((row) => ({ id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at }));
}

export function getConversation(user, id) {
  const conv = getDb().prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!conv) throw httpError(404, '会话不存在');
  const messages = getDb().prepare('SELECT role, content, meta, created_at FROM messages WHERE conversation_id = ? ORDER BY id').all(id);
  return {
    id: conv.id,
    title: conv.title,
    messages: messages.map((row) => ({
      role: row.role,
      content: row.content,
      createdAt: row.created_at,
      meta: row.meta ? JSON.parse(row.meta) : null
    }))
  };
}
