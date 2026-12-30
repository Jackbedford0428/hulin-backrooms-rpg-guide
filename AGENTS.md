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

## 資料爬取與整理流程
- **爬取前必讀**：當使用者要求爬取、補齊或更新任一試算表分頁時，必須先依序讀取：
  1. `docs/scrape-sources.yaml` 與 `docs/scrape-sources.local.yaml`（以 `name` 覆蓋私人 `url`，並依 YAML 由上而下順序決定多來源合併優先權）。
  2. `docs/crawl-summary.md`（取得各「分頁 × 來源」進度、增量斷點 `checkpoint`、欄位對應與既有清洗／異名規則）。
  3. 目標分頁的線上表頭、公式欄（避免覆蓋表頭陣列公式）、資料驗證規則與既有實測資料（原表實測優先保留，不可覆蓋）。
- **三種爬取情境**：
  1. **新建分頁（首次爬取）**：抓取該分頁對應之所有來源，合併去重與標準化後寫入；多選欄一律以英文逗號加空白 `, ` 分隔，名稱對齊關聯主表，超連結以原生 Rich Text 套用。
  2. **舊分頁新增欄位（全量補欄）**：預設重爬該分頁對應來源以回填新欄；若使用者指定資訊僅見於特定來源，則依指示限縮來源。寫入時**僅寫入目標新欄，絕不動到任何其他既有欄位**。
  3. **增量更新**：依 `docs/crawl-summary.md` 該「分頁 × 來源」的 `last_crawled` 與 `checkpoint` 僅抓取斷點後之新增／異動資料；**除非使用者明確要求修改既有列，否則增量更新的查缺補漏一律以「新增列」處理**，不改動既有資料列。
- **爬取後收尾**：
  - 更新 `docs/crawl-summary.md`（第 1 節進度與斷點、第 2–3 節新增清洗／異名筆記、第 4 節補上本次日期摘要）；**不可**將 `last_crawled`／`checkpoint` 寫回 `docs/scrape-sources.yaml`。
  - 於試算表 `更新日誌 Changelog` 新增一筆紀錄（依既有表頭、版本／日期與語氣填寫本次爬取與整理摘要）。
  - 若有新增／調整多選欄，提醒使用者至 Google Sheets 網頁版勾選「允許複選」（API 不支援直接開啟）；表頭備註調整依上方備註規則先提供建議、確認後再寫入。

## 更新日誌 Changelog 慣例
- **「幫我 changelog」**：當使用者說「幫我 changelog」（通常指與 AI 討論後由使用者手動修改的內容）時，**先在對話中列出一條符合 `更新日誌 Changelog` 格式的建議紀錄**（日期、單日序號 Seq.、版本 / 里程碑、類型、影響範圍 / 分頁、更新者、內容），不要直接寫入試算表，並詢問是否需要協助代填。
- **更新者填寫規則**：使用者手動修改的更新，更新者一律填「`節拍`」；由 AI 執行爬取或寫入的更新則填「`Antigravity`」。

## Git 指令慣例
- **「git 一下」**：當使用者說「git 一下」時，直接提供可複製執行的 `git add` + `git commit` 指令（依近期 commit 風格撰寫 Conventional Commits＋繁體中文訊息），不要自行代為執行 commit 或 push。
