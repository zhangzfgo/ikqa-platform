import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { test } from 'node:test';
import { fetchWebpage } from '../src/parse.js';

const url = 'https://example.com/material';
const publicAddress = [{ address: '93.184.216.34', family: 4 }];

function mockNetwork(t) {
  const lookup = t.mock.method(dns, 'lookup', async () => publicAddress);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('<p>入库正文</p>'));
  return { lookup, fetch };
}

test('公网网页正常提取正文，并保持超时和禁止跳转设置', async (t) => {
  const { lookup, fetch } = mockNetwork(t);
  fetch.mock.mockImplementation(async () => new Response('<style>隐藏样式</style><script>隐藏脚本</script><h1>办事指南</h1><p>三个工作日</p>'));
  const text = await fetchWebpage(url);
  assert.match(text, /办事指南/);
  assert.match(text, /三个工作日/);
  assert.doesNotMatch(text, /隐藏/);
  assert.deepEqual(lookup.mock.calls[0].arguments, ['example.com', { all: true }]);
  assert.equal(fetch.mock.calls[0].arguments[1].redirect, 'manual');
  assert.ok(fetch.mock.calls[0].arguments[1].signal instanceof AbortSignal);
});

for (const code of ['ENOTFOUND', 'EAI_AGAIN']) {
  test(`域名解析 ${code} 返回明确的客户端错误`, async (t) => {
    const { lookup, fetch } = mockNetwork(t);
    lookup.mock.mockImplementation(async () => { throw Object.assign(new Error('DNS failure'), { code }); });
    await assert.rejects(fetchWebpage(url), { status: 400, message: /无法解析网页域名/ });
    assert.equal(fetch.mock.callCount(), 0);
  });
}

test('域名无地址时不会发起抓取', async (t) => {
  const { lookup, fetch } = mockNetwork(t);
  lookup.mock.mockImplementation(async () => []);
  await assert.rejects(fetchWebpage(url), { status: 400, message: /没有可用地址/ });
  assert.equal(fetch.mock.callCount(), 0);
});

const networkFailures = [
  ['请求超时', new DOMException('timeout', 'TimeoutError'), /抓取超时/],
  ['连接超时', new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), /抓取超时/],
  ['多地址连接超时', new TypeError('fetch failed', { cause: new AggregateError([{ code: 'ETIMEDOUT' }]) }), /抓取超时/],
  ['证书过期', new TypeError('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } }), /HTTPS 证书/],
  ['自签名证书', new TypeError('fetch failed', { cause: { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' } }), /HTTPS 证书/],
  ['连接拒绝', new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }), /无法连接目标网站/],
  ['未知网络故障', new TypeError('fetch failed'), /无法连接目标网站/]
];
for (const [name, error, message] of networkFailures) {
  test(`${name}不再返回服务内部错误`, async (t) => {
    const { fetch } = mockNetwork(t);
    fetch.mock.mockImplementation(async () => { throw error; });
    await assert.rejects(fetchWebpage(url), { status: 400, message });
  });
}

test('读取正文时断线也返回明确错误', async (t) => {
  const { fetch } = mockNetwork(t);
  fetch.mock.mockImplementation(async () => ({
    ok: true, status: 200,
    text: async () => { throw new TypeError('terminated'); }
  }));
  await assert.rejects(fetchWebpage(url), { status: 400, message: /无法连接目标网站或读取网页/ });
});

test('读取正文超时也返回超时提示', async (t) => {
  const { fetch } = mockNetwork(t);
  fetch.mock.mockImplementation(async () => ({
    ok: true, status: 200,
    text: async () => { throw new DOMException('timeout', 'TimeoutError'); }
  }));
  await assert.rejects(fetchWebpage(url), { status: 400, message: /抓取超时/ });
});

for (const [status, message] of [[302, /复制最终地址/], [403, /状态 403/], [404, /状态 404/], [500, /状态 500/]]) {
  test(`目标站点状态 ${status} 保留可操作提示`, async (t) => {
    const { fetch } = mockNetwork(t);
    fetch.mock.mockImplementation(async () => new Response('', { status }));
    await assert.rejects(fetchWebpage(url), { status: 400, message });
  });
}

test('没有正文的网页不入库', async (t) => {
  const { fetch } = mockNetwork(t);
  fetch.mock.mockImplementation(async () => new Response('<script>renderApp()</script>'));
  await assert.rejects(fetchWebpage(url), { status: 400, message: /未返回可入库的正文/ });
});

test('域名含内网地址仍然禁止抓取', async (t) => {
  const { lookup, fetch } = mockNetwork(t);
  lookup.mock.mockImplementation(async () => [...publicAddress, { address: '192.168.1.1', family: 4 }]);
  await assert.rejects(fetchWebpage(url), { status: 400, message: /不允许抓取内网/ });
  assert.equal(fetch.mock.callCount(), 0);
});

for (const input of ['不是网址', 'file:///test', 'http://localhost', 'http://127.0.0.1', 'http://192.168.1.1']) {
  test(`拒绝无效或非公网地址：${input}`, async (t) => {
    const { fetch } = mockNetwork(t);
    await assert.rejects(fetchWebpage(input), { status: 400 });
    assert.equal(fetch.mock.callCount(), 0);
  });
}
