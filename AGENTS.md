# 專案規則

## Google 試算表資料庫
- **連結與 Spreadsheet ID**：存放於本機的 `AGENTS.local.md`（該檔已列入 `.gitignore`，不納入版控）。
- **操作限制**：除非使用者明確要求修改，否則**僅供檢視（唯讀）**。請僅使用 `gsheets readonly` 指令讀取，不可執行任何 `gsheets mutate` 指令。
- **資料來源優先順序**：當使用者提到「那張表」、「試算表」、「資料庫」或分頁名稱（如 `Levels`、`Edges`、`Endings`、`Events` 等）時，先讀取 `AGENTS.local.md` 取得 Spreadsheet ID，再透過 `gsheets` CLI 查詢；不要改讀本機的 `*.xlsx`（除非使用者明確指定）。若找不到 `AGENTS.local.md`，再向使用者詢問連結。
- **表頭備註（Note）撰寫與調整**：
  - 當使用者要求提供或修改試算表欄位備註（Google Sheets 的「備註 Note」，非對話式「註解 Comment」）時，**必須先查看該分頁原本已有的備註內容**，不可只憑 Header 名稱憑空重寫或過度簡化。
  - 由於 `gsheets readonly read`／`inspect-cell` 不會回傳備註，請改用 `gsheets readonly export <SPREADSHEET_ID> <tmp>.xlsx --format xlsx` 匯出至暫存路徑（如 `/tmp` 或 scratch 目錄），解析 `xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/worksheets/_rels/sheet*.xml.rels` 與對應的 `xl/comments*.xml`（`.xlsx` 格式將 Note 存於 `comments*.xml`）讀取既有備註，讀完後刪除暫存檔（此為讀取線上試算表，勿改讀專案目錄下既有 `*.xlsx`）。
  - 因為新分頁常由既有分頁複製而來，複製後可能**原地修改了 Header 名稱**，因此需逐欄比對「目前欄位位置／Header 名稱／實際用途」與「原備註內容」，判斷哪些可沿用（保留原有細節與語氣）、哪些殘留舊分頁敘述而需調整、哪些需新寫。
  - **先提供、不直接修改**：無論使用者要求「提供」或「修改」備註，一律**先在對話中列出建議內容，不可直接修改試算表**；僅在使用者檢視確認無誤，並明確要求協助直接寫入後，才可執行修改指令。

## Git 指令慣例
- **「git 一下」**：當使用者說「git 一下」時，直接提供可複製執行的 `git add` + `git commit` 指令（依近期 commit 風格撰寫 Conventional Commits＋繁體中文訊息），不要自行代為執行 commit 或 push。
