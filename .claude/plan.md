# ClaudSync - 跨平台 Claude Code 對話同步與管理

## 概述

一個 CLI 工具 + MCP Server，用 Git repo 同步 Claude Code 的對話資料，
支援 Windows 和 macOS 之間的跨裝置同步，並提供搜尋、瀏覽、續接、統計功能。

## 架構

```
claudsync/
├── package.json              # Node.js 專案
├── src/
│   ├── index.ts              # CLI 入口 (claudsync 命令)
│   ├── mcp-server.ts         # MCP Server 入口
│   ├── core/
│   │   ├── scanner.ts        # 掃描 .claude/projects/ 讀取對話
│   │   ├── indexer.ts        # 解析 JSONL，建立 SQLite 索引
│   │   ├── database.ts       # SQLite 操作 (better-sqlite3)
│   │   ├── syncer.ts         # Git sync 邏輯 (push/pull)
│   │   └── path-mapper.ts    # 跨平台路徑映射
│   ├── mcp/
│   │   ├── server.ts         # MCP server 實作
│   │   └── tools/
│   │       ├── search.ts     # 全文搜尋工具
│   │       ├── browse.ts     # 時間線瀏覽工具
│   │       ├── resume.ts     # 對話續接/分叉
│   │       └── stats.ts      # 統計與報告
│   └── utils/
│       ├── config.ts         # 設定管理
│       └── platform.ts       # 平台偵測與路徑處理
├── data/                     # (gitignored) 本地 SQLite DB
└── sync-repo/                # (gitignored) 同步用 Git repo 的本地 clone
```

## 關鍵設計

### 1. 跨平台路徑映射

`.claude/projects/` 下的資料夾名稱是根據絕對路徑編碼的：
- Windows: `C--Users-ZEPHYR-SU-Documents-myproject`
- macOS: `-Users-zephyr-Documents-myproject`

解法：用一個 `project-map.json` 檔案，讓使用者手動或自動配對不同裝置上的同一個專案：
```json
{
  "projects": {
    "myproject": {
      "windows": "C--Users-ZEPHYR-SU-Documents-myproject",
      "macos": "-Users-zephyr-Documents-myproject"
    }
  }
}
```

### 2. 同步流程 (Git)

同步用的 Git repo 結構：
```
sync-repo/
├── project-map.json          # 專案路徑映射
├── conversations/
│   ├── {project-alias}/
│   │   ├── {sessionId}.jsonl
│   │   └── {sessionId}/
│   │       ├── subagents/
│   │       └── tool-results/
│   └── ...
└── index.json                # 對話元資料索引 (快速查詢)
```

CLI 命令：
- `claudsync init` - 初始化，連接 Git repo
- `claudsync scan` - 掃描本機 .claude 資料夾，發現新對話
- `claudsync push` - 將新對話推送到 sync repo
- `claudsync pull` - 從 sync repo 拉取其他裝置的對話
- `claudsync sync` - scan + pull + push 一步完成
- `claudsync map` - 管理專案路徑映射
- `claudsync status` - 顯示同步狀態
- `claudsync search <query>` - CLI 搜尋

### 3. SQLite 索引 (本地)

用 better-sqlite3 建立本地索引，加速搜尋：

```sql
CREATE TABLE conversations (
  id TEXT PRIMARY KEY,        -- sessionId
  project_alias TEXT,         -- 專案別名
  local_project_path TEXT,    -- 本機 .claude/projects/ 下的路徑
  first_message_at TEXT,      -- 第一條訊息時間
  last_message_at TEXT,       -- 最後訊息時間
  message_count INTEGER,
  model TEXT,                 -- 使用的模型
  entrypoint TEXT,            -- claude-desktop / cli
  git_branch TEXT,
  source_device TEXT,         -- 來源裝置識別
  synced_at TEXT
);

CREATE VIRTUAL TABLE messages_fts USING fts5(
  conversation_id,
  role,                       -- user / assistant
  content,                    -- 純文字內容
  timestamp
);

CREATE TABLE messages (
  uuid TEXT PRIMARY KEY,
  conversation_id TEXT,
  parent_uuid TEXT,
  type TEXT,                  -- user / assistant / tool-result
  role TEXT,
  content TEXT,               -- 純文字（去除 thinking/tool_use）
  raw_json TEXT,              -- 原始 JSON
  timestamp TEXT,
  token_usage_input INTEGER,
  token_usage_output INTEGER
);
```

### 4. MCP Server 工具

提供以下 MCP tools 給 Claude Desktop：

#### search_conversations
- 全文搜尋所有對話
- 參數：query, project_filter, date_range, limit
- 回傳：匹配的對話片段和 context

#### browse_timeline
- 按時間線瀏覽對話
- 參數：project_filter, date_range, page, per_page
- 回傳：對話列表（含摘要）

#### get_conversation
- 讀取完整對話內容
- 參數：conversation_id, collapse_tools (是否摺疊工具呼叫)
- 回傳：格式化的對話內容

#### resume_conversation
- 產生續接對話的 context
- 參數：conversation_id, extract_key_points
- 回傳：對話摘要和關鍵上下文

#### get_stats
- 使用統計報告
- 參數：period (day/week/month), project_filter
- 回傳：對話數、token 用量、常用模型等

#### list_projects
- 列出所有已知專案
- 回傳：專案列表和對話數量

## 實作步驟

### Phase 1: 核心基礎 (先做)
1. 初始化 Node.js + TypeScript 專案
2. 實作 `scanner.ts` - 讀取 .claude/projects/ 下的 JSONL 檔案
3. 實作 `database.ts` + `indexer.ts` - SQLite 建表和索引
4. 實作 `path-mapper.ts` - 跨平台路徑映射
5. 實作基本 CLI (`init`, `scan`, `status`)

### Phase 2: Git 同步
6. 實作 `syncer.ts` - Git clone/pull/push 邏輯
7. 實作 CLI 的 `push`, `pull`, `sync` 命令
8. 處理衝突和增量同步

### Phase 3: MCP Server
9. 實作 MCP server 框架
10. 實作 search_conversations 工具
11. 實作 browse_timeline 工具
12. 實作 get_conversation 工具
13. 實作 resume_conversation 工具
14. 實作 get_stats + list_projects 工具

### Phase 4: 完善
15. 自動偵測專案路徑映射
16. 增量掃描（只處理新增/修改的檔案）
17. 設定 Claude Desktop 的 MCP 配置說明

## 技術選型

- **Runtime**: Node.js (Claude MCP SDK 原生支援)
- **Language**: TypeScript
- **Database**: better-sqlite3 (嵌入式，跨平台)
- **CLI**: commander.js
- **MCP**: @modelcontextprotocol/sdk
- **Git**: simple-git (Node.js Git 操作)

## 使用方式

```bash
# 安裝
npm install -g claudsync

# 初始化（指定 Git repo）
claudsync init --repo git@github.com:user/claude-sync-data.git

# 掃描 + 同步
claudsync sync

# 在 Claude Desktop 設定 MCP
# 在 claude_desktop_config.json 加入：
{
  "mcpServers": {
    "claudsync": {
      "command": "claudsync",
      "args": ["mcp"]
    }
  }
}
```
