/**
 * 自訂維護選單與手動執行工具
 */

const LOG_SHEET_NAME = '更新日誌 Changelog'; // 若分頁標籤叫 Changelog 請改這裡
const SCOPE_COL = 5; // 「影響範圍 / 分頁」所在欄號（E 欄 = 5）

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('維護工具')
    .addItem('同步樓層 Wiki 網址', 'syncLevelWikiUrls')
    .addItem('更新範圍選單', 'updateScopeDropdown')
    .addToUi();
}

/**
 * 抽取 Levels!B 欄儲存格內附帶的 Rich Text 超連結（或 HYPERLINK 公式網址），
 * 批次寫入 Levels!T 欄（Wiki URL），供 Edges／Endings 表頭陣列公式查表使用
 */
function syncLevelWikiUrls() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Levels');
  if (!sheet) {
    SpreadsheetApp.getUi().alert('找不到名為「Levels」的分頁。');
    return;
  }

  const cfg = SHEET_CONFIG.Levels;
  const startRow = HEADER_ROWS + 1;
  const lastRow = sheet.getLastRow();
  const urlCol = cfg.wikiUrlCol;

  // 若工作表欄數不足，自動補齊到 wikiUrlCol
  if (sheet.getMaxColumns() < urlCol) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), urlCol - sheet.getMaxColumns());
  }

  // 確保表頭標題存在
  const headerCell = sheet.getRange(1, urlCol);
  if (!headerCell.getValue()) {
    headerCell.setValue('Wiki URL');
  }

  if (lastRow < startRow) {
    ss.toast('Levels 分頁目前沒有資料列。', '維護工具', 3);
    return;
  }

  const numRows = lastRow - startRow + 1;
  const levelRange = sheet.getRange(startRow, cfg.levelCol, numRows, 1);
  const richTexts = levelRange.getRichTextValues();
  const formulas = levelRange.getFormulas();

  let syncedCount = 0;
  const urls = richTexts.map(([rt], i) => {
    let url = '';
    if (rt) {
      url = rt.getLinkUrl() || '';
      if (!url) {
        const runs = rt.getRuns();
        for (const run of runs) {
          const runUrl = run.getLinkUrl();
          if (runUrl) {
            url = runUrl;
            break;
          }
        }
      }
    }
    if (!url && formulas[i][0]) {
      const m = formulas[i][0].match(/HYPERLINK\(\s*"([^"]+)"/i);
      if (m) url = m[1];
    }
    if (url) syncedCount++;
    return [url];
  });

  sheet.getRange(startRow, urlCol, numRows, 1).setValues(urls);
  ss.toast(
    `已同步 ${syncedCount} 筆樓層 Wiki 網址到 ${colToLetter(urlCol)} 欄！`,
    '維護工具',
    4
  );
}

function updateScopeDropdown() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const logSheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!logSheet) {
    SpreadsheetApp.getUi().alert(`找不到名為「${LOG_SHEET_NAME}」的分頁。`);
    return;
  }

  const startRow = 2; // 假設第 1 列是表頭，資料從第 2 列開始
  const numRows = Math.max(1, logSheet.getMaxRows() - startRow + 1);

  // 抓取所有分頁名稱（排除更新日誌本身與指定分頁）
  const excludeSheets = [logSheet.getName(), 'AI 爬蟲摘要 Crawl Summary'];
  const sheetNames = ss
    .getSheets()
    .map((s) => s.getName())
    .filter((name) => !excludeSheets.includes(name));

  const options = [...sheetNames, 'Apps Script', '全域 / 多分頁'];

  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(options, true)
    .setAllowInvalid(true)
    .build();

  logSheet.getRange(startRow, SCOPE_COL, numRows, 1).setDataValidation(rule);
  SpreadsheetApp.getActive().toast('已更新「影響範圍」下拉選單！', '維護工具', 3);
}
