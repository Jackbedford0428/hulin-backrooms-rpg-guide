/**
 * 共用設定、公式產生器與欄號工具函式
 */

const HEADER_ROWS = 1; // 若表頭在第 2 列，請改成 2

// 動態產生公式（Levels: A=SortKey, B=Level, H=MaxSteps）
const buildLevelsSortKeyFormula = (row) =>
  `=IF(B${row}="", "", IFERROR(VALUE(REGEXEXTRACT(B${row}, "^Lv\\s*(-?\\d+(?:\\.\\d*)?)")), ""))`;
const buildEndingTypeLinkFormula = (colLetter, row, endingsGid) =>
  `=IF($B${row}="", "", IFNA(HYPERLINK("#gid=${endingsGid}&range=D" & MATCH(1, INDEX((Endings!$B:$B=$B${row})*(LEFT(Endings!$F:$F, LEN(${colLetter}$1))=${colLetter}$1),0), 0), "✓"), ""))`;
const buildCharExclusiveLinkFormula = (row, endingsGid) =>
  `=IF($B${row}="", "", IFNA(HYPERLINK("#gid=${endingsGid}&range=D" & MATCH(1, INDEX((Endings!$B:$B=$B${row})*(Endings!$G:$G<>""),0), 0), "✓"), ""))`;
const buildSortKeyFormula = (colLetter, row) =>
  `=IF($${colLetter}${row}="", "", XLOOKUP($${colLetter}${row}, Levels!$B$2:$B, Levels!$A$2:$A, ""))`;
const buildMaxStepsFormula = (row) =>
  `=IF($B${row}="", "", XLOOKUP($B${row}, Levels!$B$2:$B, Levels!$H$2:$H, ""))`;
const buildLevelLinkFormula = (colLetter, row, levelsGid) =>
  `=IF(${colLetter}${row}="", "", IFNA(HYPERLINK("#gid=${levelsGid}&range=B" & MATCH(${colLetter}${row}, Levels!$B:$B, 0), "➦")))`;

// 各分頁的欄位對照設定（供 onEdit 自動化邏輯與清空時還原公式／核取方塊使用）
const SHEET_CONFIG = {
  Levels: {
    sortKeyCol: col('A'),
    levelCol: col('B'), // 樓層名稱 Level
    verifiedCol: col('C'), // 實測校對 Verified
    countCol: col('D'),
    plusCol: col('E'),
    minusCol: col('F'),
    categoryCol: col('G'), // 分類 Category
    dangerCol: col('I'), // 危險度 Danger
    stabilityCol: col('J'), // 穩定度 Stability
    lastCol: col('S'), // 整列刪除重建的結尾欄（僅在涵蓋 A:S 全清空時觸發還原）
    checkboxCols: cols('C', 'E', 'F'), // 所有 checkbox 欄（Verified、+、-）
    // 排序碼公式欄：保留並還原
    levelsSortKeyCol: col('A'),
    // 結局連動超連結公式欄：保留並還原（L–Q 為結局種類、R 為角色專屬）
    endingTypeLinkCols: cols('L', 'M', 'N', 'O', 'P', 'Q'),
    charExclusiveLinkCol: col('R'),
  },
  Edges: {
    sortKeyCol: col('A'),
    levelCol: col('B'), // 起點 From
    toCol: col('E'), // 終點 To
    verifiedCol: col('G'), // 實測校對 Verified
    countCol: col('H'),
    plusCol: col('I'),
    minusCol: col('J'),
    maxStepsCol: col('K'), // 公式欄：保留並還原
    stageCol: col('L'), // 階段 Stage
    conditionCol: col('P'),
    outcomeCol: col('Q'),
    clearTriggerCols: cols('A', 'B'), // 清空時觸發整列自動清除的判斷欄
    checkboxCols: cols('G', 'I', 'J'), // 所有 checkbox 欄（Verified、+、-）
    // 排序碼公式欄：保留並還原
    sortKeyCols: [
      { col: col('A'), targetColLetter: 'B' },
      { col: col('D'), targetColLetter: 'E' },
    ],
    // 超連結公式欄：保留並還原
    linkCols: [
      { col: col('C'), targetColLetter: 'B' },
      { col: col('F'), targetColLetter: 'E' },
    ],
    // 排除 A & D欄 (SortKey)、C & F欄 (Cell link)、G欄 (checkbox: Verified)、I & J欄 (checkbox: +, -)、K欄 (MaxSteps 公式)
    clearCols: cols('B', 'E', 'H', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'),
  },
  Endings: {
    sortKeyCol: col('A'),
    levelCol: col('B'), // 樓層 Level
    verifiedCol: col('E'), // 實測校對 Verified
    countCol: col('H'),
    plusCol: col('I'),
    minusCol: col('J'),
    maxStepsCol: col('K'), // 公式欄：保留並還原
    stageCol: col('L'), // 階段 Stage
    conditionCol: col('P'),
    outcomeCol: col('Q'),
    clearTriggerCols: cols('A', 'B'), // 清空時觸發整列自動清除的判斷欄
    checkboxCols: cols('E', 'I', 'J'), // 所有 checkbox 欄（Verified、+、-）
    // 排序碼公式欄：保留並還原
    sortKeyCols: [{ col: col('A'), targetColLetter: 'B' }],
    // 超連結公式欄：保留並還原
    linkCols: [{ col: col('C'), targetColLetter: 'B' }],
    // 排除 A欄 (SortKey)、C欄 (Cell link)、E欄 (checkbox: Verified)、I & J欄 (checkbox: +, -)、K欄 (MaxSteps 公式)
    clearCols: cols('B', 'D', 'F', 'G', 'H', 'L', 'M', 'N', 'O', 'P', 'Q', 'R'),
  },
};

// =================================================
// 以下為欄號工具函式（使用 function 宣告以支援 Hoisting）
// =================================================

// 欄號與字母雙向轉換（支援 A–Z 與 AA、AB... 任意欄位）
function colToLetter(c) {
  let letter = '';
  while (c > 0) {
    const rem = (c - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    c = Math.floor((c - 1) / 26);
  }
  return letter;
}

function letterToCol(str) {
  let num = 0;
  const upper = str.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    num = num * 26 + (upper.charCodeAt(i) - 64);
  }
  return num;
}

// 簡寫工具，供 SHEET_CONFIG 直接以欄位字母設定
function col(letter) {
  return letterToCol(letter);
}

function cols(...letters) {
  return letters.map(letterToCol);
}

// 合併相鄰欄號，供批次 RangeList 使用
function groupContiguousCols(colNums) {
  const ranges = [];
  for (const c of colNums) {
    const last = ranges[ranges.length - 1];
    if (last && c === last[1] + 1) {
      last[1] = c;
    } else {
      ranges.push([c, c]);
    }
  }
  return ranges;
}
