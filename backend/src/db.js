import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const dataDir = path.resolve(__dirname, '../data');
export const backupDir = path.join(dataDir, 'backups');
export const dbPath = process.env.IKQA_DB || path.join(dataDir, 'ikqa.db');

let database;

export function getDb() {
  if (!database) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(backupDir, { recursive: true });
    database = new DatabaseSync(dbPath);
    database.exec('PRAGMA foreign_keys = ON');
    database.exec('PRAGMA journal_mode = WAL');
    migrate(database);
  }
  return database;
}

export function closeDb() {
  if (database) {
    database.close();
    database = null;
  }
}

export function reopenDb() {
  closeDb();
  return getDb();
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      level TEXT NOT NULL,
      source_type TEXT NOT NULL,
      status TEXT NOT NULL,
      current_version_id INTEGER,
      merged_into_id INTEGER,
      file_name TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS material_versions (
      id INTEGER PRIMARY KEY,
      material_id INTEGER NOT NULL,
      version_no INTEGER NOT NULL,
      content TEXT NOT NULL,
      change_note TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 0,
      desense_count INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (material_id) REFERENCES materials(id)
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      material_id INTEGER NOT NULL,
      version_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      location TEXT NOT NULL,
      content TEXT NOT NULL,
      FOREIGN KEY (version_id) REFERENCES material_versions(id)
    );

    CREATE TABLE IF NOT EXISTS calibers (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_by INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS caliber_versions (
      id INTEGER PRIMARY KEY,
      caliber_id INTEGER NOT NULL,
      version_no INTEGER NOT NULL,
      definition TEXT NOT NULL,
      scope TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      change_note TEXT NOT NULL,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (caliber_id) REFERENCES calibers(id)
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      conversation_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      meta TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS qa_records (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      conversation_id INTEGER,
      question TEXT NOT NULL,
      question_norm TEXT NOT NULL,
      answer TEXT NOT NULL,
      outcome TEXT NOT NULL,
      public_outcome TEXT NOT NULL,
      business_date TEXT NOT NULL,
      citations TEXT NOT NULL,
      risks TEXT NOT NULL,
      version_note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      row_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY,
      actor_id INTEGER,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      detail TEXT NOT NULL,
      ip TEXT NOT NULL,
      created_at TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      row_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stat_definitions (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL,
      version_no INTEGER NOT NULL,
      name TEXT NOT NULL,
      definition TEXT NOT NULL,
      params TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      change_note TEXT NOT NULL,
      created_by INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      topic TEXT NOT NULL,
      business_date TEXT NOT NULL,
      body TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      citation_versions TEXT NOT NULL,
      risks TEXT NOT NULL,
      created_by INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conclusions (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      business_date TEXT NOT NULL,
      body TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      source_report_id INTEGER,
      audience TEXT NOT NULL DEFAULT 'public',
      created_by INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      target TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_clients (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS distilled_points (
      id INTEGER PRIMARY KEY,
      material_id INTEGER NOT NULL,
      version_id INTEGER NOT NULL,
      chunk_id INTEGER,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      subject TEXT NOT NULL,
      statement TEXT NOT NULL,
      source_location TEXT NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      base_url TEXT NOT NULL,
      model TEXT NOT NULL,
      api_key TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS eval_runs (
      id INTEGER PRIMARY KEY,
      total INTEGER NOT NULL,
      passed INTEGER NOT NULL,
      accuracy REAL NOT NULL,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_version ON chunks(version_id);
    CREATE INDEX IF NOT EXISTS idx_materials_status ON materials(status, level);
    CREATE INDEX IF NOT EXISTS idx_qa_created ON qa_records(created_at);
    CREATE INDEX IF NOT EXISTS idx_points_version ON distilled_points(version_id);
  `);

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS audit_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'audit_logs immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS qa_no_update
    BEFORE UPDATE ON qa_records
    BEGIN
      SELECT RAISE(ABORT, 'qa_records immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS qa_no_delete
    BEFORE DELETE ON qa_records
    BEGIN
      SELECT RAISE(ABORT, 'qa_records immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS conclusion_no_update
    BEFORE UPDATE ON conclusions
    BEGIN
      SELECT RAISE(ABORT, 'conclusions immutable');
    END;
    CREATE TRIGGER IF NOT EXISTS conclusion_no_delete
    BEFORE DELETE ON conclusions
    BEGIN
      SELECT RAISE(ABORT, 'conclusions immutable');
    END;
  `);
}

export function transaction(fn) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already closed */ }
    throw error;
  }
}
