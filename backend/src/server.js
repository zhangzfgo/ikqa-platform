import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRouter, notFound } from './routes.js';
import { backfillRuleDistill } from './distill.js';
import { seedIfEmpty } from './seed.js';

const app = express();
const frontendDir = fileURLToPath(new URL('../../frontend/dist/', import.meta.url));
const frontendIndex = path.join(frontendDir, 'index.html');
if (!existsSync(frontendIndex)) {
  throw new Error('前端尚未构建，请在项目根目录运行 npm run build 后再启动。');
}
app.disable('x-powered-by');
app.use(express.json({ limit: '4mb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

seedIfEmpty();
backfillRuleDistill();
app.use('/api', apiRouter());
app.use('/api', notFound);
app.use(express.static(frontendDir));
app.get('*', (req, res, next) => {
  if (path.extname(req.path) || !req.accepts('html')) return next();
  res.sendFile(frontendIndex);
});
app.use(notFound);
app.use((error, _req, res, _next) => {
  const status = error.status || (error.code === 'LIMIT_FILE_SIZE' ? 400 : 500);
  if (status >= 500) console.error(error);
  const message = error.code === 'LIMIT_FILE_SIZE' ? '文件超过 20MB' : (status >= 500 && !error.status ? '服务内部错误' : error.message);
  res.status(status).json({ ok: false, error: message });
});

const port = Number(process.env.PORT || 3780);
app.listen(port, '127.0.0.1', () => {
  console.log(`知识问答平台已启动（页面与接口共用端口） http://127.0.0.1:${port}`);
});
