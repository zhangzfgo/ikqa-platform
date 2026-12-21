import { reactive } from 'vue';

const TOKEN = 'ikqa_token';
export const ui = reactive({ error: '' });

export function getToken() {
  return localStorage.getItem(TOKEN);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN, token);
  else localStorage.removeItem(TOKEN);
}

export function flash(error) {
  ui.error = error || '';
  if (!error) return;
  setTimeout(() => {
    if (ui.error === error) ui.error = '';
  }, 6000);
}

export async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body = options.body;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(path, { ...options, headers, body });
  if (response.status === 204) return null;
  const isJson = (response.headers.get('content-type') || '').includes('json');
  const data = isJson ? await response.json() : await response.text();
  if (response.status === 401 && !path.includes('/auth/login')) {
    setToken('');
    if (!location.pathname.startsWith('/login')) location.href = '/login';
  }
  if (!response.ok || data?.ok === false) {
    const message = data?.error || '请求失败';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data.data;
}

export async function apiStream(path, body, onEvent) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const type = response.headers.get('content-type') || '';
  if (!type.includes('text/event-stream')) {
    const data = type.includes('json') ? await response.json() : { error: await response.text() };
    if (response.status === 401) {
      setToken('');
      if (!location.pathname.startsWith('/login')) location.href = '/login';
    }
    const error = new Error(data?.error || '请求失败');
    error.status = response.status;
    throw error;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = null;
  const consume = (block) => {
    const line = block.split('\n').find((item) => item.startsWith('data:'));
    if (!line) return;
    const event = JSON.parse(line.slice(5).trim());
    if (event.type === 'error') throw new Error(event.message || '请求失败');
    if (event.type === 'done') finished = event.data;
    else onEvent(event);
  };
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) consume(part);
    if (done) break;
  }
  if (buffer.trim()) consume(buffer);
  if (!finished) throw new Error('回答中断，请重试');
  return finished;
}
