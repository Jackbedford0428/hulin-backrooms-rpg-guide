/**
 * 自訂維護選單與手動執行工具
 */

const LOG_SHEET_NAME = '更新日誌 Changelog'; // 若分頁標籤叫 Changelog 請改這裡
const SCOPE_COL = 5; // 「影響範圍 / 分頁」所在欄號（E 欄 = 5）

// 外部參考來源：角色專武收集表（供「同步專武／任務超連結」使用）
const SIG_SOURCE_SPREADSHEET_ID = '1wEWQtTxRurjMk5s8amWQpkbOUTBY6pk8WTxykSw9Rgk';
const SIG_ATLAS_SHEET_NAME = '專武圖鑑';
const SIG_QUEST_SHEET_NAME = '2專任務';

// 角色顯示名 → 專武收集表異名對照
const CHAR_SOURCE_ALIAS = {
  理查: '查理',
  '□□□': '口口口',
  無名特工: '口口口',
  'O₂': 'O2',
  lris: 'Iris',
  糸青: '系青',
  Tamtpd: 'Tmatpd',
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('維護工具')
    .addItem('同步樓層 Wiki 網址', 'syncLevelWikiUrls')
    .addItem('同步專武／任務超連結', 'syncCharacterSigLinks')
    .addItem('更新範圍選單', 'updateScopeDropdown')
    .addToUi();
}

/**
 * 抽取 Levels!B 欄儲存格內附帶的 Rich Text 超連結（或 HYPERLINK 公式網址），
 * 批次寫入 Levels!V 欄（Wiki URL），供 Edges／Endings 表頭陣列公式查表使用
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

/**
 * 讀取外部「角色專武收集表」的『專武圖鑑』與『2專任務』最新列號，
 * 批次重建 Characters 分頁的一專、二專、特專與二專任務 Rich Text 超連結
 */
function syncCharacterSigLinks() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Characters');
  if (!sheet) {
    ui.alert('找不到名為「Characters」的分頁。');
    return;
  }

  const cfg = SHEET_CONFIG.Characters;
  const startRow = HEADER_ROWS + 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) {
    ss.toast('Characters 分頁目前沒有資料列。', '維護工具', 3);
    return;
  }

  // 依第 1 列表頭動態定位欄號（避免增刪欄位後寫錯欄），找不到才退回 Config 設定
  const headerVals = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  const findColByHeader = (firstLine, fallbackCol) => {
    const idx = headerVals.findIndex((h) => String(h).split('\n')[0].trim() === firstLine);
    return idx >= 0 ? idx + 1 : fallbackCol;
  };
  const charCol = findColByHeader('角色名稱', cfg.levelCol);
  const sig1Col = findColByHeader('一專', cfg.sig1Col);
  const sig2Col = findColByHeader('二專', cfg.sig2Col);
  const sig2QuestCol = findColByHeader('二專任務', cfg.sig2QuestCol);
  const specialSigCol = findColByHeader('特殊專武', cfg.specialSigCol);

  let srcSs;
  try {
    srcSs = SpreadsheetApp.openById(SIG_SOURCE_SPREADSHEET_ID);
  } catch (err) {
    ui.alert(`無法開啟來源試算表（${SIG_SOURCE_SPREADSHEET_ID}）：\n${err.message}`);
    return;
  }

  const findSheetTrimmed = (targetName) =>
    srcSs.getSheets().find((s) => s.getName().trim() === targetName);

  const atlasSheet = findSheetTrimmed(SIG_ATLAS_SHEET_NAME);
  const questSheet = findSheetTrimmed(SIG_QUEST_SHEET_NAME);
  if (!atlasSheet || !questSheet) {
    ui.alert(`來源試算表缺少「${SIG_ATLAS_SHEET_NAME}」或「${SIG_QUEST_SHEET_NAME}」分頁。`);
    return;
  }

  const atlasGid = atlasSheet.getSheetId();
  const questGid = questSheet.getSheetId();
  const baseUrl = `https://docs.google.com/spreadsheets/d/${SIG_SOURCE_SPREADSHEET_ID}/edit`;
  const makeAtlasUrl = (rowNum) => `${baseUrl}?gid=${atlasGid}#gid=${atlasGid}&range=A${rowNum}:F${rowNum}`;
  const makeQuestUrl = (rowNum) => `${baseUrl}?gid=${questGid}#gid=${questGid}&range=A${rowNum}:I${rowNum}`;

  // 1. 讀取『專武圖鑑』A:C 建查表索引
  const atlasByCharKind = new Map();
  const atlasByItem = new Map();
  const atlasLastRow = atlasSheet.getLastRow();
  if (atlasLastRow >= 2) {
    const atlasVals = atlasSheet.getRange(2, 1, atlasLastRow - 1, 3).getDisplayValues();
    atlasVals.forEach(([chRaw, kindRaw, itemRaw], idx) => {
      const rowNum = idx + 2;
      const ch = chRaw.trim();
      const kind = kindRaw.trim();
      const item = itemRaw.trim();
      if (ch && kind && !atlasByCharKind.has(`${ch}|${kind}`)) {
        atlasByCharKind.set(`${ch}|${kind}`, rowNum);
      }
      if (item && !atlasByItem.has(item)) {
        atlasByItem.set(item, rowNum);
      }
    });
  }

  // 2. 讀取『2專任務』A:B 建查表索引
  const questByChar = new Map();
  const questByName = new Map();
  const questLastRow = questSheet.getLastRow();
  if (questLastRow >= 2) {
    const questVals = questSheet.getRange(2, 1, questLastRow - 1, 2).getDisplayValues();
    questVals.forEach(([chRaw, qRaw], idx) => {
      const rowNum = idx + 2;
      const ch = chRaw.trim();
      const q = qRaw.trim();
      if (ch && !questByChar.has(ch)) questByChar.set(ch, rowNum);
      if (q && !questByName.has(q)) questByName.set(q, rowNum);
    });
  }

  // 3. 讀取 Characters 相關欄位（1 次讀取 B..目標最右欄，只寫回 4 個超連結欄）
  const numRows = lastRow - startRow + 1;
  const minCol = charCol;
  const maxCol = Math.max(sig1Col, sig2Col, sig2QuestCol, specialSigCol);
  const vals = sheet.getRange(startRow, minCol, numRows, maxCol - minCol + 1).getDisplayValues();

  const buildCell = (text, url) => {
    const builder = SpreadsheetApp.newRichTextValue().setText(text);
    if (text && url) builder.setLinkUrl(url);
    return [builder.build()];
  };

  const sig1Rich = [];
  const sig2Rich = [];
  const questRich = [];
  const specialRich = [];
  let linkedCount = 0;
  let unmatchedCount = 0;

  const resolveLink = (text, rowNum, urlMaker) => {
    if (!text) return buildCell('', '');
    if (rowNum) {
      linkedCount++;
      return buildCell(text, urlMaker(rowNum));
    }
    unmatchedCount++;
    return buildCell(text, '');
  };

  for (let i = 0; i < numRows; i++) {
    const row = vals[i];
    const charName = row[charCol - minCol].trim();
    const srcName = CHAR_SOURCE_ALIAS[charName] || charName;

    const sig1 = row[sig1Col - minCol].trim();
    const sig2 = row[sig2Col - minCol].trim();
    const quest = row[sig2QuestCol - minCol].trim();
    const special = row[specialSigCol - minCol].trim();

    const sig1Row = sig1 ? (atlasByCharKind.get(`${srcName}|1專`) || atlasByItem.get(sig1)) : null;
    const sig2Row = sig2 ? (atlasByCharKind.get(`${srcName}|2專`) || atlasByItem.get(sig2)) : null;
    const questRow = quest ? (questByChar.get(srcName) || questByName.get(quest)) : null;
    const specialRow = special ? (atlasByCharKind.get(`${srcName}|特別`) || atlasByItem.get(special)) : null;

    sig1Rich.push(resolveLink(sig1, sig1Row, makeAtlasUrl));
    sig2Rich.push(resolveLink(sig2, sig2Row, makeAtlasUrl));
    questRich.push(resolveLink(quest, questRow, makeQuestUrl));
    specialRich.push(resolveLink(special, specialRow, makeAtlasUrl));
  }

  sheet.getRange(startRow, sig1Col, numRows, 1).setRichTextValues(sig1Rich);
  sheet.getRange(startRow, sig2Col, numRows, 1).setRichTextValues(sig2Rich);
  sheet.getRange(startRow, sig2QuestCol, numRows, 1).setRichTextValues(questRich);
  sheet.getRange(startRow, specialSigCol, numRows, 1).setRichTextValues(specialRich);

  ss.toast(
    `已同步專武／任務超連結（成功 ${linkedCount} 筆，未匹配 ${unmatchedCount} 筆）！`,
    '維護工具',
    5
  );
}
