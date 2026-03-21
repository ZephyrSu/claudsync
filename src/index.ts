#!/usr/bin/env node
import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import * as os from 'os';
import * as path from 'path';
import * as readline from 'readline';

import { loadConfig, saveConfig, requireConfig, ClaudSyncConfig } from './utils/config';
import { getDataDir, getClaudeProjectsDir, pathToProjectFolder } from './utils/platform';
import { scanConversationFiles } from './core/scanner';
import { indexAll } from './core/indexer';
import { getDb } from './core/database';
import { pushConversations, pullConversations, initSyncRepo, getSyncRepoPath } from './core/syncer';

const program = new Command();

program
  .name('claudsync')
  .description('Cross-platform Claude Code conversation sync & search')
  .version('1.0.0');

// ─── init ────────────────────────────────────────────────────────────────────
program
  .command('init')
  .description('初始化 ClaudSync，連接 Git sync repo')
  .requiredOption('--repo <url>', 'Git repo URL（用於同步的私有 repo）')
  .option('--device <name>', '本裝置名稱', os.hostname())
  .option('--claude-dir <path>', '覆蓋預設的 ~/.claude 路徑')
  .action(async (opts) => {
    const existing = loadConfig();
    if (existing) {
      console.log(chalk.yellow('ClaudSync 已初始化。當前設定：'));
      console.log(JSON.stringify(existing, null, 2));
      const ok = await confirm('要覆蓋現有設定嗎？');
      if (!ok) return;
    }

    const config: ClaudSyncConfig = {
      syncRepo: opts.repo,
      deviceName: opts.device,
      projects: existing?.projects ?? [],
      claudeDir: opts.claudeDir,
    };

    const spinner = ora('初始化 sync repo...').start();
    try {
      await initSyncRepo(config);
      saveConfig(config);
      spinner.succeed(`初始化完成！`);
      console.log(chalk.green(`\n資料目錄: ${getDataDir()}`));
      console.log(chalk.green(`Sync repo: ${getSyncRepoPath(config)}`));
      console.log(chalk.cyan('\n下一步：執行 claudsync map 設定專案路徑映射'));
    } catch (err) {
      spinner.fail(`初始化失敗: ${err}`);
      process.exit(1);
    }
  });

// ─── scan ────────────────────────────────────────────────────────────────────
program
  .command('scan')
  .description('掃描本機 .claude/projects/ 並建立本地索引')
  .option('--force', '強制重新索引所有對話')
  .action(async (opts) => {
    const config = requireConfig();
    const spinner = ora('掃描對話檔案...').start();

    const files = scanConversationFiles(config.claudeDir);
    spinner.text = `找到 ${files.length} 個對話，建立索引...`;

    let done = 0;
    const stats = await indexAll(files, config, config.deviceName, (d, total, result) => {
      done = d;
      if (result === 'indexed') {
        spinner.text = `索引中 ${d}/${total}...`;
      }
    });

    spinner.succeed(`索引完成：新增 ${stats.indexed}，跳過 ${stats.skipped}，失敗 ${stats.errors}`);
  });

// ─── push ─────────────────────────────────────────────────────────────────────
program
  .command('push')
  .description('將本機新對話推送到 sync repo')
  .action(async () => {
    const config = requireConfig();
    const spinner = ora('推送對話到 sync repo...').start();
    try {
      const count = await pushConversations(config);
      if (count > 0) {
        spinner.succeed(`推送完成：${count} 個對話已同步`);
      } else {
        spinner.info('沒有新的對話需要推送');
      }
    } catch (err) {
      spinner.fail(`推送失敗: ${err}`);
      process.exit(1);
    }
  });

// ─── pull ─────────────────────────────────────────────────────────────────────
program
  .command('pull')
  .description('從 sync repo 拉取其他裝置的對話')
  .action(async () => {
    const config = requireConfig();
    const spinner = ora('從 sync repo 拉取對話...').start();
    try {
      const count = await pullConversations(config);
      if (count > 0) {
        spinner.succeed(`拉取完成：${count} 個新對話`);
        console.log(chalk.cyan('執行 claudsync scan 更新本地索引'));
      } else {
        spinner.info('已是最新，沒有新對話');
      }
    } catch (err) {
      spinner.fail(`拉取失敗: ${err}`);
      process.exit(1);
    }
  });

// ─── sync ─────────────────────────────────────────────────────────────────────
program
  .command('sync')
  .description('完整同步：掃描 → pull → push → 重建索引')
  .action(async () => {
    const config = requireConfig();

    // 1. 掃描並索引
    let spinner = ora('掃描本機對話...').start();
    const files = scanConversationFiles(config.claudeDir);
    const scanStats = await indexAll(files, config, config.deviceName);
    spinner.succeed(`掃描完成：${files.length} 個對話（新增索引 ${scanStats.indexed}）`);

    // 2. 拉取
    spinner = ora('拉取其他裝置對話...').start();
    try {
      const pulled = await pullConversations(config);
      spinner.succeed(`拉取：${pulled} 個新對話`);
    } catch (err) {
      spinner.warn(`拉取失敗（跳過）: ${err}`);
    }

    // 3. 推送
    spinner = ora('推送本機對話...').start();
    try {
      const pushed = await pushConversations(config);
      spinner.succeed(`推送：${pushed} 個對話已同步`);
    } catch (err) {
      spinner.warn(`推送失敗: ${err}`);
    }

    // 4. 重新索引（包含剛拉下來的）
    spinner = ora('更新索引...').start();
    const allFiles = scanConversationFiles(config.claudeDir);
    const indexStats = await indexAll(allFiles, config, config.deviceName);
    spinner.succeed(`索引更新完成（新增 ${indexStats.indexed}）`);

    console.log(chalk.green('\n✓ 同步完成'));
  });

// ─── status ───────────────────────────────────────────────────────────────────
program
  .command('status')
  .description('顯示同步狀態與統計')
  .action(() => {
    const config = requireConfig();
    const db = getDb();

    const convCount = (db.prepare('SELECT COUNT(*) as n FROM conversations').get() as { n: number }).n;
    const msgCount = (db.prepare('SELECT COUNT(*) as n FROM messages').get() as { n: number }).n;
    const projects = db.prepare('SELECT project_alias, project_folder, COUNT(*) as n FROM conversations GROUP BY project_folder ORDER BY n DESC').all() as Array<{ project_alias: string | null; project_folder: string; n: number }>;

    console.log(chalk.bold('\nClaudSync 狀態'));
    console.log(`裝置名稱: ${chalk.cyan(config.deviceName)}`);
    console.log(`Sync repo: ${chalk.cyan(config.syncRepo)}`);
    console.log(`對話總數: ${chalk.yellow(convCount)}`);
    console.log(`訊息總數: ${chalk.yellow(msgCount)}`);
    console.log(`\n${chalk.bold('專案列表:')}`);
    for (const p of projects) {
      const display = p.project_alias ?? p.project_folder;
      console.log(`  ${chalk.green(display.padEnd(40))} ${chalk.gray(p.n + ' 個對話')}`);
    }
  });

// ─── search ───────────────────────────────────────────────────────────────────
program
  .command('search <query>')
  .description('搜尋對話內容')
  .option('-p, --project <alias>', '限定專案')
  .option('-n, --limit <num>', '最多顯示幾筆', '10')
  .action((query: string, opts) => {
    const db = getDb();
    const limit = parseInt(opts.limit, 10);

    let sql = `
      SELECT m.conversation_id, m.role, m.content, m.timestamp,
             c.project_alias, c.project_folder, c.cwd
      FROM messages_fts f
      JOIN messages m ON m.uuid = f.uuid
      JOIN conversations c ON c.id = m.conversation_id
      WHERE messages_fts MATCH ?
    `;
    const params: unknown[] = [query];

    if (opts.project) {
      sql += ' AND (c.project_alias = ? OR c.project_folder = ?)';
      params.push(opts.project, opts.project);
    }

    sql += ` ORDER BY m.timestamp DESC LIMIT ${limit}`;

    const rows = db.prepare(sql).all(...params) as Array<{
      conversation_id: string;
      role: string;
      content: string;
      timestamp: string;
      project_alias: string | null;
      project_folder: string;
      cwd: string | null;
    }>;

    if (rows.length === 0) {
      console.log(chalk.yellow('沒有找到相關對話'));
      return;
    }

    console.log(chalk.bold(`\n找到 ${rows.length} 筆結果：\n`));
    for (const row of rows) {
      const project = row.project_alias ?? row.project_folder;
      const date = new Date(row.timestamp).toLocaleString('zh-TW');
      console.log(`${chalk.cyan(project)} ${chalk.gray(date)} [${row.conversation_id.slice(0, 8)}]`);
      console.log(`${chalk.yellow(row.role)}: ${truncate(row.content, 200)}`);
      console.log();
    }
  });

// ─── map ──────────────────────────────────────────────────────────────────────
program
  .command('map')
  .description('管理跨平台專案路徑映射')
  .addCommand(
    new Command('list').description('列出現有映射').action(() => {
      const config = requireConfig();
      if (config.projects.length === 0) {
        console.log(chalk.yellow('尚未設定任何專案映射'));
        console.log('使用 claudsync map add --alias <name> 新增');
        return;
      }
      console.log(chalk.bold('\n專案映射：'));
      for (const p of config.projects) {
        console.log(`  ${chalk.green(p.alias)}`);
        if (p.windows) console.log(`    Windows: ${chalk.gray(p.windows)}`);
        if (p.macos)   console.log(`    macOS:   ${chalk.gray(p.macos)}`);
        if (p.linux)   console.log(`    Linux:   ${chalk.gray(p.linux)}`);
      }
    })
  )
  .addCommand(
    new Command('add')
      .description('新增專案映射')
      .requiredOption('--alias <name>', '專案別名')
      .option('--windows <folder>', 'Windows 的 .claude/projects/ 資料夾名')
      .option('--macos <folder>', 'macOS 的 .claude/projects/ 資料夾名')
      .option('--linux <folder>', 'Linux 的 .claude/projects/ 資料夾名')
      .option('--path <abs-path>', '用絕對路徑自動偵測當前平台的資料夾名')
      .action((opts) => {
        const config = requireConfig();
        const existing = config.projects.find(p => p.alias === opts.alias);

        const entry: import('./utils/config').ProjectMapping = existing ?? { alias: opts.alias };
        if (opts.windows) entry.windows = opts.windows;
        if (opts.macos)   entry.macos = opts.macos;
        if (opts.linux)   entry.linux = opts.linux;
        if (opts.path) {
          const folder = pathToProjectFolder(opts.path);
          const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
          entry[platform] = folder;
          console.log(chalk.cyan(`偵測到 ${platform} 資料夾名: ${folder}`));
        }

        if (!existing) config.projects.push(entry);
        saveConfig(config);
        console.log(chalk.green(`✓ 映射 "${opts.alias}" 已儲存`));
      })
  )
  .addCommand(
    new Command('auto')
      .description('自動掃描並建議專案映射（根據 .claude/projects/ 內容）')
      .action(() => {
        const config = requireConfig();
        const files = scanConversationFiles(config.claudeDir);
        const folders = [...new Set(files.map(f => f.projectFolder))];

        const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
        let added = 0;

        for (const folder of folders) {
          const existing = config.projects.find(p => p[platform] === folder);
          if (!existing) {
            // 用資料夾名最後一段作為 alias
            const parts = folder.split('-').filter(Boolean);
            const alias = parts[parts.length - 1] || folder;
            config.projects.push({ alias, [platform]: folder });
            console.log(chalk.green(`+ 新增: ${alias} → ${folder}`));
            added++;
          }
        }

        if (added > 0) {
          saveConfig(config);
          console.log(chalk.cyan(`\n已新增 ${added} 個映射，請用 claudsync map list 確認，並手動補充其他平台的資料夾名`));
        } else {
          console.log(chalk.yellow('所有專案都已有映射'));
        }
      })
  );

// ─── mcp ──────────────────────────────────────────────────────────────────────
program
  .command('mcp')
  .description('啟動 MCP Server（供 Claude Desktop 使用）')
  .action(async () => {
    // 動態 import MCP server
    const { startMcpServer } = await import('./mcp-server');
    await startMcpServer();
  });

// ─── helpers ──────────────────────────────────────────────────────────────────
function truncate(s: string, n: number): string {
  if (!s) return '';
  return s.length > n ? s.slice(0, n) + '...' : s;
}

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(`${question} [y/N] `, (ans) => {
      rl.close();
      resolve(ans.toLowerCase() === 'y');
    });
  });
}

program.parse(process.argv);
