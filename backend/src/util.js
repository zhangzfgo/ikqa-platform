export function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function nowStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export function today() {
  return nowStamp().slice(0, 10);
}

export function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

export const CATEGORIES = ['制度流程', '业务口径', '数据表', '会议纪要', '项目文档', '产品资料', '其他'];
export const LEVELS = ['public', 'internal', 'confidential'];
export const LEVEL_LABEL = { public: '公开', internal: '内部', confidential: '受限' };
export const ROLES = ['admin', 'knowledge_admin', 'analyst', 'staff'];

export function allowedLevels(role) {
  if (role === 'admin' || role === 'knowledge_admin') return [...LEVELS];
  if (role === 'analyst') return ['public', 'internal'];
  return ['public'];
}

export function canManageKnowledge(role) {
  return role === 'admin' || role === 'knowledge_admin';
}

export function isManager(role) {
  return role === 'admin' || role === 'knowledge_admin';
}

export function clampText(text, max = 80) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

export const NOT_FOUND = '资源不存在或无权访问';

export function splitParas(text) {
  const blocks = String(text || '').replace(/\r/g, '').split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const block of blocks) {
    if (block.length <= 420) {
      out.push(block);
      continue;
    }
    const sentences = block.split(/(?<=[。！？；])/);
    let buf = '';
    for (const sentence of sentences) {
      if ((buf + sentence).length > 320 && buf) {
        out.push(buf.trim());
        buf = sentence;
      } else {
        buf += sentence;
      }
    }
    if (buf.trim()) out.push(buf.trim());
  }
  return out;
}

export function unitsFromPlain(text) {
  return splitParas(text).map((content, index) => ({ location: `第${index + 1}段`, content }));
}

const DESENSE_RULES = [
  {
    name: '身份证',
    re: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
    repl: (m) => `${m.slice(0, 4)}**********${m.slice(-4)}`
  },
  {
    name: '手机号',
    re: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    repl: (m) => `${m.slice(0, 3)}****${m.slice(-4)}`
  },
  {
    name: '邮箱',
    re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    repl: (m) => {
      const [user, domain] = m.split('@');
      return `${user.slice(0, Math.min(3, user.length))}***@${domain}`;
    }
  },
  {
    name: '银行卡',
    re: /(?<!\d)\d{16,19}(?!\d)/g,
    repl: (m) => `${m.slice(0, 4)}********${m.slice(-4)}`
  },
  {
    name: '固定电话',
    re: /(?<!\d)0\d{2,3}-?\d{7,8}(?!\d)/g,
    repl: () => '0***-********'
  },
  {
    name: '标注姓名',
    re: /(联系人|联络人|姓名|同志)([:：]\s*)([\u4e00-\u9fa5]{2,4})/g,
    repl: (_m, label, sep, name) => `${label}${sep}${name.slice(0, 1)}*`
  }
];

export function desensitize(text) {
  let next = String(text || '');
  const hits = [];
  for (const rule of DESENSE_RULES) {
    let count = 0;
    next = next.replace(rule.re, (...args) => {
      count += 1;
      return rule.repl(...args);
    });
    if (count) hits.push({ type: rule.name, count });
  }
  return { text: next, hits, count: hits.reduce((sum, item) => sum + item.count, 0) };
}

export function shingles(text) {
  const source = String(text || '').replace(/\s+/g, '').slice(0, 8000);
  const set = new Set();
  for (let i = 0; i < source.length - 2; i += 1) set.add(source.slice(i, i + 3));
  return set;
}

export function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  const [small, large] = left.size < right.size ? [left, right] : [right, left];
  let inter = 0;
  for (const item of small) if (large.has(item)) inter += 1;
  return inter / (left.size + right.size - inter);
}

const STOP_WORDS = ['怎么样', '怎么办', '是什么', '有没有', '如何', '怎么', '是否', '什么', '哪些', '哪个', '请问', '一下', '对于', '关于', '进行', '我们', '你们', '他们', '为什么', '为何', '多久', '多少', '帮我', '请教', '能不能', '能否', '可以', '目前', '现在', '今天', '以及', '或者', '如果', '那么', '本周'];

export function buildLexicon(texts) {
  const lexicon = new Set();
  for (const text of texts) {
    const source = String(text || '');
    const clauses = source.split(/[^\u4e00-\u9fa5A-Za-z0-9\-]+/).filter(Boolean);
    for (const clause of clauses) {
      if (/^[A-Za-z0-9\-]+$/.test(clause)) {
        if (clause.length >= 2 && clause.length <= 32) lexicon.add(clause.toLowerCase());
        continue;
      }
      const compact = clause.replace(/\s+/g, '');
      const max = Math.min(compact.length, 1200);
      const slice = compact.slice(0, max);
      if (slice.length >= 2 && slice.length <= 18) lexicon.add(slice);
      for (let n = 2; n <= 8; n += 1) {
        for (let i = 0; i <= slice.length - n; i += 1) lexicon.add(slice.slice(i, i + n));
      }
    }
  }
  return lexicon;
}

export function keywordCoversQuestion(question, keywords) {
  let core = String(question || '').toLowerCase().replace(/\s+/g, '');
  const drops = [...STOP_WORDS].sort((a, b) => b.length - a.length);
  for (const word of drops) core = core.split(word).join('');
  core = core.replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
  if (core.length < 2) return true;
  const matched = keywords || [];
  if (matched.some((word) => String(word).length >= 4 || /[a-z0-9]/i.test(word))) return true;
  return matched.reduce((sum, word) => sum + String(word).length, 0) >= core.length;
}

export function keywordsOf(query, lexicon) {
  const q = String(query || '').toLowerCase().replace(/\s+/g, '');
  const hits = [];
  for (const phrase of lexicon) {
    const cleaned = phrase.replace(/(是|的|了|吗|呢|有)+$/g, '').replace(/^(的|了)+/g, '');
    if (cleaned.length < 2 || /^\d{1,3}$/.test(cleaned)) continue;
    if (q.includes(cleaned)) hits.push(cleaned);
  }
  hits.sort((a, b) => b.length - a.length || a.localeCompare(b, 'zh'));
  const kept = [];
  for (const hit of hits) {
    if (kept.some((item) => item.includes(hit))) continue;
    if (STOP_WORDS.includes(hit)) continue;
    kept.push(hit);
  }
  const long = kept.filter((item) => item.length >= 4 || /[a-z]/i.test(item));
  return (long.length ? long : kept).slice(0, 12);
}

export function extractBusinessDate(question) {
  const text = String(question || '');
  let match = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (match) return iso(match[1], match[2], match[3]);
  match = text.match(/(20\d{2})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = text.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月/);
  if (match) return iso(match[1], match[2], 1);
  match = text.match(/(20\d{2})\s*年/);
  if (match && /截至|当时|时点|口径|定义/.test(text)) return `${match[1]}-12-31`;
  return null;
}

function iso(y, m, d) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isFollowUp(question) {
  const text = String(question || '').trim();
  if (!text) return false;
  if (/^(那|这|上述|上面|刚才|继续|再|详细|展开|其中|它|该|此|时限|生效|版本)/.test(text)) return true;
  return text.length <= 8 && /[吗呢？?]$/.test(text);
}

export function wantsHistory(question) {
  return /历史|以前|旧口径|变更|对比|差异|演变|新旧|版本/.test(question || '');
}

export function normalizeQuestion(question) {
  return String(question || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '').slice(0, 80);
}
