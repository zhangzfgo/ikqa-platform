import { createRequire } from 'node:module';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { httpError, splitParas } from './util.js';

const require = createRequire(import.meta.url);

export async function parseUpload(filename, buffer) {
  const ext = String(filename || '').toLowerCase().match(/\.[a-z0-9]+$/)?.[0] || '';
  if (['.txt', '.md', '.csv', '.log'].includes(ext)) {
    return unitsFromText(buffer.toString('utf8').replace(/^\uFEFF/, ''), ext === '.csv');
  }
  if (ext === '.html' || ext === '.htm') return unitsFromText(htmlToText(buffer.toString('utf8')), false);
  if (ext === '.docx') {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer });
    return unitsFromText(result.value || '', false);
  }
  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer, { pagerender: renderPdfPage, max: 0 });
    const units = unitsFromPdf(data.text || '', data.numpages || 0);
    const readable = units
      .filter((unit) => !unit.content.includes('没有抽出可复制文字'))
      .reduce((sum, unit) => sum + unit.content.replace(/\s/g, '').length, 0);
    if ((data.numpages || 0) > 0 && readable < Math.min(40, (data.numpages || 1) * 8)) {
      throw httpError(400, `这份 PDF 共 ${data.numpages} 页，几乎没有可复制文字。扫描件需要先做文字识别后再上传。`);
    }
    return units;
  }
  if (ext === '.xlsx' || ext === '.xls') {
    const XLSX = require('xlsx');
    return unitsFromWorkbook(XLSX, buffer);
  }
  if (ext === '.doc') throw httpError(400, '暂不支持旧版 .doc，请另存为 .docx 后再入库');
  throw httpError(400, '仅支持 Word（.docx）、PDF、Excel、TXT/CSV、HTML');
}

function unitsFromText(text, tabular) {
  if (!tabular) {
    return splitParas(text).map((content, index) => ({ location: `第${index + 1}段`, content }));
  }
  return text.replace(/\r/g, '').split('\n').map((line) => line.trim()).filter(Boolean)
    .map((content, index) => ({ location: `第${index + 1}行`, content: content.replace(/,/g, ' | ') }));
}

function estimateWidth(str, height) {
  let width = 0;
  for (const char of str) width += char.charCodeAt(0) > 255 ? height : height * 0.5;
  return width || height;
}

export function rebuildPdfPage(items) {
  const rows = [];
  for (const item of items || []) {
    const str = String(item.str || '');
    if (!str) continue;
    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;
    const height = item.height || Math.abs(item.transform?.[3] || 12) || 12;
    const width = item.width > 0 ? item.width : estimateWidth(str, height);
    let row = rows.find((candidate) => Math.abs(candidate.y - y) <= Math.max(height, candidate.height) * 0.45);
    if (!row) {
      row = { y, height, cells: [] };
      rows.push(row);
    }
    row.cells.push({ x, str, width, height });
    row.height = Math.max(row.height, height);
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((row) => {
    const cells = row.cells.sort((a, b) => a.x - b.x);
    let line = '';
    let lastEnd = null;
    for (const cell of cells) {
      if (lastEnd != null) {
        const gap = cell.x - lastEnd;
        if (gap > row.height * 1.4) line += ' | ';
        else if (gap > row.height * 0.18 && /[A-Za-z0-9]$/.test(line) && /^[A-Za-z0-9(（]/.test(cell.str)) line += ' ';
      }
      line += cell.str;
      lastEnd = cell.x + (cell.width || estimateWidth(cell.str, row.height));
    }
    return line.replace(/[ \t]+\|/g, ' |').replace(/\|[ \t]+/g, '| ').replace(/[ \t]{2,}/g, ' ').trim();
  }).filter(Boolean).join('\n');
}

async function renderPdfPage(pageData) {
  const textContent = await pageData.getTextContent({
    normalizeWhitespace: false,
    disableCombineTextItems: true
  });
  return `${rebuildPdfPage(textContent.items)}\f`;
}

function unitsFromPdf(text, pageCount) {
  const pages = String(text || '').split('\f').map((page) => page.trim()).filter((page, index, all) => page || index < all.length - 1);
  const repeated = repeatedLines(pages);
  const keptHeader = new Set();
  const units = [];
  pages.forEach((page, pageIndex) => {
    const lines = page.split(/\n+/).map((line) => line.trim()).filter((line) => {
      if (!line || isPageFurniture(line)) return false;
      if (!repeated.has(line)) return true;
      if (keptHeader.has(line)) return false;
      keptHeader.add(line);
      return true;
    });
    if (!lines.length) {
      if (pageCount) units.push({ location: `第${pageIndex + 1}页`, content: `第${pageIndex + 1}页没有抽出可复制文字，可能是图片或扫描区域。` });
      return;
    }
    const blocks = packPdfLines(lines);
    blocks.forEach((content, index) => {
      units.push({ location: `第${pageIndex + 1}页第${index + 1}段`, content });
    });
  });
  return units;
}

function packPdfLines(lines) {
  const blocks = [];
  let buf = '';
  const flush = () => {
    if (buf.trim()) blocks.push(buf.trim());
    buf = '';
  };
  for (const line of lines) {
    const tabular = line.includes('|');
    if (tabular || (buf && (buf.includes('|') || buf.length + line.length > 320))) flush();
    buf = buf ? `${buf}\n${line}` : line;
    if (tabular) flush();
  }
  flush();
  return blocks.length ? blocks : lines;
}

function isPageFurniture(line) {
  return /^第?\s*\d+\s*页(\s*[/／共]\s*\d+\s*页)?$/.test(line) || /^[-—–]?\s*\d+\s*[-—–]?$/.test(line);
}

function repeatedLines(pages) {
  const counts = new Map();
  for (const page of pages) {
    const seen = new Set(page.split(/\n+/).map((line) => line.trim()).filter((line) => line && line.length <= 24));
    for (const line of seen) counts.set(line, (counts.get(line) || 0) + 1);
  }
  const repeated = new Set();
  const threshold = Math.max(3, Math.ceil(pages.length * 0.6));
  for (const [line, count] of counts) if (count >= threshold) repeated.add(line);
  return repeated;
}

function unitsFromWorkbook(XLSX, buffer) {
  const book = XLSX.read(buffer, { type: 'buffer' });
  const units = [];
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '' });
    rows.forEach((row, index) => {
      const content = row.map((cell) => String(cell).trim()).filter(Boolean).join(' | ');
      if (content) units.push({ location: `${name} 第${index + 1}行`, content });
    });
  }
  return units;
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'");
}

function isPrivate(ip) {
  const value = ip.toLowerCase().replace(/^::ffff:/, '');
  if (value === '::1' || value === '127.0.0.1' || value === '0.0.0.0') return true;
  if (value.startsWith('10.') || value.startsWith('192.168.') || value.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(value)) return true;
  if (value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80')) return true;
  return false;
}

export async function fetchWebpage(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw httpError(400, '网页地址不正确');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw httpError(400, '仅支持 http 或 https');
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) throw httpError(400, '不允许抓取本机地址');
  let addresses;
  try {
    addresses = isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((item) => item.address);
  } catch {
    throw httpError(400, '无法解析网页域名，请检查地址是否正确，以及服务器的 DNS 和网络连接');
  }
  if (!addresses.length) throw httpError(400, '网页域名没有可用地址，请检查地址或稍后重试');
  if (addresses.some(isPrivate)) throw httpError(400, '不允许抓取内网或本机地址');
  let html;
  try {
    const response = await fetch(parsed, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (response.status >= 300 && response.status < 400) throw httpError(400, '网页发生跳转，请在浏览器打开后，复制最终地址重新入库');
    if (!response.ok) throw httpError(400, `抓取失败，目标网站返回状态 ${response.status}`);
    html = await response.text();
  } catch (error) {
    if (error.status) throw error;
    const cause = error.cause || error;
    const codes = [cause.code, ...(cause.errors || []).map((item) => item.code)].filter(Boolean);
    if (error.name === 'TimeoutError' || codes.some((code) => /TIMEOUT|TIMEDOUT/.test(code))) {
      throw httpError(400, '网页抓取超时（8 秒），请稍后重试或改用文件上传、在线录入');
    }
    if (codes.some((code) => /CERT|TLS|SSL|SELF_SIGNED/.test(code))) {
      throw httpError(400, '无法验证目标网站的 HTTPS 证书，请检查网站证书或改用文件上传、在线录入');
    }
    throw httpError(400, '无法连接目标网站或读取网页，请检查地址及服务器网络，或改用文件上传、在线录入');
  }
  const text = htmlToText(html).slice(0, 200000);
  if (!text.trim()) throw httpError(400, '网页未返回可入库的正文，请改用文件上传或在线录入');
  return text;
}
