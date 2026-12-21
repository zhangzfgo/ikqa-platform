import fs from 'node:fs';
import path from 'node:path';
import { writeAudit } from './audit.js';
import { backupDir, closeDb, dbPath, getDb } from './db.js';
import { httpError } from './util.js';

function assertAdmin(user) {
  if (user.role !== 'admin') throw httpError(403, '仅系统管理员可以备份或恢复');
}

export function createBackup(user, ip) {
  assertAdmin(user);
  fs.mkdirSync(backupDir, { recursive: true });
  const name = `ikqa-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.db`;
  const dest = path.join(backupDir, name);
  const sqlPath = dest.replaceAll('\\', '/').replaceAll("'", "''");
  try {
    getDb().exec(`VACUUM INTO '${sqlPath}'`);
  } catch {
    getDb().exec('PRAGMA wal_checkpoint(FULL)');
    fs.copyFileSync(dbPath, dest);
  }
  writeAudit({ actor: user, action: '数据备份', targetType: 'backup', targetId: name, detail: `生成备份 ${name}`, ip });
  return { name };
}

export function listBackups() {
  if (!fs.existsSync(backupDir)) return [];
  return fs.readdirSync(backupDir).filter((name) => name.endsWith('.db')).sort().reverse();
}

export function restoreBackup(user, name, ip) {
  assertAdmin(user);
  if (!/^ikqa-[0-9T]+\.db$/.test(name || '')) throw httpError(400, '备份名称不正确');
  const src = path.join(backupDir, name);
  if (!fs.existsSync(src)) throw httpError(404, '备份不存在');
  closeDb();
  fs.copyFileSync(src, dbPath);
  fs.rmSync(`${dbPath}-wal`, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  getDb();
  writeAudit({ actor: user, action: '数据恢复', targetType: 'backup', targetId: name, detail: `自备份 ${name} 恢复。恢复前的库文件已被该备份替换`, ip });
  return { name };
}
