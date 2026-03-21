# ClaudSync Mac Mini 安裝指示

## 給 Claude Code 的任務說明

你是在 Mac Mini 上協助安裝 ClaudSync 的 Claude Code agent。
ClaudSync 是一個跨裝置同步 Claude Code 對話與專案記錄的工具，另一台 Windows 機器已完成安裝。
你的任務是讓這台 Mac Mini 完成安裝、初始化、並與 Windows 機器共用同一個 sync repo。

---

## 前置確認

請依序執行以下確認：

```bash
# 確認 Node.js 版本 (需要 18+)
node -v

# 確認 npm
npm -v

# 確認 git
git --version

# 確認 Claude Code 已安裝且有 ~/.claude/projects/ 目錄
ls ~/.claude/projects/
```

如果 Node.js 未安裝，請先用 Homebrew 安裝：
```bash
brew install node
```

---

## 步驟 1：取得 ClaudSync 專案

**方法 A：從 GitHub clone（建議）**
```bash
git clone https://github.com/ZephyrSu/claudsync.git ~/claudsync
cd ~/claudsync
```

**方法 B：從 Windows 複製過來**
如果還沒推到 GitHub，讓使用者用 AirDrop 或 USB 把 claudsync 資料夾傳過來，
然後放到 `~/claudsync/`

---

## 步驟 2：安裝依賴並建置

```bash
cd ~/claudsync
npm install
npm run build
```

建置成功後應看到 `dist/` 資料夾產生。

---

## 步驟 3：全域安裝 claudsync 命令

```bash
cd ~/claudsync
npm link
```

確認可以執行：
```bash
claudsync --version
# 應輸出 1.0.0
```

---

## 步驟 4：初始化並連接 Sync Repo

**重要：sync repo 必須和 Windows 那台使用相同的 Git repo URL。**
Sync repo 已建立，URL 如下。使用 PAT token 初始化（請向使用者索取 GitHub PAT，或使用原有的 token）：

```bash
claudsync init \
  --repo "https://<GITHUB_PAT>@github.com/ZephyrSu/claude-sync-data.git" \
  --device "mac-mini"
```

> 將 `<GITHUB_PAT>` 換成實際的 GitHub Personal Access Token。
> 格式範例：`https://ghp_xxxxxxxxxxxx@github.com/ZephyrSu/claude-sync-data.git`

---

## 步驟 5：掃描本機對話

```bash
# 掃描 ~/.claude/projects/ 並建立本地索引
claudsync scan
```

---

## 步驟 6：設定專案路徑映射

Windows 和 macOS 的路徑格式不同，需要建立對應關係。

```bash
# 自動掃描並新增 macOS 上的專案
claudsync map auto

# 查看目前的映射
claudsync map list
```

對於每個 Windows 上也有的專案，補充 Windows 的資料夾名。
例如（請依實際情況修改）：
```bash
# --macos 是剛才 map auto 偵測到的 macOS 資料夾名
# --windows 是 Windows 上 C:\Users\ZEPHYR SU\.claude\projects\ 裡對應的資料夾名
claudsync map add \
  --alias "myproject" \
  --macos "-Users-username-Documents-myproject" \
  --windows "C--Users-ZEPHYR-SU-Documents-myproject"
```

---

## 步驟 7：執行第一次完整同步

```bash
claudsync sync
```

這會依序：掃描本機 → 從 Windows 拉取對話 → 推送 macOS 對話 → 更新索引

---

## 步驟 8：設定 MCP Server（讓 Claude Desktop 可搜尋對話）

編輯 Claude Desktop 的設定檔：

```bash
# 找到設定檔位置
ls ~/Library/Application\ Support/Claude/
# 如果有 claude_desktop_config.json 就編輯它，沒有就建立
```

在 `claude_desktop_config.json` 中加入：

```json
{
  "mcpServers": {
    "claudsync": {
      "command": "node",
      "args": ["PATH_TO_CLAUDSYNC/dist/mcp-server.js"]
    }
  }
}
```

> 用 `echo ~/claudsync/dist/mcp-server.js` 取得完整路徑，填入 args。
> 例如：`/Users/zephyr/claudsync/dist/mcp-server.js`

重啟 Claude Desktop 後，在對話中應可看到 claudsync 的 MCP 工具。

---

## 步驟 9：確認一切正常

```bash
# 查看同步狀態
claudsync status

# 測試搜尋
claudsync search "test"
```

---

## 日常使用

### 手動同步
```bash
claudsync sync
```

### 只推送本機新對話
```bash
claudsync push
```

### 只拉取其他裝置的對話
```bash
claudsync pull
```

### 搜尋對話
```bash
claudsync search "React hooks"
claudsync search "debug" --project myproject
```

---

## 常見問題

**Q: `claudsync` command not found**
A: 執行 `cd ~/claudsync && npm link`

**Q: git push 需要認證**
A: 使用 PAT token 方式的 repo URL，格式為
`https://<token>@github.com/<username>/<repo>.git`

**Q: 掃描到 0 個對話**
A: 確認 Claude Code 有對話記錄，執行 `ls ~/.claude/projects/` 看是否有資料夾

**Q: MCP 工具在 Claude Desktop 看不到**
A: 確認 dist/mcp-server.js 存在，且 claude_desktop_config.json 路徑正確，重啟 Claude Desktop

---

## 安裝完成後請回報

請告訴使用者：
1. `claudsync status` 的輸出結果
2. `claudsync map list` 的輸出結果
3. 是否成功從 Windows 同步到對話
