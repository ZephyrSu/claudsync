import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { getDataDir } from '../utils/platform';

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;

  const dataDir = getDataDir();
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, 'claudsync.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  return db;
}

function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      project_alias TEXT,
      project_folder TEXT NOT NULL,
      local_path TEXT,
      first_message_at TEXT,
      last_message_at TEXT,
      message_count INTEGER DEFAULT 0,
      model TEXT,
      entrypoint TEXT,
      git_branch TEXT,
      cwd TEXT,
      source_device TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      file_mtime INTEGER,
      indexed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      uuid TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      parent_uuid TEXT,
      type TEXT NOT NULL,
      role TEXT,
      content TEXT,
      raw_json TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      uuid UNINDEXED,
      conversation_id UNINDEXED,
      role,
      content,
      timestamp UNINDEXED,
      content='messages',
      content_rowid='rowid'
    );

    CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, uuid, conversation_id, role, content, timestamp)
      VALUES (new.rowid, new.uuid, new.conversation_id, new.role, new.content, new.timestamp);
    END;

    CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, uuid, conversation_id, role, content, timestamp)
      VALUES ('delete', old.rowid, old.uuid, old.conversation_id, old.role, old.content, old.timestamp);
    END;

    CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, uuid, conversation_id, role, content, timestamp)
      VALUES ('delete', old.rowid, old.uuid, old.conversation_id, old.role, old.content, old.timestamp);
      INSERT INTO messages_fts(rowid, uuid, conversation_id, role, content, timestamp)
      VALUES (new.rowid, new.uuid, new.conversation_id, new.role, new.content, new.timestamp);
    END;

    CREATE INDEX IF NOT EXISTS idx_conv_project ON conversations(project_alias);
    CREATE INDEX IF NOT EXISTS idx_conv_last_at ON conversations(last_message_at DESC);
    CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_msg_ts ON messages(timestamp);
  `);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
