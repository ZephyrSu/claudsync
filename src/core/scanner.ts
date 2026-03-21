import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { getClaudeProjectsDir } from '../utils/platform';

export interface RawMessage {
  type: 'user' | 'assistant' | 'tool-result' | 'queue-operation' | 'summary';
  uuid?: string;
  parentUuid?: string | null;
  isSidechain?: boolean;
  sessionId: string;
  timestamp: string;
  cwd?: string;
  version?: string;
  gitBranch?: string;
  entrypoint?: string;
  permissionMode?: string;
  message?: {
    role?: string;
    content?: unknown[];
    id?: string;
    model?: string;
    stop_reason?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };
  [key: string]: unknown;
}

export interface ConversationFile {
  sessionId: string;
  projectFolder: string;   // .claude/projects/ 下的資料夾名稱
  filePath: string;        // 完整檔案路徑
  stat: fs.Stats;
}

export interface SubagentFile {
  agentId: string;
  sessionId: string;
  projectFolder: string;
  filePath: string;
  metaPath?: string;
  agentType?: string;
  description?: string;
}

/** 掃描 .claude/projects/ 下所有對話檔案 */
export function scanConversationFiles(claudeDir?: string): ConversationFile[] {
  const projectsDir = claudeDir
    ? path.join(claudeDir, 'projects')
    : getClaudeProjectsDir();

  if (!fs.existsSync(projectsDir)) {
    return [];
  }

  const results: ConversationFile[] = [];
  const projectFolders = fs.readdirSync(projectsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  for (const folder of projectFolders) {
    const folderPath = path.join(projectsDir, folder);
    const entries = fs.readdirSync(folderPath, { withFileTypes: true })
      .filter(f => f.isFile() && f.name.endsWith('.jsonl') && isUUID(f.name.replace('.jsonl', '')));

    for (const entry of entries) {
      const filePath = path.join(folderPath, entry.name);
      const sessionId = entry.name.replace('.jsonl', '');
      const stat = fs.statSync(filePath);
      results.push({ sessionId, projectFolder: folder, filePath, stat });
    }
  }

  return results.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
}

/** 掃描 subagent 檔案 */
export function scanSubagentFiles(sessionId: string, projectFolder: string, claudeDir?: string): SubagentFile[] {
  const projectsDir = claudeDir
    ? path.join(claudeDir, 'projects')
    : getClaudeProjectsDir();

  const sessionDir = path.join(projectsDir, projectFolder, sessionId, 'subagents');
  if (!fs.existsSync(sessionDir)) return [];

  const files = fs.readdirSync(sessionDir, { withFileTypes: true });
  const agentFiles = files.filter(f => f.isFile() && f.name.match(/^agent-.+\.jsonl$/));
  const results: SubagentFile[] = [];

  for (const af of agentFiles) {
    const agentId = af.name.replace(/^agent-/, '').replace(/\.jsonl$/, '');
    const filePath = path.join(sessionDir, af.name);
    const metaName = `agent-${agentId}.meta.json`;
    const metaPath = path.join(sessionDir, metaName);
    let agentType: string | undefined;
    let description: string | undefined;

    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        agentType = meta.agentType;
        description = meta.description;
      } catch { /* ignore */ }
    }

    results.push({ agentId, sessionId, projectFolder, filePath, metaPath, agentType, description });
  }

  return results;
}

/** 讀取 JSONL 檔案，逐行解析 */
export async function readJsonlFile(filePath: string): Promise<RawMessage[]> {
  if (!fs.existsSync(filePath)) return [];

  const messages: RawMessage[] = [];
  const fileStream = fs.createReadStream(filePath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      messages.push(JSON.parse(trimmed));
    } catch { /* skip bad lines */ }
  }

  return messages;
}

/** 從 message content 提取純文字 */
export function extractTextContent(content: unknown[]): string {
  if (!Array.isArray(content)) return '';

  return content
    .filter((block: unknown) => {
      if (typeof block !== 'object' || block === null) return false;
      const b = block as Record<string, unknown>;
      return b.type === 'text';
    })
    .map((block: unknown) => {
      const b = block as Record<string, unknown>;
      return typeof b.text === 'string' ? b.text : '';
    })
    .join('\n')
    .trim();
}

/** 從對話訊息列表提取摘要資訊 */
export function summarizeMessages(messages: RawMessage[]): {
  firstAt: string | null;
  lastAt: string | null;
  messageCount: number;
  model: string | null;
  entrypoint: string | null;
  gitBranch: string | null;
  cwd: string | null;
  inputTokens: number;
  outputTokens: number;
} {
  const real = messages.filter(m => m.type === 'user' || m.type === 'assistant');
  if (real.length === 0) {
    return { firstAt: null, lastAt: null, messageCount: 0, model: null, entrypoint: null, gitBranch: null, cwd: null, inputTokens: 0, outputTokens: 0 };
  }

  let inputTokens = 0, outputTokens = 0;
  let model: string | null = null;

  for (const m of messages) {
    if (m.type === 'assistant' && m.message?.usage) {
      inputTokens += m.message.usage.input_tokens ?? 0;
      outputTokens += m.message.usage.output_tokens ?? 0;
      if (!model && m.message.model) model = m.message.model;
    }
  }

  const sorted = [...real].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  return {
    firstAt: first.timestamp,
    lastAt: last.timestamp,
    messageCount: real.length,
    model,
    entrypoint: first.entrypoint ?? null,
    gitBranch: first.gitBranch ?? null,
    cwd: first.cwd ?? null,
    inputTokens,
    outputTokens,
  };
}

function isUUID(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
