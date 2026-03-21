import * as os from 'os';
import * as path from 'path';

export type Platform = 'windows' | 'macos' | 'linux';

export function getPlatform(): Platform {
  switch (process.platform) {
    case 'win32': return 'windows';
    case 'darwin': return 'macos';
    default: return 'linux';
  }
}

/** ~/.claude 資料夾的路徑 */
export function getClaudeDir(): string {
  return path.join(os.homedir(), '.claude');
}

/** ~/.claude/projects/ 資料夾的路徑 */
export function getClaudeProjectsDir(): string {
  return path.join(getClaudeDir(), 'projects');
}

/**
 * 將絕對路徑轉換為 .claude/projects/ 下的資料夾名稱
 * Windows: C:\Users\foo\myproject -> C--Users-foo-myproject
 * macOS:   /Users/foo/myproject   -> -Users-foo-myproject
 */
export function pathToProjectFolder(absolutePath: string): string {
  // 統一用正斜線
  let p = absolutePath.replace(/\\/g, '/');
  // 移除開頭的 /（macOS），Windows 的 C:/ 變成 C--
  p = p.replace(/^([A-Za-z]):\//, '$1--');
  // 移除開頭 /（macOS /Users/... -> -Users-...）
  p = p.replace(/^\//, '-');
  // 其餘 / 換成 -
  p = p.replace(/\//g, '-');
  return p;
}

/**
 * 從 .claude/projects/ 下的資料夾名稱還原路徑（近似值，用於顯示）
 */
export function projectFolderToDisplayPath(folder: string): string {
  // Windows 格式: C--Users-...
  const winMatch = folder.match(/^([A-Za-z])--(.+)$/);
  if (winMatch) {
    return `${winMatch[1]}:\\${winMatch[2].replace(/-/g, '\\')}`;
  }
  // macOS 格式: -Users-...
  if (folder.startsWith('-')) {
    return folder.replace(/-/g, '/');
  }
  return folder;
}

/** ClaudSync 的資料目錄（存 SQLite DB） */
export function getDataDir(): string {
  const platform = getPlatform();
  if (platform === 'windows') {
    return path.join(os.homedir(), 'AppData', 'Local', 'claudsync');
  } else if (platform === 'macos') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'claudsync');
  } else {
    return path.join(os.homedir(), '.local', 'share', 'claudsync');
  }
}

/** ClaudSync 的設定檔路徑 */
export function getConfigPath(): string {
  return path.join(getDataDir(), 'config.json');
}
