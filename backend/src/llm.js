import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './db.js';
import { httpError, nowStamp } from './util.js';

const envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env');

function readEnvFile() {
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx < 1) continue;
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

export function resolveConfig() {
  const row = getDb().prepare('SELECT * FROM ai_settings WHERE id = 1').get();
  if (row) {
    return {
      enabled: Boolean(row.enabled),
      baseUrl: row.base_url,
      model: row.model,
      apiKey: row.api_key || '',
      source: 'database'
    };
  }
  const file = readEnvFile();
  const pick = (name, fallback = '') => process.env[name] || file[name] || fallback;
  return {
    enabled: pick('IKQA_AI_ENABLED') === '1',
    baseUrl: pick('IKQA_AI_BASE_URL', 'http://127.0.0.1:11434/v1'),
    model: pick('IKQA_AI_MODEL', 'qwen2.5:7b'),
    apiKey: pick('IKQA_AI_API_KEY'),
    source: 'env'
  };
}

export function publicAiStatus() {
  const config = resolveConfig();
  const key = config.apiKey || '';
  return {
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    model: config.model,
    source: config.source,
    keyHint: key ? `${key.slice(0, 3)}****${key.slice(-2)}` : ''
  };
}

export function saveAiConfig({ baseUrl, model, apiKey, enabled, keepKey }) {
  if (!baseUrl || !model) throw httpError(400, '请填写模型地址和模型名');
  const current = getDb().prepare('SELECT api_key FROM ai_settings WHERE id = 1').get();
  const nextKey = keepKey ? (current?.api_key || '') : String(apiKey || '');
  getDb().prepare(`
    INSERT INTO ai_settings (id, base_url, model, api_key, enabled, updated_at)
    VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      base_url = excluded.base_url,
      model = excluded.model,
      api_key = excluded.api_key,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `).run(String(baseUrl).replace(/\/$/, ''), String(model).trim(), nextKey, enabled ? 1 : 0, nowStamp());
  return publicAiStatus();
}

function postHttps(url, headers, payload, timeout) {
  const target = new URL(url);
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: target.hostname,
      family: 4,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        clearTimeout(timer);
        resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') });
      });
    });
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('模型连接超时'));
    }, timeout);
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    req.write(body);
    req.end();
  });
}

async function postChat(config, payload, timeout) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const url = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (url.startsWith('https://')) return await postHttps(url, headers, payload, timeout);
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout)
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      lastError = error;
      const reason = `${error?.message || ''} ${error?.cause?.code || ''}`;
      if (!/fetch failed|UND_ERR|ECONN|ETIMEDOUT|Timeout|连接超时|hang up|EPIPE|socket/i.test(reason) || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

export async function complete(messages, { timeout = 25000, temperature = 0.1, maxTokens } = {}) {
  const config = resolveConfig();
  if (!config.enabled) return null;
  if (!config.baseUrl) throw httpError(400, '未配置模型地址');
  const body = { model: config.model, temperature, messages };
  if (maxTokens) body.max_tokens = maxTokens;
  const response = await postChat(config, body, timeout);
  if (response.status < 200 || response.status >= 300) throw httpError(502, `模型接口返回 ${response.status}`);
  const data = JSON.parse(response.text);
  return String(data.choices?.[0]?.message?.content || '').trim();
}

function readChatStream(onPiece) {
  let buffer = '';
  let full = '';
  const take = (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let json;
    try { json = JSON.parse(data); } catch { return; }
    const piece = json.choices?.[0]?.delta?.content || '';
    if (!piece) return;
    full += piece;
    onPiece?.(piece);
  };
  return {
    push(chunk) {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) take(line);
    },
    end() {
      if (buffer.trim()) take(buffer);
      buffer = '';
      return full;
    }
  };
}

function streamHttps(url, headers, payload, timeout, onChunk) {
  const target = new URL(url);
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const req = https.request({
      hostname: target.hostname,
      family: 4,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      const chunks = [];
      const type = String(res.headers['content-type'] || '');
      const streaming = res.statusCode >= 200 && res.statusCode < 300 && !type.includes('application/json');
      res.on('data', (chunk) => {
        arm();
        if (streaming) onChunk(chunk.toString('utf8'));
        else chunks.push(chunk);
      });
      res.on('end', () => finish(resolve, { status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8'), streamed: streaming }));
    });
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        req.destroy();
        finish(reject, new Error('模型连接超时'));
      }, timeout);
    };
    arm();
    req.on('error', (error) => finish(reject, error));
    req.write(body);
    req.end();
  });
}

async function openChatStream(config, payload, timeout, onChunk) {
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  const url = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  if (url.startsWith('https://')) return streamHttps(url, headers, payload, timeout, onChunk);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeout)
  });
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !response.body || type.includes('application/json')) return { status: response.status, text: await response.text(), streamed: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    onChunk(decoder.decode(value, { stream: true }));
  }
  return { status: response.status, text: '', streamed: true };
}

export async function completeStream(messages, { timeout = 60000, temperature = 0.1, maxTokens, onDelta } = {}) {
  const config = resolveConfig();
  if (!config.enabled) return null;
  if (!config.baseUrl) throw httpError(400, '未配置模型地址');
  const body = { model: config.model, temperature, messages, stream: true };
  if (maxTokens) body.max_tokens = maxTokens;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let emitted = false;
    const parser = readChatStream((piece) => {
      emitted = true;
      onDelta?.(piece);
    });
    try {
      const response = await openChatStream(config, body, timeout, (chunk) => parser.push(chunk));
      if (response.status < 200 || response.status >= 300) throw httpError(502, `模型接口返回 ${response.status}`);
      if (!response.streamed) {
        const data = JSON.parse(response.text);
        const text = String(data.choices?.[0]?.message?.content || '');
        if (text) onDelta?.(text);
        return text.trim();
      }
      return parser.end().trim();
    } catch (error) {
      lastError = error;
      const reason = `${error?.message || ''} ${error?.cause?.code || ''}`;
      if (emitted || error.status || !/fetch failed|UND_ERR|ECONN|ETIMEDOUT|Timeout|连接超时|hang up|EPIPE|socket/i.test(reason) || attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw lastError;
}

export async function testAi() {
  const text = await complete([{ role: 'user', content: '只回复 OK' }], { timeout: 15000, temperature: 0 });
  if (!text) throw httpError(400, '模型未启用');
  return { reply: text.slice(0, 40) };
}
