import { Router } from 'express';
import multer from 'multer';
import { hashKey, publicUser, readToken, signToken, verifyPassword, hashPassword } from './auth.js';
import { verifyAudit, verifyQa, writeAudit } from './audit.js';
import { addCaliberVersion, createCaliber, listCalibers, retireCaliber } from './calibers.js';
import { getDb } from './db.js';
import { listEvalRuns, runEval, saveEvalRun } from './eval.js';
import { distillAllCurrent, distillMaterial } from './distill.js';
import { publicAiStatus, saveAiConfig, testAi } from './llm.js';
import { addVersion, createMaterial, deleteMaterial, getMaterial, listMaterials, mergeMaterial, setMaterialStatus } from './materials.js';
import { fetchWebpage, parseUpload } from './parse.js';
import { answerQuestion, getConversation, listConversations } from './qa.js';
import { generateReport, listConclusions, listReports, publishConclusion } from './report.js';
import { DEMO_API_KEY } from './seed.js';
import { addStatDefinition, collectStats, listStatDefinitions, statsCsv } from './stats.js';
import { createBackup, listBackups, restoreBackup } from './system.js';
import { CATEGORIES, LEVELS, ROLES, httpError, nowStamp } from './util.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 20 } });

function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function sessionUser(row) {
  return { id: row.id, username: row.username, role: row.role, display_name: row.display_name, displayName: row.display_name, department: row.department, status: row.status };
}

function auth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const data = readToken(token);
  if (!data) return next(httpError(401, '未登录或登录已过期'));
  const user = getDb().prepare(`SELECT * FROM users WHERE id = ? AND status = 'active'`).get(data.uid);
  if (!user) return next(httpError(401, '未登录或登录已过期'));
  req.user = sessionUser(user);
  next();
}

function ipOf(req) {
  return req.ip || 'local';
}

async function finishIngest(user, result) {
  if (!result?.material) return result;
  const current = result.material.versions?.find((item) => item.isCurrent);
  if (!current) return result;
  result.distill = await distillMaterial(result.material.id, user);
  if (result.distill?.provider === 'ai') result.material = getMaterial(user, result.material.id);
  return result;
}

function decodeFilename(name) {
  const decoded = Buffer.from(String(name || ''), 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? String(name || '') : decoded;
}

async function materialFromUpload(req) {
  if (!req.file) throw httpError(400, '请选择文件');
  const units = await parseUpload(req.file.originalname, req.file.buffer);
  return {
    title: req.body.title,
    category: req.body.category,
    level: req.body.level,
    sourceType: 'file',
    fileName: decodeFilename(req.file.originalname),
    changeNote: req.body.changeNote,
    force: req.body.force === 'true' || req.body.force === true,
    units
  };
}

export function apiRouter() {
  const router = Router();
  router.get('/health', (_req, res) => res.json({ ok: true, data: { service: 'ikqa', time: nowStamp() } }));

  router.post('/auth/login', wrap((req, res) => {
    const { username, password } = req.body || {};
    const row = getDb().prepare('SELECT * FROM users WHERE username = ?').get(String(username || ''));
    const passed = row && row.status === 'active' && verifyPassword(password || '', row.password_hash);
    if (!passed) {
      writeAudit({ actor: { id: 0, display_name: '未登录' }, action: '登录失败', targetType: 'user', targetId: String(username || ''), detail: '用户名或口令不正确', ip: ipOf(req) });
      throw httpError(401, '用户名或口令不正确');
    }
    writeAudit({ actor: sessionUser(row), action: '登录', targetType: 'user', targetId: row.id, detail: `${row.username} 登录`, ip: ipOf(req) });
    res.json({ ok: true, data: { token: signToken(row), user: publicUser(row) } });
  }));

  router.get('/meta', auth, wrap((req, res) => {
    res.json({ ok: true, data: meta(req.user) });
  }));
  router.get('/me', auth, (req, res) => res.json({ ok: true, data: publicUser(req.user) }));

  router.get('/materials', auth, wrap((req, res) => {
    res.json({ ok: true, data: listMaterials(req.user, req.query) });
  }));
  router.get('/materials/:id', auth, wrap((req, res) => {
    res.json({ ok: true, data: getMaterial(req.user, Number(req.params.id)) });
  }));
  router.post('/materials', auth, wrap(async (req, res) => {
    const { title, category, level, content, changeNote, force, sourceType } = req.body || {};
    res.json({ ok: true, data: await finishIngest(req.user, createMaterial(req.user, { title, category, level, content, changeNote, force, sourceType: sourceType || 'online' }, ipOf(req))) });
  }));
  router.post('/materials/upload', auth, upload.single('file'), wrap(async (req, res) => {
    res.json({ ok: true, data: await finishIngest(req.user, createMaterial(req.user, await materialFromUpload(req), ipOf(req))) });
  }));
  router.post('/materials/webpage', auth, wrap(async (req, res) => {
    const text = await fetchWebpage(req.body?.url);
    res.json({ ok: true, data: await finishIngest(req.user, createMaterial(req.user, {
      title: req.body?.title,
      category: req.body?.category,
      level: req.body?.level,
      content: text,
      changeNote: req.body?.changeNote,
      force: Boolean(req.body?.force),
      sourceType: 'webpage',
      fileName: req.body?.url
    }, ipOf(req))) });
  }));
  router.post('/materials/batch', auth, wrap(async (req, res) => {
    const items = req.body?.items || [];
    if (!Array.isArray(items) || !items.length || items.length > 30) throw httpError(400, '请提供 1 到 30 条材料');
    const saved = [];
    for (const item of items) {
      const result = createMaterial(req.user, { ...item, sourceType: 'batch', force: Boolean(req.body?.force) }, ipOf(req));
      if (result.needConfirm) return res.json({ ok: true, data: { needConfirm: true, similar: result.similar, saved } });
      await finishIngest(req.user, result);
      saved.push(result.material.id);
    }
    res.json({ ok: true, data: { needConfirm: false, saved } });
  }));
  router.post('/materials/:id/versions', auth, wrap(async (req, res) => {
    res.json({ ok: true, data: await finishIngest(req.user, addVersion(req.user, Number(req.params.id), req.body || {}, ipOf(req))) });
  }));
  router.post('/materials/:id/versions/upload', auth, upload.single('file'), wrap(async (req, res) => {
    const parsed = await materialFromUpload(req);
    res.json({ ok: true, data: await finishIngest(req.user, addVersion(req.user, Number(req.params.id), parsed, ipOf(req))) });
  }));
  router.delete('/materials/:id', auth, wrap((req, res) => {
    res.json({ ok: true, data: deleteMaterial(req.user, Number(req.params.id), ipOf(req)) });
  }));
  router.post('/materials/:id/status', auth, wrap((req, res) => {
    res.json({ ok: true, data: setMaterialStatus(req.user, Number(req.params.id), req.body?.status, ipOf(req)) });
  }));
  router.post('/materials/:id/distill', auth, wrap(async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能蒸馏材料');
    getMaterial(req.user, Number(req.params.id));
    const distill = await distillMaterial(Number(req.params.id), req.user);
    res.json({ ok: true, data: { distill, material: getMaterial(req.user, Number(req.params.id)) } });
  }));
  router.post('/materials/:id/merge', auth, wrap((req, res) => {
    res.json({ ok: true, data: mergeMaterial(req.user, Number(req.params.id), req.body || {}, ipOf(req)) });
  }));

  router.get('/calibers', auth, wrap((req, res) => res.json({ ok: true, data: listCalibers(req.user) })));
  router.post('/calibers', auth, wrap((req, res) => res.json({ ok: true, data: createCaliber(req.user, req.body || {}, ipOf(req)) })));
  router.post('/calibers/:id/versions', auth, wrap((req, res) => res.json({ ok: true, data: addCaliberVersion(req.user, Number(req.params.id), req.body || {}, ipOf(req)) })));
  router.post('/calibers/:id/retire', auth, wrap((req, res) => res.json({ ok: true, data: retireCaliber(req.user, Number(req.params.id), ipOf(req)) })));

  router.post('/qa/ask', auth, wrap(async (req, res) => {
    const history = [];
    if (req.body?.conversationId) {
      const conv = getConversation(req.user, Number(req.body.conversationId));
      history.push(...conv.messages.map((item) => ({ role: item.role, content: item.content })));
    }
    res.json({ ok: true, data: await answerQuestion({
      user: req.user,
      question: req.body?.question,
      businessDate: req.body?.businessDate,
      conversationId: req.body?.conversationId,
      history,
      ip: ipOf(req)
    }) });
  }));
  router.post('/qa/ask-stream', auth, async (req, res) => {
    const send = (event) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      const history = [];
      if (req.body?.conversationId) {
        const conv = getConversation(req.user, Number(req.body.conversationId));
        history.push(...conv.messages.map((item) => ({ role: item.role, content: item.content })));
      }
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      req.socket?.setNoDelay?.(true);
      const data = await answerQuestion({
        user: req.user,
        question: req.body?.question,
        businessDate: req.body?.businessDate,
        conversationId: req.body?.conversationId,
        history,
        ip: ipOf(req),
        onEvent: send
      });
      send({ type: 'done', data });
    } catch (error) {
      const status = error.status || 500;
      if (!res.headersSent) {
        res.status(status).json({ ok: false, error: error.message || '请求失败' });
        return;
      }
      send({ type: 'error', message: error.message || '请求失败' });
    }
    if (!res.writableEnded) res.end();
  });
  router.get('/conversations', auth, wrap((req, res) => res.json({ ok: true, data: listConversations(req.user) })));
  router.get('/conversations/:id', auth, wrap((req, res) => res.json({ ok: true, data: getConversation(req.user, Number(req.params.id)) })));

  router.get('/stats', auth, wrap((req, res) => res.json({ ok: true, data: collectStats(req.user, req.query) })));
  router.get('/stats/export', auth, wrap((req, res) => {
    const csv = statsCsv(collectStats(req.user, req.query));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ikqa-stats.csv"');
    res.send(csv);
  }));
  router.get('/stats/definitions', auth, wrap((_req, res) => res.json({ ok: true, data: listStatDefinitions() })));
  router.post('/stats/definitions', auth, wrap((req, res) => res.json({ ok: true, data: addStatDefinition(req.user, req.body || {}, ipOf(req)) })));

  router.post('/reports', auth, wrap((req, res) => res.json({ ok: true, data: generateReport(req.user, req.body || {}, ipOf(req)) })));
  router.get('/reports', auth, wrap((req, res) => res.json({ ok: true, data: listReports(req.user) })));
  router.post('/reports/:id/publish', auth, wrap((req, res) => res.json({ ok: true, data: publishConclusion(req.user, Number(req.params.id), ipOf(req)) })));
  router.get('/conclusions', auth, wrap((req, res) => res.json({ ok: true, data: listConclusions(req.user) })));

  router.get('/audit', auth, wrap((req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能查看审计');
    const action = req.query.action ? String(req.query.action) : '';
    const rows = action
      ? getDb().prepare('SELECT id, actor_name, action, target_type, target_id, detail, ip, created_at FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 200').all(action)
      : getDb().prepare('SELECT id, actor_name, action, target_type, target_id, detail, ip, created_at FROM audit_logs ORDER BY id DESC LIMIT 200').all();
    res.json({ ok: true, data: rows });
  }));
  router.get('/audit/verify', auth, wrap((req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能校验审计');
    res.json({ ok: true, data: { audit: verifyAudit(), qa: verifyQa() } });
  }));

  router.post('/eval/run', auth, wrap(async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能运行评测');
    const report = await runEval();
    const id = saveEvalRun(report);
    writeAudit({ actor: req.user, action: '运行评测', targetType: 'eval', targetId: id, detail: `通过 ${report.passed}/${report.total}，准确率 ${report.accuracy}`, ip: ipOf(req) });
    res.json({ ok: true, data: { id, ...report } });
  }));
  router.get('/eval/runs', auth, wrap((req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能查看评测');
    res.json({ ok: true, data: listEvalRuns() });
  }));

  router.get('/users', auth, wrap((req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以管理用户');
    const rows = getDb().prepare('SELECT id, username, display_name, role, department, status, created_at FROM users ORDER BY id').all();
    res.json({ ok: true, data: rows.map(publicUser) });
  }));
  router.post('/users', auth, wrap((req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以管理用户');
    const { username, password, displayName, role, department } = req.body || {};
    if (!/^[a-zA-Z][a-zA-Z0-9_]{2,20}$/.test(username || '')) throw httpError(400, '用户名需为 3 到 21 位字母或数字');
    if (!password || String(password).length < 8) throw httpError(400, '口令至少 8 位');
    if (!ROLES.includes(role)) throw httpError(400, '角色不正确');
    if (!displayName) throw httpError(400, '请填写姓名');
    try {
      const result = getDb().prepare(`
        INSERT INTO users (username, password_hash, display_name, role, department, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'active', ?)
      `).run(username, hashPassword(password), displayName.trim(), role, department || '', nowStamp());
      writeAudit({ actor: req.user, action: '新增用户', targetType: 'user', targetId: Number(result.lastInsertRowid), detail: `新增 ${username}，角色 ${role}`, ip: ipOf(req) });
      res.json({ ok: true, data: { id: Number(result.lastInsertRowid) } });
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) throw httpError(400, '用户名已存在');
      throw error;
    }
  }));
  router.post('/users/:id/status', auth, wrap((req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以管理用户');
    if (Number(req.params.id) === req.user.id) throw httpError(400, '不能停用自己');
    if (!['active', 'disabled'].includes(req.body?.status)) throw httpError(400, '状态不正确');
    const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!row) throw httpError(404, '用户不存在');
    getDb().prepare('UPDATE users SET status = ? WHERE id = ?').run(req.body.status, row.id);
    writeAudit({ actor: req.user, action: '用户状态变更', targetType: 'user', targetId: row.id, detail: `${row.username} -> ${req.body.status}`, ip: ipOf(req) });
    res.json({ ok: true, data: { id: row.id, status: req.body.status } });
  }));

  router.get('/ai/status', auth, wrap((_req, res) => res.json({ ok: true, data: publicAiStatus() })));
  router.post('/ai/settings', auth, wrap((req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以配置模型');
    const saved = saveAiConfig({
      baseUrl: req.body?.baseUrl,
      model: req.body?.model,
      apiKey: req.body?.apiKey,
      enabled: Boolean(req.body?.enabled),
      keepKey: !req.body?.apiKey
    });
    writeAudit({ actor: req.user, action: '模型配置', targetType: 'ai', targetId: saved.model, detail: `${saved.enabled ? '启用' : '停用'} ${saved.baseUrl} / ${saved.model}`, ip: ipOf(req) });
    res.json({ ok: true, data: saved });
  }));
  router.post('/ai/test', auth, wrap(async (req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以测试模型');
    res.json({ ok: true, data: await testAi() });
  }));
  router.post('/ai/distill', auth, wrap(async (req, res) => {
    if (req.user.role !== 'admin' && req.user.role !== 'knowledge_admin') throw httpError(403, '当前角色不能蒸馏材料');
    res.json({ ok: true, data: await distillAllCurrent(req.user) });
  }));

  router.post('/system/backup', auth, wrap((req, res) => res.json({ ok: true, data: createBackup(req.user, ipOf(req)) })));
  router.get('/system/backups', auth, wrap((req, res) => {
    if (req.user.role !== 'admin') throw httpError(403, '仅系统管理员可以查看备份');
    res.json({ ok: true, data: listBackups() });
  }));
  router.post('/system/restore', auth, wrap((req, res) => res.json({ ok: true, data: restoreBackup(req.user, req.body?.name, ipOf(req)) })));

  router.use('/open/v1', openRouter());
  return router;
}

function openRouter() {
  const router = Router();
  router.use((req, _res, next) => {
    const row = getDb().prepare('SELECT * FROM api_clients WHERE key_hash = ?').get(hashKey(req.headers['x-api-key'] || ''));
    if (!row) return next(httpError(401, '开放接口密钥不正确'));
    req.apiClient = row;
    next();
  });
  router.get('/health', (req, res) => res.json({ ok: true, data: { client: req.apiClient.name, time: nowStamp() } }));
  router.post('/notifications', wrap((req, res) => {
    const { channel, title, body, to } = req.body || {};
    if (!['mail', 'im', 'oa'].includes(channel)) throw httpError(400, '渠道仅支持 mail、im、oa');
    if (!title || !body) throw httpError(400, '请填写标题和内容');
    const result = getDb().prepare(`
      INSERT INTO notifications (channel, title, body, target, status, created_at) VALUES (?, ?, ?, ?, 'simulated', ?)
    `).run(channel, String(title).slice(0, 80), String(body).slice(0, 500), String(to || ''), nowStamp());
    writeAudit({ actor: { id: 0, display_name: req.apiClient.name }, action: '外部通知', targetType: 'notification', targetId: Number(result.lastInsertRowid), detail: `${channel} 模拟发送《${String(title).slice(0, 40)}》，演示环境不连接真实邮箱或办公系统`, ip: 'open-api' });
    res.json({ ok: true, data: { id: Number(result.lastInsertRowid), status: 'simulated' } });
  }));
  router.post('/materials', wrap(async (req, res) => {
    const actor = { id: 0, role: 'knowledge_admin', display_name: req.apiClient.name, displayName: req.apiClient.name };
    const result = await finishIngest(actor, createMaterial(actor, {
      title: req.body?.title,
      category: req.body?.category,
      level: req.body?.level || 'internal',
      content: req.body?.content,
      changeNote: req.body?.changeNote || '开放接口入库',
      sourceType: 'batch',
      force: Boolean(req.body?.force)
    }, 'open-api'));
    res.json({ ok: true, data: result });
  }));
  return router;
}

function meta(user) {
  return {
    categories: CATEGORIES,
    levels: LEVELS,
    roles: ROLES,
    user: publicUser(user),
    demoApiKey: user.role === 'admin' ? DEMO_API_KEY : undefined,
    interfaces: [
      { method: 'GET', path: '/api/open/v1/health', auth: 'X-Api-Key', note: '探活。演示密钥只在管理员的系统页展示。' },
      { method: 'POST', path: '/api/open/v1/notifications', auth: 'X-Api-Key', note: '内部消息、邮件、办公待办的统一投递口。演示环境只落库并标记 simulated，不连接真实通道。' },
      { method: 'POST', path: '/api/open/v1/materials', auth: 'X-Api-Key', note: '批量或外部系统入库。正文先脱敏再保存，相似材料返回确认信息。' }
    ],
    decisions: [
      '模型只接收已脱敏的段落和蒸馏要点。回答里的数字和代号必须能在依据中找到，否则退回原文摘录。',
      '用户侧对“没有材料”和“超出授权”使用同一句答复，真实原因只进审计，避免用措辞证明受限材料存在。',
      '上传文件只在内存中解析，入库文本是脱敏后的正文，不保留原始文件。',
      '已发布结论和审计、问答流水禁止更新和删除；新口径只影响之后的提问。'
    ]
  };
}

export function notFound(req, res) {
  res.status(404).json({ ok: false, error: `没有 ${req.method} ${req.path}` });
}
