/**
 * 公開唯讀 JSON API 端點（doGet）
 * 供前端或外部網頁依分頁名稱抓取路線、樓層與結局資料
 */

// 不想透過 API 公開出去的分頁
const EXCLUDED_SHEETS = [
  '更新日誌 Changelog',
  'AI 爬蟲摘要 Crawl Summary',
];

// 所有分頁都排除的純試算表 UI 欄位
const GLOBAL_EXCLUDED_COLUMNS = ['+', '-', '➦', '⎆', '增修建議 Revision', '刪除建議 Deletion'];

// 特定分頁額外排除的冗餘公式欄（保留 Levels 的排序碼給前端排序用）
const SHEET_EXCLUDED_COLUMNS = {
  Edges: ['排序碼 Key'],
  Endings: ['排序碼 Key'],
};

/**
 * 處理 HTTP GET 請求並回傳 JSON 資料
 * 支援 ?sheet=分頁名稱 只抓單一分頁；未帶參數時回傳所有未排除分頁
 * @param {Object} e Apps Script Web App 請求事件物件
 * @return {GoogleAppsScript.Content.TextOutput} JSON 格式回應
 */
function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const payload = {
    updatedAt: new Date().toISOString(),
    sheets: {},
  };

  ss.getSheets().forEach((sheet) => {
    const name = sheet.getName();
    if (EXCLUDED_SHEETS.includes(name)) return;

    const values = sheet.getDataRange().getValues();
    if (values.length < 2) {
      payload.sheets[name] = [];
      return;
    }

    const sheetExcluded = SHEET_EXCLUDED_COLUMNS[name] || [];
    const headerCount = {};

    // 正規化表頭、排除指定欄位，並防止未來若出現同名表頭時互相覆蓋
    const headers = values[0].map((h) => {
      const clean = String(h).replace(/\s+/g, ' ').trim();
      if (
        !clean ||
        GLOBAL_EXCLUDED_COLUMNS.includes(clean) ||
        sheetExcluded.includes(clean)
      ) {
        return '';
      }
      headerCount[clean] = (headerCount[clean] || 0) + 1;
      return headerCount[clean] > 1 ? `${clean}_${headerCount[clean]}` : clean;
    });

    const rows = values
      .slice(1)
      // 只檢查有保留的欄位，排除全空或僅剩未勾選 checkbox (false) 的空白列
      .filter((row) =>
        headers.some((header, idx) => {
          if (!header) return false;
          const cell = row[idx];
          return cell !== '' && cell !== null && cell !== false;
        })
      )
      .map((row) => {
        const obj = {};
        headers.forEach((header, idx) => {
          if (header) obj[header] = row[idx];
        });
        return obj;
      });

    payload.sheets[name] = rows;
  });

  // 支援 ?sheet=Edges 只抓單一分頁；不帶參數就回傳所有分頁
  const targetSheet = e && e.parameter && e.parameter.sheet;
  const result = targetSheet
    ? { updatedAt: payload.updatedAt, sheet: targetSheet, data: payload.sheets[targetSheet] || [] }
    : payload;

  return ContentService
    .createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}
