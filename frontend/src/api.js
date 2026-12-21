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
