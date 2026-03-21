import * as fs from 'fs';
import * as path from 'path';
import simpleGit, { SimpleGit } from 'simple-git';
import { ClaudSyncConfig, findProjectAlias } from '../utils/config';
import { getDataDir, getClaudeProjectsDir } from '../utils/platform';
import { scanConversationFiles, scanSubagentFiles } from './scanner';

export interface SyncResult {
  pushed: number;
  pulled: number;
  errors: string[];
}

/** 取得同步 repo 的本地路徑 */
export function getSyncRepoPath(config: ClaudSyncConfig): string {
  return config.syncRepoPath ?? path.join(getDataDir(), 'sync-repo');
}

/** 取得或初始化同步 repo */
async function getGit(config: ClaudSyncConfig): Promise<SimpleGit> {
  const repoPath = getSyncRepoPath(config);

  if (!fs.existsSync(path.join(repoPath, '.git'))) {
    fs.mkdirSync(repoPath, { recursive: true });
    const git = simpleGit(repoPath);
    await git.clone(config.syncRepo, repoPath, ['--depth', '1']);
    await git.addConfig('user.name', config.deviceName);
    await git.addConfig('user.email', `claudsync@${config.deviceName}`);
  }

  return simpleGit(repoPath);
}

/** 在 sync repo 裡設定 project-map.json */
export async function initProjectMap(config: ClaudSyncConfig): Promise<void> {
  const repoPath = getSyncRepoPath(config);
  const mapPath = path.join(repoPath, 'project-map.json');

  if (!fs.existsSync(mapPath)) {
    fs.writeFileSync(mapPath, JSON.stringify({ projects: [] }, null, 2));
  }
}

/** 讀取 sync repo 的 project-map.json */
export function loadSyncProjectMap(config: ClaudSyncConfig): {
  projects: Array<{ alias: string; windows?: string; macos?: string; linux?: string }>;
} {
  const repoPath = getSyncRepoPath(config);
  const mapPath = path.join(repoPath, 'project-map.json');
  if (!fs.existsSync(mapPath)) return { projects: [] };
  return JSON.parse(fs.readFileSync(mapPath, 'utf-8'));
}

/**
 * 將本機新增/修改的對話檔案推送到 sync repo
 */
export async function pushConversations(config: ClaudSyncConfig): Promise<number> {
  const git = await getGit(config);
  const repoPath = getSyncRepoPath(config);
  const conversationsDir = path.join(repoPath, 'conversations');
  fs.mkdirSync(conversationsDir, { recursive: true });

  const claudeDir = config.claudeDir;
  const files = scanConversationFiles(claudeDir);
  let pushed = 0;

  for (const conv of files) {
    // 找出此對話對應的 alias
    const alias = findProjectAlias(config, conv.projectFolder) ?? conv.projectFolder;
    const destDir = path.join(conversationsDir, alias);
    fs.mkdirSync(destDir, { recursive: true });

    // 複製主對話檔案
    const destFile = path.join(destDir, `${conv.sessionId}.jsonl`);
    const needCopy = !fs.existsSync(destFile) ||
      fs.statSync(destFile).mtimeMs < conv.stat.mtimeMs;

    if (needCopy) {
      fs.copyFileSync(conv.filePath, destFile);
      pushed++;
    }

    // 複製 subagent 檔案
    const subagents = scanSubagentFiles(conv.sessionId, conv.projectFolder, claudeDir);
    for (const sa of subagents) {
      const saDestDir = path.join(destDir, conv.sessionId, 'subagents');
      fs.mkdirSync(saDestDir, { recursive: true });

      const saDestFile = path.join(saDestDir, `agent-${sa.agentId}.jsonl`);
      if (!fs.existsSync(saDestFile)) {
        fs.copyFileSync(sa.filePath, saDestFile);
        if (sa.metaPath && fs.existsSync(sa.metaPath)) {
          fs.copyFileSync(sa.metaPath, path.join(saDestDir, `agent-${sa.agentId}.meta.json`));
        }
      }
    }
  }

  if (pushed > 0) {
    await git.add('.');
    const timestamp = new Date().toISOString();
    await git.commit(`sync: ${config.deviceName} @ ${timestamp} (+${pushed} conversations)`);
    await git.push('origin', 'HEAD');
  }

  return pushed;
}

/**
 * 從 sync repo 拉取其他裝置的對話，合併到本機 .claude/projects/
 */
export async function pullConversations(config: ClaudSyncConfig): Promise<number> {
  const git = await getGit(config);
  await git.pull('origin', 'HEAD', ['--rebase']);

  const repoPath = getSyncRepoPath(config);
  const conversationsDir = path.join(repoPath, 'conversations');
  if (!fs.existsSync(conversationsDir)) return 0;

  const claudeDir = config.claudeDir;
  const projectsDir = claudeDir ? path.join(claudeDir, 'projects') : getClaudeProjectsDir();
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';

  let pulled = 0;
  const aliases = fs.readdirSync(conversationsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  for (const alias of aliases) {
    // 找出目前平台對應的 project folder
    const projectMapping = config.projects.find(p => p.alias === alias);
    const localFolder = projectMapping?.[platform] ?? alias;
    const localDir = path.join(projectsDir, localFolder);
    fs.mkdirSync(localDir, { recursive: true });

    const srcDir = path.join(conversationsDir, alias);
    const jsonlFiles = fs.readdirSync(srcDir, { withFileTypes: true })
      .filter(f => f.isFile() && f.name.endsWith('.jsonl'));

    for (const f of jsonlFiles) {
      const srcFile = path.join(srcDir, f.name);
      const destFile = path.join(localDir, f.name);

      // 只拉取本機沒有的對話（或 sync repo 版本較新）
      const srcStat = fs.statSync(srcFile);
      if (!fs.existsSync(destFile)) {
        fs.copyFileSync(srcFile, destFile);
        pulled++;
      }
      // 如果本機已有，不覆蓋（保留本機版本，合併策略：兩邊都保留）
    }

    // 複製 subagent 資料夾
    const sessionDirs = fs.readdirSync(srcDir, { withFileTypes: true })
      .filter(d => d.isDirectory());

    for (const sessionDir of sessionDirs) {
      const srcSessionDir = path.join(srcDir, sessionDir.name);
      const destSessionDir = path.join(localDir, sessionDir.name);
      copyDirRecursive(srcSessionDir, destSessionDir);
    }
  }

  return pulled;
}

function copyDirRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (!fs.existsSync(destPath)) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/** clone 或 init 新的 sync repo */
export async function initSyncRepo(config: ClaudSyncConfig): Promise<void> {
  const repoPath = getSyncRepoPath(config);
  fs.mkdirSync(repoPath, { recursive: true });

  if (fs.existsSync(path.join(repoPath, '.git'))) return;

  try {
    // 嘗試 clone 現有 repo
    await simpleGit().clone(config.syncRepo, repoPath);
  } catch {
    // repo 不存在，初始化新的
    const git = simpleGit(repoPath);
    await git.init();
    await git.addConfig('user.name', config.deviceName);
    await git.addConfig('user.email', `claudsync@${config.deviceName}`);
    fs.writeFileSync(path.join(repoPath, 'project-map.json'), JSON.stringify({ projects: [] }, null, 2));
    fs.writeFileSync(path.join(repoPath, '.gitignore'), '*.db\n*.db-*\n');
    fs.mkdirSync(path.join(repoPath, 'conversations'), { recursive: true });
    fs.writeFileSync(path.join(repoPath, 'conversations', '.gitkeep'), '');
    await git.add('.');
    await git.commit('init: claudsync repository');
    await git.addRemote('origin', config.syncRepo);
    await git.push('origin', 'HEAD:main', ['--set-upstream']);
  }
}
