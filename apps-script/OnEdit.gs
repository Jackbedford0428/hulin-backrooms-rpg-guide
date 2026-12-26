/**
 * 即時編輯觸發器（onEdit）與各階段內部輔助函式
 *
 * 設計原則（配合第 1 列表頭陣列公式）：
 * 1. 絕不寫入任何公式欄（A/C/D/F/K/L:R），從根本避免 #REF! 與公式重算卡頓
 * 2. 精準寫入：只清有值的資料欄、只在 checkbox 被刪成空白時才重建 Data Validation
 * 3. 防 Undo 鬼打牆：若目標列本來就乾淨（或無實際需更動欄位），直接跳過不寫入
 * 4. 合併 RPC：+/- 單次寫回、Edges 驗證與補預設值共用單次讀取
 * （底線結尾的函式不會顯示於 Apps Script 上方的「執行」選單）
 */

function onEdit(e) {
  if (!e || !e.range) return;

  const sheet = e.range.getSheet();
  const sheetName = sheet.getName();
  const cfg = SHEET_CONFIG[sheetName];
  if (!cfg) return; // 非設定表內的分頁（僅處理 Levels、Edges、Endings）直接略過

  const numRows = e.range.getNumRows();
  const numCols = e.range.getNumColumns();
  const isSingleCell = numRows === 1 && numCols === 1;

  const startRow = Math.max(HEADER_ROWS + 1, e.range.getRow());
  const endRow = e.range.getRow() + numRows - 1;
  if (startRow > endRow) return;

  const startCol = e.range.getColumn();
  const endCol = startCol + numCols - 1;
  const ctx = {
    isSingleCell,
    startRow,
    endRow,
    startCol,
    endCol,
    rowCount: endRow - startRow + 1,
  };

  // 0. 快速路徑：單格點擊 +/- 核取方塊（2 次 RPC：1 讀 + 1 次 setValues 同時改數字與取消勾選）
  if (isSingleCell && e.value === 'TRUE') {
    if (handleCounterClick_(sheet, cfg, startRow, startCol)) return;
  }

  // 1. 若為明確的非空單格編輯（例如下拉選值、打字、取消勾選），跳過清空與補 checkbox 檢查
  const isExplicitNonEmptySingle = isSingleCell && e.value !== undefined && e.value !== '';

  if (!isExplicitNonEmptySingle) {
    // 1a. Edges／Endings：B 欄清空時，精準清除該列有值的資料欄並重置 checkbox
    if (cfg.clearOnLevelEmpty && touchesCol_(ctx, cfg.levelCol)) {
      if (handleClearedRows_(sheet, cfg, ctx)) return;
    }
    // 1b. 若任一 checkbox 欄被刪成空白 → 批次重建 checkbox
    if (repairEmptyCheckboxes_(sheet, cfg, ctx)) return;
  }

  // 2. 處理樓層輸入／起終點驗證與自動補預設值（支援單格與多列貼上／拖曳）
  const touchedLevel = touchesCol_(ctx, cfg.levelCol);
  const touchedTo = Boolean(cfg.toCol) && touchesCol_(ctx, cfg.toCol);
  if (!touchedLevel && !touchedTo) return;

  handleLevelAndEndpointEdits_(e, sheet, cfg, ctx, touchedLevel, touchedTo);
}

function touchesCol_(ctx, colNum) {
  return colNum >= ctx.startCol && colNum <= ctx.endCol;
}

// 0. 點擊 plusCol (+) 或 minusCol (-)：合併成 1 次讀取 + 1 次 setValues 原子寫回
function handleCounterClick_(sheet, cfg, row, colNum) {
  const isPlus = colNum === cfg.plusCol;
  const isMinus = colNum === cfg.minusCol;
  if (!isPlus && !isMinus) return false;

  const delta = isPlus ? 1 : -1;

  // 若 count、+、- 為緊鄰欄位，合併成 1 次 setValues 減少 RPC
  if (isPlus && cfg.plusCol === cfg.countCol + 1) {
    const count = Number(sheet.getRange(row, cfg.countCol).getValue()) || 0;
    sheet.getRange(row, cfg.countCol, 1, 2).setValues([[count + 1, false]]);
    return true;
  }
  if (isMinus && cfg.minusCol === cfg.countCol + 2) {
    const rowVals = sheet.getRange(row, cfg.countCol, 1, 2).getValues()[0];
    const count = Number(rowVals[0]) || 0;
    sheet.getRange(row, cfg.countCol, 1, 3).setValues([[Math.max(0, count - 1), rowVals[1], false]]);
    return true;
  }

  // 保底分支（若未來欄位不再相鄰）
  const countCell = sheet.getRange(row, cfg.countCol);
  const current = Number(countCell.getValue()) || 0;
  countCell.setValue(Math.max(0, current + delta));
  sheet.getRange(row, colNum).setValue(false);
  return true;
}

// 1a. 精準清空：只清真正有值的資料欄、只重置勾選中的 checkbox、只重建被刪空的 checkbox
//     若該列已完全乾淨（例如按 Undo 退回空列），則 0 寫入直接跳過，斬斷 Undo 鬼打牆
function handleClearedRows_(sheet, cfg, ctx) {
  const { startRow, rowCount } = ctx;
  const allTargetCols = [...(cfg.clearCols || []), ...(cfg.checkboxCols || [])];
  const minCol = Math.min(cfg.levelCol, ...allTargetCols);
  const maxCol = Math.max(cfg.levelCol, ...allTargetCols);

  const values = sheet.getRange(startRow, minCol, rowCount, maxCol - minCol + 1).getValues();
  const clearCols = cfg.clearCols || [];
  const cbCols = cfg.checkboxCols || [];

  const dirtyDataCells = [];
  const checkedCbCells = [];
  const deletedCbCells = [];
  let hasEmptyLevelRow = false;

  for (let i = 0; i < rowCount; i++) {
    const row = values[i];
    if (row[cfg.levelCol - minCol] !== '') continue;

    hasEmptyLevelRow = true;
    const absRow = startRow + i;

    for (const c of clearCols) {
      if (row[c - minCol] !== '') {
        dirtyDataCells.push([absRow, c]);
      }
    }

    for (const c of cbCols) {
      const v = row[c - minCol];
      if (v === '') {
        deletedCbCells.push([absRow, c]);
      } else if (v !== false) {
        checkedCbCells.push([absRow, c]);
      }
    }
  }

  // 若全部 B 欄都不是空的（例如貼上／拖曳了非空樓層），交回後續流程補預設值
  if (!hasEmptyLevelRow) return false;

  // 僅針對真正變動到的儲存格發送最少次數的批次寫入（絕不碰公式欄）
  if (dirtyDataCells.length > 0) {
    sheet.getRangeList(cellsToA1List(dirtyDataCells)).clearContent();
  }
  if (deletedCbCells.length > 0) {
    sheet.getRangeList(cellsToA1List(deletedCbCells)).insertCheckboxes().setValue(false);
  }
  if (checkedCbCells.length > 0) {
    sheet.getRangeList(cellsToA1List(checkedCbCells)).setValue(false);
  }

  // 若為單格刪除 B 欄，或整批都是清空，直接結束（即使 0 寫入也視為已處理清空）
  // 若為多列混合編輯（部分列有值、部分列被清空），交給後續流程補齊有值列的預設值
  return ctx.isSingleCell || values.every((row) => row[cfg.levelCol - minCol] === '');
}

// 1b. 若編輯範圍涵蓋任一 checkbox 欄且被刪成空白 → 批次重建並設為 false
function repairEmptyCheckboxes_(sheet, cfg, ctx) {
  const { startRow, startCol, endCol, rowCount } = ctx;
  const touchedCbCols = (cfg.checkboxCols || []).filter((c) => c >= startCol && c <= endCol);
  if (touchedCbCols.length === 0) return false;

  const minCb = Math.min(...touchedCbCols);
  const maxCb = Math.max(...touchedCbCols);
  const cbVals = sheet.getRange(startRow, minCb, rowCount, maxCb - minCb + 1).getValues();
  const emptyCbCells = [];

  for (let i = 0; i < rowCount; i++) {
    for (const c of touchedCbCols) {
      if (cbVals[i][c - minCb] === '') {
        emptyCbCells.push([startRow + i, c]);
      }
    }
  }

  if (emptyCbCells.length === 0) return false;

  sheet.getRangeList(cellsToA1List(emptyCbCells)).insertCheckboxes().setValue(false);
  return true;
}

// 2. 共用單次讀取：驗證 Edges 起終點不重複 + 為新填樓層的列補上空白預設值
function handleLevelAndEndpointEdits_(e, sheet, cfg, ctx, touchedLevel, touchedTo) {
  const { startRow, rowCount } = ctx;
  const defaultGroups = cfg.defaultGroups || [];

  // 計算一次讀取所需的最小欄範圍
  const neededCols = [];
  if (cfg.toCol && (touchedLevel || touchedTo)) {
    neededCols.push(cfg.levelCol, cfg.toCol);
  } else if (touchedLevel) {
    neededCols.push(cfg.levelCol);
  }
  if (touchedLevel) {
    for (const g of defaultGroups) {
      neededCols.push(g.startCol, g.startCol + g.values.length - 1);
    }
  }

  const minCol = Math.min(...neededCols);
  const maxCol = Math.max(...neededCols);
  const data = sheet.getRange(startRow, minCol, rowCount, maxCol - minCol + 1).getValues();

  // 2a. Edges 驗證：起點 (B) 與終點 (F) 不可相同
  const invalidRows = new Set();
  if (cfg.toCol && (touchedLevel || touchedTo)) {
    const clearInvalidCells = [];
    for (let i = 0; i < rowCount; i++) {
      const fromVal = data[i][cfg.levelCol - minCol];
      const toVal = data[i][cfg.toCol - minCol];
      if (fromVal !== '' && toVal !== '' && fromVal === toVal) {
        const absRow = startRow + i;
        invalidRows.add(absRow);
        // 清除本次編輯到的起點或終點欄
        if (touchedTo) clearInvalidCells.push([absRow, cfg.toCol]);
        else if (touchedLevel) clearInvalidCells.push([absRow, cfg.levelCol]);
      }
    }
    if (clearInvalidCells.length > 0) {
      sheet.getRangeList(cellsToA1List(clearInvalidCells)).clearContent();
      e.source.toast('起點 (From) 與終點 (To) 不可以相同！', '輸入無效', 4);
    }
  }

  // 2b. 若有編輯到 levelCol，替有效且有值的列批次補上空白預設值
  if (!touchedLevel || defaultGroups.length === 0) return;

  // 將所有需要填入的「相同預設值」集中，每個不同值只需 1 次 RangeList.setValue()
  // （例如 Levels 的 K、L 皆為 '普通'，可直接合併成同一批寫入！）
  const cellsByValue = new Map();

  for (let i = 0; i < rowCount; i++) {
    const absRow = startRow + i;
    if (invalidRows.has(absRow)) continue;
    if (data[i][cfg.levelCol - minCol] === '') continue;

    for (const group of defaultGroups) {
      for (let j = 0; j < group.values.length; j++) {
        const colNum = group.startCol + j;
        if (data[i][colNum - minCol] === '') {
          const val = group.values[j];
          if (!cellsByValue.has(val)) cellsByValue.set(val, []);
          cellsByValue.get(val).push([absRow, colNum]);
        }
      }
    }
  }

  // 特殊合併：若 Edges／Endings 單列同時需要填連續 3 欄預設值（檢定/條件、檢定範圍、結果分支），用 1 次 setValues 取代多次 setValue
  if (rowCount === 1) {
    const triGroup = defaultGroups.find((g) => g.values.length === 3);
    if (triGroup && data[0][cfg.levelCol - minCol] !== '' && !invalidRows.has(startRow)) {
      const baseCol = triGroup.startCol;
      const allEmpty =
        data[0][baseCol - minCol] === '' &&
        data[0][baseCol + 1 - minCol] === '' &&
        data[0][baseCol + 2 - minCol] === '';
      if (allEmpty) {
        sheet.getRange(startRow, baseCol, 1, 3).setValues([triGroup.values]);
        for (let j = 0; j < 3; j++) {
          const targetCol = baseCol + j;
          const val = triGroup.values[j];
          const list = cellsByValue.get(val);
          if (!list) continue;
          const filtered = list.filter(([r, c]) => !(r === startRow && c === targetCol));
          if (filtered.length > 0) cellsByValue.set(val, filtered);
          else cellsByValue.delete(val);
        }
      }
    }
  }

  for (const [val, cells] of cellsByValue.entries()) {
    sheet.getRangeList(cellsToA1List(cells)).setValue(val);
  }
}
