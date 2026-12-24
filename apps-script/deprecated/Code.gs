const LOG_SHEET_NAME = '更新日誌 Changelog'; // 若分頁標籤叫 Changelog 請改這裡
const SCOPE_COL = 5; // 「影響範圍 / 分頁」所在欄號（E 欄 = 5）
const HEADER_ROWS = 1; // 若表頭在第 2 列，請改成 2

// 動態產生兩欄的 XLOOKUP 公式（Levels: A=SortKey, B=Level, E=MaxSteps）
const buildSortKeyFormula = (colLetter, row) =>
  `=IF($${colLetter}${row}="", "", XLOOKUP($${colLetter}${row}, Levels!$B$2:$B, Levels!$A$2:$A, ""))`;
const buildMaxStepsFormula = (row) =>
  `=IF($B${row}="", "", XLOOKUP($B${row}, Levels!$B$2:$B, Levels!$E$2:$E, ""))`;
const buildLevelLinkFormula = (colLetter, row, levelsGid) =>
  `=IF(${colLetter}${row}="", "", IFNA(HYPERLINK("#gid=${levelsGid}&range=B" & MATCH(${colLetter}${row}, Levels!$B:$B, 0), "➦")))`;

const SHEET_CONFIG = {
  Edges: {
    sortKeyCol: 1,
    levelCol: 2, // 起點 From
    toCol: 5,    // 終點 To
    verifiedCol: 7, // 實測校對 Verified (G 欄)
    countCol: 8,
    plusCol: 9,
    minusCol: 10,
    maxStepsCol: 11, // 公式欄：保留並還原
    stageCol: 12, // 階段 Stage (L 欄)
    conditionCol: 16,
    outcomeCol: 17,
    checkboxCols: [7, 9, 10], // 所有 checkbox 欄（Verified、+、-）
    // 排序碼公式欄：保留並還原
    sortKeyCols: [
      { col: 1, targetColLetter: 'B' },
      { col: 4, targetColLetter: 'E' },
    ],
    // 超連結公式欄：保留並還原
    linkCols: [
      { col: 3, targetColLetter: 'B' },
      { col: 6, targetColLetter: 'E' },
    ],
    // 排除 1 & 4 (SortKey)、3 & 6 (Cell link)、7 (checkbox: Verified)、9 & 10 (checkbox: +, -)、11 (MaxSteps 公式)
    clearCols: [2, 5, 8, 12, 13, 14, 15, 16, 17, 18],
  },
  Endings: {
    sortKeyCol: 1,
    levelCol: 2, // 樓層 Level
    verifiedCol: 5, // 實測校對 Verified (E 欄)
    countCol: 8,
    plusCol: 9,
    minusCol: 10,
    maxStepsCol: 11, // 公式欄：保留並還原
    stageCol: 12, // 階段 Stage (L 欄)
    conditionCol: 16,
    outcomeCol: 17,
    checkboxCols: [5, 9, 10], // 所有 checkbox 欄（Verified、+、-）
    // 排序碼公式欄：保留並還原
    sortKeyCols: [{ col: 1, targetColLetter: 'B' }],
    // 超連結公式欄：保留並還原
    linkCols: [{ col: 3, targetColLetter: 'B' }],
    // 排除 1 (SortKey)、3 (Cell link)、5 (checkbox: Verified)、9 & 10 (checkbox: +, -)、11 (MaxSteps 公式)
    clearCols: [2, 4, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18],
  },
};

// 欄號轉字母（適用 A–Z）與合併相鄰欄號，供批次 RangeList 使用
const colToLetter = (c) => String.fromCharCode(64 + c);
const groupContiguousCols = (cols) => {
  const ranges = [];
  for (const c of cols) {
    const last = ranges[ranges.length - 1];
    if (last && c === last[1] + 1) {
      last[1] = c;
    } else {
      ranges.push([c, c]);
    }
  }
  return ranges;
};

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

function onEdit(e) {
  if (!e || !e.range) return;

  const sheet = e.range.getSheet();
  const sheetName = sheet.getName();
  const cfg = SHEET_CONFIG[sheetName];
  if (!cfg) return; // 非設定表內的分頁（目前僅支援 Edges、Endings）就直接略過

  const numRows = e.range.getNumRows();
  const numCols = e.range.getNumColumns();
  const isSingleCell = numRows === 1 && numCols === 1;

  const startRow = Math.max(HEADER_ROWS + 1, e.range.getRow());
  const endRow = e.range.getRow() + numRows - 1;
  if (startRow > endRow) return;

  const startCol = e.range.getColumn();
  const endCol = startCol + numCols - 1;
  const rowCount = endRow - startRow + 1;

  // 若為單格輸入非空值（非清空／刪除），直接跳過 1. 與 1.5 的清空檢查
  const mightBeClear = !isSingleCell || e.value === undefined || e.value === '';

  if (mightBeClear) {
    // 1. 統一處理清空：只要編輯範圍有涵蓋 A 欄或 B 欄（支援單格、A2:A5、B4:B6、整列、多列）
    const touchesSortKey = startCol <= cfg.sortKeyCol && endCol >= cfg.sortKeyCol;
    const touchesLevel = startCol <= cfg.levelCol && endCol >= cfg.levelCol;

    if (touchesSortKey || touchesLevel) {
      const abValues = sheet.getRange(startRow, 1, rowCount, 2).getValues();
      const clearedRows = [];

      for (let i = 0; i < rowCount; i++) {
        const isACleared = touchesSortKey && abValues[i][0] === '';
        const isBCleared = touchesLevel && abValues[i][1] === '';
        if (isACleared || isBCleared) {
          clearedRows.push(startRow + i);
        }
      }

      if (clearedRows.length > 0) {
        const colSpans = groupContiguousCols(cfg.clearCols);
        const cbSpans = groupContiguousCols(cfg.checkboxCols);
        const isContiguous = clearedRows.length === rowCount;

        // 批次清空可清欄位（1 次 API）
        const clearA1List = [];
        if (isContiguous) {
          colSpans.forEach(([c1, c2]) => {
            clearA1List.push(`${colToLetter(c1)}${startRow}:${colToLetter(c2)}${endRow}`);
          });
        } else {
          clearedRows.forEach((r) => {
            colSpans.forEach(([c1, c2]) => {
              clearA1List.push(`${colToLetter(c1)}${r}:${colToLetter(c2)}${r}`);
            });
          });
        }
        sheet.getRangeList(clearA1List).clearContent();

        const levelsSheet = e.source.getSheetByName('Levels');
        const levelsGid = levelsSheet ? levelsSheet.getSheetId() : null;

        // 批次還原所有公式與重建 checkbox
        if (isContiguous) {
          cfg.sortKeyCols.forEach(({ col: skCol, targetColLetter }) => {
            sheet
              .getRange(startRow, skCol, rowCount, 1)
              .setFormulas(clearedRows.map((r) => [buildSortKeyFormula(targetColLetter, r)]));
          });
          sheet
            .getRange(startRow, cfg.maxStepsCol, rowCount, 1)
            .setFormulas(clearedRows.map((r) => [buildMaxStepsFormula(r)]));

          if (levelsGid !== null) {
            cfg.linkCols.forEach(({ col: linkCol, targetColLetter }) => {
              sheet
                .getRange(startRow, linkCol, rowCount, 1)
                .setFormulas(
                  clearedRows.map((r) => [buildLevelLinkFormula(targetColLetter, r, levelsGid)])
                );
            });
          }

          const cbA1List = cbSpans.map(
            ([c1, c2]) => `${colToLetter(c1)}${startRow}:${colToLetter(c2)}${endRow}`
          );
          sheet.getRangeList(cbA1List).insertCheckboxes().setValue(false);
        } else {
          const cbA1List = [];
          clearedRows.forEach((r) => {
            cfg.sortKeyCols.forEach(({ col: skCol, targetColLetter }) => {
              sheet.getRange(r, skCol).setFormula(buildSortKeyFormula(targetColLetter, r));
            });
            sheet.getRange(r, cfg.maxStepsCol).setFormula(buildMaxStepsFormula(r));
            if (levelsGid !== null) {
              cfg.linkCols.forEach(({ col: linkCol, targetColLetter }) => {
                sheet
                  .getRange(r, linkCol)
                  .setFormula(buildLevelLinkFormula(targetColLetter, r, levelsGid));
              });
            }
            cbSpans.forEach(([c1, c2]) => {
              cbA1List.push(`${colToLetter(c1)}${r}:${colToLetter(c2)}${r}`);
            });
          });
          sheet.getRangeList(cbA1List).insertCheckboxes().setValue(false);
        }

        return;
      }
    }

    // 1.5 若編輯範圍涵蓋任一 checkbox 欄（Verified、+、-），且被刪成空白 → 自動批次重建 checkbox
    const touchedCbCols = cfg.checkboxCols.filter((c) => c >= startCol && c <= endCol);

    if (touchedCbCols.length > 0) {
      const cbSpans = groupContiguousCols(touchedCbCols);
      const emptyCbA1List = [];

      cbSpans.forEach(([c1, c2]) => {
        const cbWidth = c2 - c1 + 1;
        const cbVals = sheet.getRange(startRow, c1, rowCount, cbWidth).getValues();

        for (let i = 0; i < rowCount; i++) {
          for (let j = 0; j < cbWidth; j++) {
            if (cbVals[i][j] === '') {
              emptyCbA1List.push(`${colToLetter(c1 + j)}${startRow + i}`);
            }
          }
        }
      });

      if (emptyCbA1List.length > 0) {
        sheet.getRangeList(emptyCbA1List).insertCheckboxes().setValue(false);
        return;
      }
    }
  }

  // 以下僅處理單格編輯（輸入樓層、點擊 +/- 等）
  if (!isSingleCell) return;

  const row = startRow;
  const col = startCol;

  // 2. 只在 Edges 驗證起點 (levelCol) 與終點 (toCol) 不可相等
  if (sheetName === 'Edges' && (col === cfg.levelCol || col === cfg.toCol)) {
    const vals = sheet
      .getRange(row, cfg.levelCol, 1, cfg.toCol - cfg.levelCol + 1)
      .getValues()[0];
    const fromVal = vals[0];
    const toVal = vals[vals.length - 1];
    if (fromVal !== '' && toVal !== '' && fromVal === toVal) {
      e.range.clearContent();
      e.source.toast('起點 (From) 與終點 (To) 不可以相同！', '輸入無效', 4);
      return;
    }
  }

  // 3. 點擊 plusCol (+)：次數 +1 並自動取消勾選
  if (col === cfg.plusCol && e.value === 'TRUE') {
    const countCell = sheet.getRange(row, cfg.countCol); // 次數
    const current = Number(countCell.getValue()) || 0;
    countCell.setValue(current + 1);
    e.range.setValue(false);
    return;
  }

  // 4. 點擊 minusCol (-)：次數 -1（最低為 0）並自動取消勾選
  if (col === cfg.minusCol && e.value === 'TRUE') {
    const countCell = sheet.getRange(row, cfg.countCol); // 次數
    const current = Number(countCell.getValue()) || 0;
    countCell.setValue(Math.max(0, current - 1));
    e.range.setValue(false);
    return;
  }

  // 5. 在 levelCol (起點 / 樓層) 選完樓層時，若為空則自動補預設值
  if (col === cfg.levelCol && e.value !== undefined && e.value !== '') {
    const rowSlice = sheet
      .getRange(row, cfg.countCol, 1, cfg.outcomeCol - cfg.countCol + 1)
      .getValues()[0];
    const getColVal = (c) => rowSlice[c - cfg.countCol];

    if (getColVal(cfg.countCol) === '') {
      sheet.getRange(row, cfg.countCol).setValue(0);
    }
    if (getColVal(cfg.stageCol) === '') {
      sheet.getRange(row, cfg.stageCol).setValue('途中');
    }

    const needCondition = getColVal(cfg.conditionCol) === '';
    const needOutcome = getColVal(cfg.outcomeCol) === '';
    if (needCondition && needOutcome) {
      sheet.getRange(row, cfg.conditionCol, 1, 2).setValues([['無', '必定']]);
    } else if (needCondition) {
      sheet.getRange(row, cfg.conditionCol).setValue('無');
    } else if (needOutcome) {
      sheet.getRange(row, cfg.outcomeCol).setValue('必定');
    }
  }
}
