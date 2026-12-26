# 專案規則

## Google 試算表資料庫
- **連結與 Spreadsheet ID**：存放於本機的 `AGENTS.local.md`（該檔已列入 `.gitignore`，不納入版控）。
- **操作限制**：除非使用者明確要求修改，否則**僅供檢視（唯讀）**。請僅使用 `gsheets readonly` 指令讀取，不可執行任何 `gsheets mutate` 指令。
- **資料來源優先順序**：當使用者提到「那張表」、「試算表」、「資料庫」或分頁名稱（如 `Levels`、`Edges`、`Endings`、`Events` 等）時，先讀取 `AGENTS.local.md` 取得 Spreadsheet ID，再透過 `gsheets` CLI 查詢；不要改讀本機的 `*.xlsx`（除非使用者明確指定）。若找不到 `AGENTS.local.md`，再向使用者詢問連結。

## Git 指令慣例
- **「git 一下」**：當使用者說「git 一下」時，直接提供可複製執行的 `git add` + `git commit` 指令（依近期 commit 風格撰寫 Conventional Commits＋繁體中文訊息），不要自行代為執行 commit 或 push。
