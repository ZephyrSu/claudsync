import * as fs from 'fs';
import * as path from 'path';
import { getConfigPath, getDataDir } from './platform';

export interface ProjectMapping {
  alias: string;        // 短名稱，如 "myproject"
  windows?: string;     // Windows .claude/projects/ 資料夾名
  macos?: string;       // macOS .claude/projects/ 資料夾名
  linux?: string;
}

export interface ClaudSyncConfig {
  syncRepo: string;           // Git repo URL
  syncRepoPath?: string;      // 本地 clone 路徑（預設 dataDir/sync-repo）
  deviceName: string;         // 本裝置識別名稱
  projects: ProjectMapping[]; // 跨平台專案映射
  claudeDir?: string;         // 覆蓋預設的 ~/.claude 路徑
}

const DEFAULT_CONFIG: Partial<ClaudSyncConfig> = {
  projects: [],
  deviceName: require('os').hostname(),
};

export function loadConfig(): ClaudSyncConfig | null {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) } as ClaudSyncConfig;
  } catch {
    return null;
  }
}

export function saveConfig(config: ClaudSyncConfig): void {
  const dataDir = getDataDir();
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const configPath = getConfigPath();
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
}

export function requireConfig(): ClaudSyncConfig {
  const config = loadConfig();
  if (!config) {
    console.error('ClaudSync 尚未初始化。請先執行: claudsync init --repo <git-url>');
    process.exit(1);
  }
  return config;
}

/** 根據目前平台找出專案別名 */
export function findProjectAlias(config: ClaudSyncConfig, folderName: string): string | null {
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  for (const p of config.projects) {
    if (p[platform] === folderName) return p.alias;
  }
  return null;
}

/** 根據別名找出目前平台的資料夾名稱 */
export function findFolderByAlias(config: ClaudSyncConfig, alias: string): string | null {
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  const p = config.projects.find(p => p.alias === alias);
  return p ? (p[platform] ?? null) : null;
}
