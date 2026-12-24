/**
 * 即時編輯觸發器（onEdit）與各階段內部輔助函式
 * （底線結尾的函式不會顯示於 Apps Script 上方的「執行」選單）
 */

function onEdit(e) {
  if (!e || !e.range) return;

  const sheet = e.range.getSheet();
  const sheetName = sheet.getName();
  const cfg = SHEET_CONFIG[sheetName];
  if (!cfg) return; // 非設定表內的分頁（目前僅支援 Levels、Edges、Endings）就直接略過

  const numRows = e.range.getNumRows();
  const numCols = e.range.getNumColumns();
  const isSingleCell = numRows === 1 && numCols === 1;

  const startRow = Math.max(HEADER_ROWS + 1, e.range.getRow());
  const endRow = e.range.getRow() + numRows - 1;
  if (startRow > endRow) return;

  const startCol = e.range.getColumn();
  const endCol = startCol + numCols - 1;
  const ctx = {
    startRow,
    endRow,
    startCol,
    endCol,
    rowCount: endRow - startRow + 1,
  };

  // 若為單格輸入非空值（非清空／刪除），直接跳過 1. 與 1.5 的清空檢查
  const mightBeClear = !isSingleCell || e.value === undefined || e.value === '';

  if (mightBeClear) {
    if (handleClearedRows_(e, sheet, cfg, ctx)) return;
    if (repairEmptyCheckboxes_(sheet, cfg, ctx)) return;
  }

  // 以下僅處理單格編輯（輸入樓層、點擊 +/- 等）
  if (!isSingleCell) return;

  const editedRow = startRow;
  const editedCol = startCol;

  if (validateEdgesEndpoints_(e, sheet, sheetName, cfg, editedRow, editedCol)) return;
  if (handleCounterClick_(e, sheet, cfg, editedRow, editedCol)) return;
  fillLevelDefaults_(e, sheet, cfg, editedRow, editedCol);
}

// 1. 統一處理清空：依 clearTriggerCols 判斷（支援單格、多格、整列、多列）；未設定時改由整列刪除重建處理
function handleClearedRows_(e, sheet, cfg, ctx) {
  const triggerCols = cfg.clearTriggerCols || [];
  if (triggerCols.length === 0) {
    return cfg.levelsSortKeyCol ? handleLevelsRowRebuild_(e, sheet, cfg, ctx) : false;
  }

  const { startRow, endRow, startCol, endCol, rowCount } = ctx;
  const touchedTriggerCols = triggerCols.filter((c) => c >= startCol && c <= endCol);
  if (touchedTriggerCols.length === 0) return false;

  const minTriggerCol = Math.min(...touchedTriggerCols);
  const maxTriggerCol = Math.max(...touchedTriggerCols);
  const triggerValues = sheet
    .getRange(startRow, minTriggerCol, rowCount, maxTriggerCol - minTriggerCol + 1)
    .getValues();
  const clearedRows = [];

  for (let i = 0; i < rowCount; i++) {
    const isTriggered = touchedTriggerCols.some(
      (c) => triggerValues[i][c - minTriggerCol] === ''
    );
    if (isTriggered) {
      clearedRows.push(startRow + i);
    }
  }

  if (clearedRows.length === 0) return false;

  restoreClearedRowsBatch_(sheet, e.source, cfg, clearedRows);
  return true;
}

// 1-Levels. Levels 僅在整列刪除或 A:S 刪除時，批次還原公式（A、L:R）與重建 checkbox（C、E、F）
function handleLevelsRowRebuild_(e, sheet, cfg, { startRow, startCol, endCol, rowCount }) {
  if (startCol > cfg.sortKeyCol || endCol < cfg.lastCol) return false;

  const width = cfg.lastCol - cfg.sortKeyCol + 1;
  const rowValues = sheet.getRange(startRow, cfg.sortKeyCol, rowCount, width).getValues();
  const cbColSet = new Set(cfg.checkboxCols);
  const clearedRows = [];

  for (let i = 0; i < rowCount; i++) {
    const isRowEmpty = rowValues[i].every((val, j) => {
      const c = cfg.sortKeyCol + j;
      return cbColSet.has(c) ? val === '' || val === false : val === '';
    });
    if (isRowEmpty) {
      clearedRows.push(startRow + i);
    }
  }

  if (clearedRows.length === 0) return false;

  restoreClearedRowsBatch_(sheet, e.source, cfg, clearedRows);
  return true;
}

// 批次清空可清欄位、還原所有公式與重建 checkbox（合併成 1 次 insertCheckboxes + 每段連續列 1 次 setValues）
function restoreClearedRowsBatch_(sheet, spreadsheet, cfg, clearedRows) {
  const rowSpans = groupContiguousCols(clearedRows);
  const cbSpans = groupContiguousCols(cfg.checkboxCols || []);
  const lastCol =
    cfg.lastCol ||
    Math.max(
      ...(cfg.clearCols || []),
      ...(cfg.checkboxCols || []),
      cfg.maxStepsCol || 0
    );

  // 1. 一次批次重建 checkbox（依連續列 × 連續欄合併，避免碎片化）
  if (cbSpans.length > 0) {
    const cbA1List = [];
    rowSpans.forEach(([r1, r2]) => {
      cbSpans.forEach(([c1, c2]) => {
        cbA1List.push(`${colToLetter(c1)}${r1}:${colToLetter(c2)}${r2}`);
      });
    });
    sheet.getRangeList(cbA1List).insertCheckboxes();
  }

  // 2. 每段連續列僅用 1 次 setValues 同時清空資料欄、還原全部公式並將 checkbox 設為 false
  const isLevels = Boolean(cfg.levelsSortKeyCol);
  const targetSheet = spreadsheet.getSheetByName(isLevels ? 'Endings' : 'Levels');
  const targetGid = targetSheet ? targetSheet.getSheetId() : null;

  const buildRow = (r) => {
    const row = new Array(lastCol).fill('');
    (cfg.checkboxCols || []).forEach((c) => {
      row[c - 1] = false;
    });

    if (isLevels) {
      row[cfg.levelsSortKeyCol - 1] = buildLevelsSortKeyFormula(r);
      if (targetGid !== null) {
        (cfg.endingTypeLinkCols || []).forEach((c) => {
          row[c - 1] = buildEndingTypeLinkFormula(colToLetter(c), r, targetGid);
        });
        if (cfg.charExclusiveLinkCol) {
          row[cfg.charExclusiveLinkCol - 1] = buildCharExclusiveLinkFormula(r, targetGid);
        }
      }
    } else {
      (cfg.sortKeyCols || []).forEach(({ col: skCol, targetColLetter }) => {
        row[skCol - 1] = buildSortKeyFormula(targetColLetter, r);
      });
      if (cfg.maxStepsCol) {
        row[cfg.maxStepsCol - 1] = buildMaxStepsFormula(r);
      }
      if (targetGid !== null) {
        (cfg.linkCols || []).forEach(({ col: linkCol, targetColLetter }) => {
          row[linkCol - 1] = buildLevelLinkFormula(targetColLetter, r, targetGid);
        });
      }
    }

    return row;
  };

  rowSpans.forEach(([r1, r2]) => {
    const matrix = [];
    for (let r = r1; r <= r2; r++) {
      matrix.push(buildRow(r));
    }
    sheet.getRange(r1, 1, r2 - r1 + 1, lastCol).setValues(matrix);
  });
}

// 1.5 若編輯範圍涵蓋任一 checkbox 欄（Verified、+、-），且被刪成空白 → 自動批次重建 checkbox
function repairEmptyCheckboxes_(sheet, cfg, { startRow, startCol, endCol, rowCount }) {
  const touchedCbCols = cfg.checkboxCols.filter((c) => c >= startCol && c <= endCol);
  if (touchedCbCols.length === 0) return false;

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

  if (emptyCbA1List.length === 0) return false;

  sheet.getRangeList(emptyCbA1List).insertCheckboxes().setValue(false);
  return true;
}

// 2. 只在 Edges 驗證起點 (levelCol) 與終點 (toCol) 不可相等
function validateEdgesEndpoints_(e, sheet, sheetName, cfg, editedRow, editedCol) {
  if (sheetName !== 'Edges' || (editedCol !== cfg.levelCol && editedCol !== cfg.toCol)) {
    return false;
  }

  const vals = sheet
    .getRange(editedRow, cfg.levelCol, 1, cfg.toCol - cfg.levelCol + 1)
    .getValues()[0];
  const fromVal = vals[0];
  const toVal = vals[vals.length - 1];

  if (fromVal !== '' && toVal !== '' && fromVal === toVal) {
    e.range.clearContent();
    e.source.toast('起點 (From) 與終點 (To) 不可以相同！', '輸入無效', 4);
    return true;
  }

  return false;
}

// 3. & 4. 點擊 plusCol (+) 或 minusCol (-)：次數加減（最低為 0）並自動取消勾選
function handleCounterClick_(e, sheet, cfg, editedRow, editedCol) {
  if (e.value !== 'TRUE') return false;

  // 3. 點擊 plusCol (+)：次數 +1 並自動取消勾選
  if (editedCol === cfg.plusCol) {
    const countCell = sheet.getRange(editedRow, cfg.countCol); // 次數
    const current = Number(countCell.getValue()) || 0;
    countCell.setValue(current + 1);
    e.range.setValue(false);
    return true;
  }

  // 4. 點擊 minusCol (-)：次數 -1（最低為 0）並自動取消勾選
  if (editedCol === cfg.minusCol) {
    const countCell = sheet.getRange(editedRow, cfg.countCol); // 次數
    const current = Number(countCell.getValue()) || 0;
    countCell.setValue(Math.max(0, current - 1));
    e.range.setValue(false);
    return true;
  }

  return false;
}

// 5. 在 levelCol (起點 / 樓層) 選完樓層時，若為空則自動補預設值
function fillLevelDefaults_(e, sheet, cfg, editedRow, editedCol) {
  if (editedCol !== cfg.levelCol || e.value === undefined || e.value === '') return;

  const lastDefaultCol = cfg.levelsSortKeyCol ? cfg.stabilityCol : cfg.outcomeCol;
  const rowSlice = sheet
    .getRange(editedRow, cfg.countCol, 1, lastDefaultCol - cfg.countCol + 1)
    .getValues()[0];
  const getColVal = (c) => rowSlice[c - cfg.countCol];

  if (getColVal(cfg.countCol) === '') {
    sheet.getRange(editedRow, cfg.countCol).setValue(0);
  }

  if (cfg.levelsSortKeyCol) {
    // Levels：在 B 欄輸入樓層時，若為空則自動補預設值（D=0、G=一般、I=普通、J=普通）
    if (getColVal(cfg.categoryCol) === '') {
      sheet.getRange(editedRow, cfg.categoryCol).setValue('一般');
    }

    const needDanger = getColVal(cfg.dangerCol) === '';
    const needStability = getColVal(cfg.stabilityCol) === '';
    if (needDanger && needStability) {
      sheet.getRange(editedRow, cfg.dangerCol, 1, 2).setValues([['普通', '普通']]);
    } else if (needDanger) {
      sheet.getRange(editedRow, cfg.dangerCol).setValue('普通');
    } else if (needStability) {
      sheet.getRange(editedRow, cfg.stabilityCol).setValue('普通');
    }
  } else {
    // Edges／Endings：在 B 欄選完起點／樓層時，若為空則自動補預設值（H=0、L=途中、P=無、Q=必定）
    if (getColVal(cfg.stageCol) === '') {
      sheet.getRange(editedRow, cfg.stageCol).setValue('途中');
    }

    const needCondition = getColVal(cfg.conditionCol) === '';
    const needOutcome = getColVal(cfg.outcomeCol) === '';
    if (needCondition && needOutcome) {
      sheet.getRange(editedRow, cfg.conditionCol, 1, 2).setValues([['無', '必定']]);
    } else if (needCondition) {
      sheet.getRange(editedRow, cfg.conditionCol).setValue('無');
    } else if (needOutcome) {
      sheet.getRange(editedRow, cfg.outcomeCol).setValue('必定');
    }
  }
}
