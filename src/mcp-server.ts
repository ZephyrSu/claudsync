import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { getDb } from './core/database';
import { loadConfig } from './utils/config';
import { readJsonlFile, extractTextContent } from './core/scanner';
import * as path from 'path';
import * as fs from 'fs';
import { getClaudeProjectsDir } from './utils/platform';

export async function startMcpServer(): Promise<void> {
  const server = new Server(
    { name: 'claudsync', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  // ─── Tool 列表 ───────────────────────────────────────────────────────────────
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'search_conversations',
        description: '搜尋 Claude Code 歷史對話的內容',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '搜尋關鍵字' },
            project: { type: 'string', description: '限定專案別名（可選）' },
            limit: { type: 'number', description: '最多回傳幾筆結果（預設 10）' },
          },
          required: ['query'],
        },
      },
      {
        name: 'browse_timeline',
        description: '按時間線瀏覽 Claude Code 對話列表',
        inputSchema: {
          type: 'object',
          properties: {
            project: { type: 'string', description: '限定專案別名（可選）' },
            limit: { type: 'number', description: '每頁幾筆（預設 20）' },
            offset: { type: 'number', description: '分頁偏移（預設 0）' },
          },
        },
      },
      {
        name: 'get_conversation',
        description: '讀取一個完整對話的內容',
        inputSchema: {
          type: 'object',
          properties: {
            conversation_id: { type: 'string', description: '對話 UUID' },
            collapse_tools: { type: 'boolean', description: '是否摺疊工具呼叫（預設 true）' },
          },
          required: ['conversation_id'],
        },
      },
      {
        name: 'resume_conversation',
        description: '取得對話的摘要和關鍵上下文，用於在新對話中續接',
        inputSchema: {
          type: 'object',
          properties: {
            conversation_id: { type: 'string', description: '對話 UUID' },
            max_messages: { type: 'number', description: '取最後幾條訊息（預設 20）' },
          },
          required: ['conversation_id'],
        },
      },
      {
        name: 'get_stats',
        description: '取得 Claude Code 使用統計報告',
        inputSchema: {
          type: 'object',
          properties: {
            period: {
              type: 'string',
              enum: ['today', 'week', 'month', 'all'],
              description: '統計期間（預設 week）',
            },
            project: { type: 'string', description: '限定專案（可選）' },
          },
        },
      },
      {
        name: 'list_projects',
        description: '列出所有已索引的專案和對話數量',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
  }));

  // ─── Tool 實作 ───────────────────────────────────────────────────────────────
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      const db = getDb();
      switch (name) {
        case 'search_conversations': {
          const { query, project, limit = 10 } = args as {
            query: string; project?: string; limit?: number;
          };

          let sql = `
            SELECT m.uuid, m.conversation_id, m.role, m.content, m.timestamp,
                   c.project_alias, c.project_folder, c.cwd, c.model
            FROM messages_fts f
            JOIN messages m ON m.uuid = f.uuid
            JOIN conversations c ON c.id = m.conversation_id
            WHERE messages_fts MATCH ?
          `;
          const params: unknown[] = [query];

          if (project) {
            sql += ' AND (c.project_alias = ? OR c.project_folder = ?)';
            params.push(project, project);
          }
          sql += ` ORDER BY m.timestamp DESC LIMIT ${Math.min(limit, 50)}`;

          const rows = db.prepare(sql).all(...params) as Array<{
            uuid: string; conversation_id: string; role: string; content: string;
            timestamp: string; project_alias: string | null; project_folder: string;
            cwd: string | null; model: string | null;
          }>;

          if (rows.length === 0) {
            return { content: [{ type: 'text', text: `找不到包含「${query}」的對話` }] };
          }

          const text = rows.map(r => {
            const project = r.project_alias ?? r.project_folder;
            const date = new Date(r.timestamp).toLocaleString('zh-TW');
            return `[${project}] ${date} (${r.conversation_id.slice(0, 8)})\n${r.role}: ${truncate(r.content, 300)}`;
          }).join('\n\n---\n\n');

          return { content: [{ type: 'text', text: `搜尋「${query}」找到 ${rows.length} 筆：\n\n${text}` }] };
        }

        case 'browse_timeline': {
          const { project, limit = 20, offset = 0 } = args as {
            project?: string; limit?: number; offset?: number;
          };

          let sql = `
            SELECT id, project_alias, project_folder, first_message_at, last_message_at,
                   message_count, model, git_branch, cwd, source_device
            FROM conversations
            WHERE 1=1
          `;
          const params: unknown[] = [];

          if (project) {
            sql += ' AND (project_alias = ? OR project_folder = ?)';
            params.push(project, project);
          }
          sql += ` ORDER BY last_message_at DESC LIMIT ${Math.min(limit, 100)} OFFSET ${offset}`;

          const rows = db.prepare(sql).all(...params) as Array<{
            id: string; project_alias: string | null; project_folder: string;
            first_message_at: string | null; last_message_at: string | null;
            message_count: number; model: string | null; git_branch: string | null;
            cwd: string | null; source_device: string | null;
          }>;

          if (rows.length === 0) {
            return { content: [{ type: 'text', text: '沒有找到對話' }] };
          }

          const text = rows.map(r => {
            const proj = r.project_alias ?? r.project_folder;
            const date = r.last_message_at ? new Date(r.last_message_at).toLocaleString('zh-TW') : '?';
            return `• [${proj}] ${date} | ${r.message_count} 條訊息 | ${r.model ?? '?'} | ID: ${r.id.slice(0, 8)}`;
          }).join('\n');

          return { content: [{ type: 'text', text: `對話時間線（${rows.length} 筆）：\n\n${text}` }] };
        }

        case 'get_conversation': {
          const { conversation_id, collapse_tools = true } = args as {
            conversation_id: string; collapse_tools?: boolean;
          };

          // 先查 DB 找到檔案路徑
          const conv = db.prepare(
            'SELECT local_path, project_folder FROM conversations WHERE id = ?'
          ).get(conversation_id) as { local_path: string | null; project_folder: string } | undefined;

          if (!conv) {
            return { content: [{ type: 'text', text: `找不到對話 ${conversation_id}` }] };
          }

          const config = loadConfig();
          const claudeDir = config?.claudeDir;
          const projectsDir = claudeDir ? path.join(claudeDir, 'projects') : getClaudeProjectsDir();
          const filePath = conv.local_path ?? path.join(projectsDir, conv.project_folder, `${conversation_id}.jsonl`);

          const messages = await readJsonlFile(filePath);
          const real = messages.filter(m => m.type === 'user' || m.type === 'assistant');

          const formatted = real.map(m => {
            const role = m.type === 'user' ? '👤 User' : '🤖 Assistant';
            const time = new Date(m.timestamp).toLocaleString('zh-TW');
            const content = m.message?.content;
            if (!Array.isArray(content)) return `${role} [${time}]:\n(無內容)`;

            if (collapse_tools) {
              const textOnly = extractTextContent(content);
              const toolCount = (content as unknown[]).filter((b: unknown) => {
                const block = b as Record<string, unknown>;
                return block.type === 'tool_use';
              }).length;
              const toolInfo = toolCount > 0 ? ` [${toolCount} 個工具呼叫已摺疊]` : '';
              return `${role} [${time}]${toolInfo}:\n${textOnly || '(僅工具呼叫)'}`;
            } else {
              return `${role} [${time}]:\n${JSON.stringify(content, null, 2)}`;
            }
          }).join('\n\n---\n\n');

          return { content: [{ type: 'text', text: formatted }] };
        }

        case 'resume_conversation': {
          const { conversation_id, max_messages = 20 } = args as {
            conversation_id: string; max_messages?: number;
          };

          const conv = db.prepare(
            'SELECT * FROM conversations WHERE id = ?'
          ).get(conversation_id) as Record<string, unknown> | undefined;

          if (!conv) {
            return { content: [{ type: 'text', text: `找不到對話 ${conversation_id}` }] };
          }

          const messages = db.prepare(`
            SELECT role, content, timestamp FROM messages
            WHERE conversation_id = ? AND (type = 'user' OR type = 'assistant')
            ORDER BY timestamp DESC LIMIT ?
          `).all(conversation_id, max_messages) as Array<{
            role: string; content: string; timestamp: string;
          }>;

          messages.reverse();

          const proj = (conv.project_alias ?? conv.project_folder) as string;
          const lastDate = conv.last_message_at ? new Date(conv.last_message_at as string).toLocaleString('zh-TW') : '?';

          const summary = [
            `## 對話摘要`,
            `- 專案: ${proj}`,
            `- 最後活動: ${lastDate}`,
            `- 訊息數: ${conv.message_count}`,
            `- 模型: ${conv.model ?? '?'}`,
            `- Git branch: ${conv.git_branch ?? '?'}`,
            `\n## 最近 ${messages.length} 條訊息：`,
            ...messages.map(m => {
              const time = new Date(m.timestamp).toLocaleString('zh-TW');
              return `**${m.role}** [${time}]:\n${truncate(m.content, 500)}`;
            }),
            `\n---\n*以上是對話 ${conversation_id.slice(0, 8)} 的上下文，可以在此繼續*`,
          ].join('\n\n');

          return { content: [{ type: 'text', text: summary }] };
        }

        case 'get_stats': {
          const { period = 'week', project } = args as {
            period?: 'today' | 'week' | 'month' | 'all'; project?: string;
          };

          const dateFilter = {
            today: "AND last_message_at >= date('now')",
            week: "AND last_message_at >= date('now', '-7 days')",
            month: "AND last_message_at >= date('now', '-30 days')",
            all: '',
          }[period];

          let projectFilter = '';
          const params: unknown[] = [];
          if (project) {
            projectFilter = ' AND (project_alias = ? OR project_folder = ?)';
            params.push(project, project);
          }

          const totals = db.prepare(`
            SELECT
              COUNT(*) as conv_count,
              SUM(message_count) as msg_count,
              SUM(input_tokens) as input_tokens,
              SUM(output_tokens) as output_tokens
            FROM conversations
            WHERE 1=1 ${dateFilter} ${projectFilter}
          `).get(...params) as {
            conv_count: number; msg_count: number;
            input_tokens: number; output_tokens: number;
          };

          const byProject = db.prepare(`
            SELECT
              COALESCE(project_alias, project_folder) as project,
              COUNT(*) as conv_count,
              SUM(message_count) as msg_count,
              SUM(input_tokens + output_tokens) as total_tokens
            FROM conversations
            WHERE 1=1 ${dateFilter} ${projectFilter}
            GROUP BY project ORDER BY total_tokens DESC LIMIT 10
          `).all(...params) as Array<{
            project: string; conv_count: number; msg_count: number; total_tokens: number;
          }>;

          const periodLabel = { today: '今天', week: '近 7 天', month: '近 30 天', all: '全部' }[period];

          const statsText = [
            `## Claude Code 使用統計（${periodLabel}）`,
            `- 對話數: ${totals.conv_count}`,
            `- 訊息數: ${totals.msg_count ?? 0}`,
            `- Input tokens: ${(totals.input_tokens ?? 0).toLocaleString()}`,
            `- Output tokens: ${(totals.output_tokens ?? 0).toLocaleString()}`,
            `- 總 tokens: ${((totals.input_tokens ?? 0) + (totals.output_tokens ?? 0)).toLocaleString()}`,
            `\n### 各專案使用量：`,
            ...byProject.map(p =>
              `- ${p.project}: ${p.conv_count} 對話 / ${p.msg_count} 訊息 / ${(p.total_tokens ?? 0).toLocaleString()} tokens`
            ),
          ].join('\n');

          return { content: [{ type: 'text', text: statsText }] };
        }

        case 'list_projects': {
          const rows = db.prepare(`
            SELECT
              COALESCE(project_alias, project_folder) as project,
              project_folder,
              COUNT(*) as conv_count,
              MAX(last_message_at) as last_active,
              SUM(message_count) as total_messages
            FROM conversations
            GROUP BY project_folder
            ORDER BY last_active DESC
          `).all() as Array<{
            project: string; project_folder: string;
            conv_count: number; last_active: string | null; total_messages: number;
          }>;

          if (rows.length === 0) {
            return { content: [{ type: 'text', text: '尚無索引的專案，請先執行 claudsync scan' }] };
          }

          const text = rows.map(r => {
            const date = r.last_active ? new Date(r.last_active).toLocaleString('zh-TW') : '?';
            return `• **${r.project}** | ${r.conv_count} 對話 | ${r.total_messages} 訊息 | 最後: ${date}`;
          }).join('\n');

          return { content: [{ type: 'text', text: `已索引 ${rows.length} 個專案：\n\n${text}` }] };
        }

        default:
          return { content: [{ type: 'text', text: `未知工具: ${name}` }] };
      }
    } catch (err) {
      return { content: [{ type: 'text', text: `錯誤: ${err}` }] };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function truncate(s: string, n: number): string {
  if (!s) return '';
  return s.length > n ? s.slice(0, n) + '...' : s;
}
