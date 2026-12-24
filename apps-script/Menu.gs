/**
 * 自訂維護選單與手動執行工具
 */

const LOG_SHEET_NAME = '更新日誌 Changelog'; // 若分頁標籤叫 Changelog 請改這裡
const SCOPE_COL = 5; // 「影響範圍 / 分頁」所在欄號（E 欄 = 5）

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('維護工具')
    .addItem('更新範圍選單', 'updateScopeDropdown')
    .addToUi();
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
