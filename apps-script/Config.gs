/**
 * 共用設定與欄號工具函式
 * （所有排序碼、滿進度、跳轉與 Wiki 超連結公式皆集中於第 1 列表頭陣列公式，Apps Script 不再覆寫公式欄）
 */

const HEADER_ROWS = 1; // 若表頭在第 2 列，請改成 2

// 各分頁的欄位對照設定（供 onEdit 與維護工具使用）
const SHEET_CONFIG = {
  Levels: {
    levelCol: col('B'), // 樓層名稱 Level（含 Fandom Wiki 超連結）
    countCol: col('E'),
    plusCol: col('F'),
    minusCol: col('G'),
    wikiUrlCol: col('U'), // 備註 (T) 右邊的純文字 Wiki URL 欄（可隱藏，由維護工具同步）
    checkboxCols: cols('C', 'D', 'F', 'G'), // 所有 checkbox 欄（Verified、Deletion、+、-）
    // 填完 B 欄樓層後，若為空則自動補預設值（依相鄰群組排列以減少寫入次數）
    defaultGroups: [
      { startCol: col('E'), values: [0] },
      { startCol: col('H'), values: ['一般'] },
      { startCol: col('J'), values: ['普通', '普通'] }, // J=危險度, K=穩定度
    ],
  },
  Edges: {
    levelCol: col('B'), // 起點 From（清空時觸發整列自動清除）
    toCol: col('F'), // 終點 To（不可與起點相同）
    countCol: col('K'),
    plusCol: col('L'),
    minusCol: col('M'),
    clearOnLevelEmpty: true, // 清空 B 欄時自動清除該列可清資料欄並重置 checkbox
    checkboxCols: cols('I', 'J', 'L', 'M'), // 所有 checkbox 欄（Verified、Deletion、+、-）
    // 僅列出純資料欄，完全避開表頭陣列公式欄（A、C、D、E、G、H、N）與 checkbox 欄（I、J、L、M）
    clearCols: cols('B', 'F', 'K', 'O', 'P', 'Q', 'R', 'S', 'T', 'U'),
    defaultGroups: [
      { startCol: col('K'), values: [0] },
      { startCol: col('O'), values: ['途中'] },
      { startCol: col('S'), values: ['無', '必定'] }, // S=檢定/條件, T=結果分支
    ],
  },
  Endings: {
    levelCol: col('B'), // 樓層 Level（清空時觸發整列自動清除）
    countCol: col('J'),
    plusCol: col('K'),
    minusCol: col('L'),
    clearOnLevelEmpty: true, // 清空 B 欄時自動清除該列可清資料欄並重置 checkbox
    checkboxCols: cols('F', 'G', 'K', 'L'), // 所有 checkbox 欄（Verified、Deletion、+、-）
    // 僅列出純資料欄，完全避開表頭陣列公式欄（A、C、D、M）與 checkbox 欄（F、G、K、L）
    clearCols: cols('B', 'E', 'H', 'I', 'J', 'N', 'O', 'P', 'Q', 'R', 'S', 'T'),
    defaultGroups: [
      { startCol: col('J'), values: [0] },
      { startCol: col('N'), values: ['途中'] },
      { startCol: col('R'), values: ['無', '必定'] }, // R=檢定/條件, S=結果分支
    ],
  },
};

// =================================================
// 以下為欄號與範圍工具函式（使用 function 宣告以支援 Hoisting）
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

// 合併相鄰整數（欄號或列號）成區間陣列 [[start, end], ...]
function groupContiguousNums(nums) {
  if (!nums || nums.length === 0) return [];
  const sorted = [...nums].sort((a, b) => a - b);
  const ranges = [];
  for (const n of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && n <= last[1] + 1) {
      if (n > last[1]) last[1] = n;
    } else {
      ranges.push([n, n]);
    }
  }
  return ranges;
}

// 將散落的 [row, col] 座標合併為最少數量的連續矩形 A1 陣列（大幅縮減 RangeList 大小）
function cellsToA1List(cells) {
  if (!cells || cells.length === 0) return [];

  // 1. 先依列分組，合併同列的連續欄位
  const byRow = new Map();
  for (const [r, c] of cells) {
    if (!byRow.has(r)) byRow.set(r, []);
    byRow.get(r).push(c);
  }

  // 2. 將相同欄區間 "c1:c2" 在連續列上合併成矩形
  const spanRows = new Map();
  for (const [r, colList] of byRow.entries()) {
    for (const [c1, c2] of groupContiguousNums(colList)) {
      const key = `${c1}:${c2}`;
      if (!spanRows.has(key)) spanRows.set(key, []);
      spanRows.get(key).push(r);
    }
  }

  const a1List = [];
  for (const [key, rowList] of spanRows.entries()) {
    const [c1, c2] = key.split(':').map(Number);
    const col1 = colToLetter(c1);
    const col2 = colToLetter(c2);
    for (const [r1, r2] of groupContiguousNums(rowList)) {
      a1List.push(r1 === r2 && c1 === c2 ? `${col1}${r1}` : `${col1}${r1}:${col2}${r2}`);
    }
  }
  return a1List;
}
