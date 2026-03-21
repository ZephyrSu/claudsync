import { getDb } from './database';
import {
  ConversationFile,
  readJsonlFile,
  summarizeMessages,
  extractTextContent,
  RawMessage,
} from './scanner';
import { findProjectAlias } from '../utils/config';
import { ClaudSyncConfig } from '../utils/config';

export interface IndexStats {
  indexed: number;
  skipped: number;
  errors: number;
}

/** 索引單一對話檔案，回傳是否有更新 */
export async function indexConversation(
  convFile: ConversationFile,
  config: ClaudSyncConfig | null,
  deviceName: string,
  force = false
): Promise<'indexed' | 'skipped' | 'error'> {
  const db = getDb();

  try {
    // 檢查是否需要重新索引（比較 mtime）
    if (!force) {
      const existing = db.prepare(
        'SELECT file_mtime FROM conversations WHERE id = ?'
      ).get(convFile.sessionId) as { file_mtime: number } | undefined;

      if (existing && existing.file_mtime >= convFile.stat.mtimeMs) {
        return 'skipped';
      }
    }

    const messages = await readJsonlFile(convFile.filePath);
    if (messages.length === 0) return 'skipped';

    const summary = summarizeMessages(messages);
    const alias = config ? findProjectAlias(config, convFile.projectFolder) : null;

    // 用 transaction 保證原子性
    const insertConv = db.transaction(() => {
      db.prepare(`
        INSERT OR REPLACE INTO conversations
          (id, project_alias, project_folder, local_path, first_message_at, last_message_at,
           message_count, model, entrypoint, git_branch, cwd, source_device,
           input_tokens, output_tokens, file_mtime, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).run(
        convFile.sessionId,
        alias,
        convFile.projectFolder,
        convFile.filePath,
        summary.firstAt,
        summary.lastAt,
        summary.messageCount,
        summary.model,
        summary.entrypoint,
        summary.gitBranch,
        summary.cwd,
        deviceName,
        summary.inputTokens,
        summary.outputTokens,
        convFile.stat.mtimeMs,
      );

      // 刪除舊的訊息記錄（重建）
      db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(convFile.sessionId);

      // 插入各條訊息
      const insertMsg = db.prepare(`
        INSERT OR IGNORE INTO messages
          (uuid, conversation_id, parent_uuid, type, role, content, raw_json, timestamp,
           input_tokens, output_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const msg of messages) {
        if (!msg.uuid || (msg.type !== 'user' && msg.type !== 'assistant')) continue;

        const content = extractTextFromMessage(msg);
        const inputTok = msg.message?.usage?.input_tokens ?? 0;
        const outputTok = msg.message?.usage?.output_tokens ?? 0;
        const role = msg.type === 'user' ? 'user' : 'assistant';

        insertMsg.run(
          msg.uuid,
          convFile.sessionId,
          msg.parentUuid ?? null,
          msg.type,
          role,
          content,
          JSON.stringify(msg),
          msg.timestamp,
          inputTok,
          outputTok,
        );
      }
    });

    insertConv();
    return 'indexed';
  } catch (err) {
    console.error(`[indexer] 索引失敗 ${convFile.sessionId}:`, err);
    return 'error';
  }
}

/** 批次索引多個對話檔案 */
export async function indexAll(
  convFiles: ConversationFile[],
  config: ClaudSyncConfig | null,
  deviceName: string,
  onProgress?: (done: number, total: number, result: 'indexed' | 'skipped' | 'error') => void
): Promise<IndexStats> {
  const stats: IndexStats = { indexed: 0, skipped: 0, errors: 0 };

  for (let i = 0; i < convFiles.length; i++) {
    const result = await indexConversation(convFiles[i], config, deviceName);
    stats[result === 'indexed' ? 'indexed' : result === 'skipped' ? 'skipped' : 'errors']++;
    onProgress?.(i + 1, convFiles.length, result);
  }

  return stats;
}

function extractTextFromMessage(msg: RawMessage): string {
  const content = msg.message?.content;
  if (!Array.isArray(content)) return '';
  return extractTextContent(content);
}
