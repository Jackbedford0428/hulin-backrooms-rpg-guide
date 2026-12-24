(() => {
  'use strict';

  const API_URL =
    'https://script.google.com/macros/s/AKfycbwsncG_wwXCgikfOasOqVAwgXdcDciPLQ8XsFzhOqszOnRDmTGj2O7GeV0qLYph7ROhwQ/exec';

  const DEFAULT_WEIGHTS = {
    defaultSteps: 9,
    useStage: true,
    useDanger: true,
    useCondition: true,
    conditionPenalty: 6,
    useRandom: true,
    randomPenalty: 5,
    useFail: true,
    failPenalty: 3,
    danger: {
      '安全': 0,
      '偏安全': 1,
      '普通': 2,
      '偏危險': 4,
      '危險': 8,
      '極度危險': 16,
      '純陰間': 50,
    },
  };

  const DANGER_META = {
    '安全': { rank: 1, cls: 'danger-safe', dot: '#34d399', label: '安全' },
    '偏安全': { rank: 2, cls: 'danger-mostly-safe', dot: '#2dd4bf', label: '偏安全' },
    '普通': { rank: 3, cls: 'danger-normal', dot: '#94a3b8', label: '普通' },
    '偏危險': { rank: 4, cls: 'danger-caution', dot: '#fbbf24', label: '偏危險' },
    '危險': { rank: 5, cls: 'danger-danger', dot: '#fb923c', label: '危險' },
    '極度危險': { rank: 6, cls: 'danger-extreme', dot: '#f43f5e', label: '極度危險' },
    '純陰間': { rank: 7, cls: 'danger-hell', dot: '#e879f9', label: '純陰間' },
    '': { rank: 0, cls: 'danger-unknown', dot: '#6e788a', label: '未標註' },
  };

  const ENDING_TYPE_META = {
    '安頓結局': { cls: 'end-settle', short: '安頓' },
    '中立結局': { cls: 'end-neutral', short: '中立' },
    '壞結局': { cls: 'end-bad', short: '壞結局' },
    '迷失結局': { cls: 'end-lost', short: '迷失' },
    '隱藏／特殊': { cls: 'end-hidden', short: '隱藏／特殊' },
    '隱藏 / 特殊': { cls: 'end-hidden', short: '隱藏／特殊' },
    '其他': { cls: 'end-other', short: '其他' },
  };

  const LEVEL_ENDING_COLUMNS = [
    { key: '安頓', type: '安頓結局' },
    { key: '中立', type: '中立結局' },
    { key: '壞結局', type: '壞結局' },
    { key: '迷失', type: '迷失結局' },
    { key: '隱藏 / 特殊', type: '隱藏／特殊' },
    { key: '其他', type: '其他' },
  ];

  const MIN_K = 20;
  const MAX_K = 500;
  const MAX_ORDERED = 10;
  const MAX_UNORDERED = 8;

  // Application State
  const state = {
    db: null,
    activeTab: 'pathfinder',
    mode: 'hop', // 'hop' | 'cost' | 'compare'
    currentK: MIN_K,
    pageSize: 20,
    pages: { hop: 1, cost: 1 },
    startLevel: null, // string (level name)
    orderedWaypoints: [], // string[] (in strict relative order)
    unorderedWaypoints: [], // string[] (unique, any order)
    target: null, // null | { type: 'level', level: string } | { type: 'ending', endingId: string, level: string }
    targetFilter: 'all', // 'all' | 'level' | 'ending'
    filters: {
      excludeHell: true,
      excludeExtreme: false,
      excludeRandom: false,
      verifiedOnly: false,
      noRevisit: false,
    },
    weights: structuredClone(DEFAULT_WEIGHTS),
    lastResults: null,
    toastTimer: null,
  };

  function getKStep(pageSize = state.pageSize) {
    return Math.max(1, Math.floor(Number(pageSize)) || 20);
  }

  function getInitialK(pageSize = state.pageSize) {
    return Math.min(MAX_K, Math.max(MIN_K, getKStep(pageSize)));
  }

  function getNextK(curK, pageSize = state.pageSize) {
    const step = getKStep(pageSize);
    return Math.min(MAX_K, Math.floor(curK / step) * step + step);
  }

  function getCurrentK() {
    return state.currentK;
  }

  function hasValidSearchQuery() {
    return Boolean(
      state.startLevel &&
      (state.target || state.orderedWaypoints.length > 0 || state.unorderedWaypoints.length > 0)
    );
  }

  // DOM References
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ========================================================================
  // Utilities
  // ========================================================================

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanStr(val) {
    if (val === null || val === undefined) return '';
    return String(val).trim();
  }

  function parseBool(val) {
    if (val === true) return true;
    if (typeof val === 'string') {
      const s = val.trim().toLowerCase();
      return s === 'true' || s === '✓' || s === 'yes' || s === '1';
    }
    return false;
  }

  function parseNumberOrNull(val) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const n = Number(val.trim());
      if (Number.isFinite(n)) return n;
    }
    return null;
  }

  function getField(row, candidates) {
    for (const key of candidates) {
      if (Object.prototype.hasOwnProperty.call(row, key)) {
        return row[key];
      }
    }
    return '';
  }

  function getDangerMeta(danger) {
    return DANGER_META[danger] || DANGER_META[''];
  }

  function getEndingTypeMeta(type) {
    return ENDING_TYPE_META[type] || { cls: 'end-other', short: type || '結局' };
  }

  function hasCondition(cond) {
    const c = cleanStr(cond);
    return c !== '' && c !== '無' && c !== '无' && c !== '-' && c.toLowerCase() !== 'none';
  }

  function formatDateTime(iso) {
    if (!iso) return '未知時間';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  // ========================================================================
  // Data Normalization (Strictly joins by Level Name, sorts by Sort Key)
  // ========================================================================

  function normalizeDatabase(raw) {
    const sheets = raw && raw.sheets ? raw.sheets : {};
    const rawLevels = Array.isArray(sheets.Levels) ? sheets.Levels : [];
    const rawEdges = Array.isArray(sheets.Edges) ? sheets.Edges : [];
    const rawEndings = Array.isArray(sheets.Endings) ? sheets.Endings : [];

    // 1. Normalize Levels
    const levels = rawLevels
      .map((r, idx) => {
        const name = cleanStr(getField(r, ['樓層名稱 Level', '樓層名稱', 'Level']));
        if (!name) return null;
        const sortKeyNum = parseNumberOrNull(getField(r, ['排序碼 Key', '排序碼', 'Key']));
        const maxSteps = parseNumberOrNull(getField(r, ['滿進度 MaxSteps', '滿進度', 'MaxSteps']));
        const danger = cleanStr(getField(r, ['危險度 Danger', '危險度', 'Danger']));
        const endingFlags = [];
        for (const col of LEVEL_ENDING_COLUMNS) {
          if (cleanStr(r[col.key])) endingFlags.push(col.type);
        }
        return {
          idx,
          name,
          sortKey: sortKeyNum !== null ? sortKeyNum : 999999 + idx,
          sortKeyRaw: getField(r, ['排序碼 Key', '排序碼', 'Key']),
          verified: parseBool(getField(r, ['實測校對 Verified', '實測校對', 'Verified'])),
          category: cleanStr(getField(r, ['分類 Category', '分類', 'Category'])) || '一般',
          maxSteps,
          danger,
          isHell: danger === '純陰間',
          stability: cleanStr(getField(r, ['穩定度 Stability', '穩定度', 'Stability'])),
          entities: cleanStr(getField(r, ['實體狀況 Entities', '實體狀況', 'Entities'])),
          hasCharExclusiveFlag: Boolean(cleanStr(r['角色專屬'])),
          endingFlags,
          note: cleanStr(getField(r, ['備註 Note', '備註', 'Note'])),
          endings: [],
          outgoing: [],
          incoming: [],
        };
      })
      .filter(Boolean);

    // Sort by numeric sortKey ascending, tie-break by Level Name
    levels.sort((a, b) => {
      if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });

    const levelsByName = new Map();
    for (const lv of levels) {
      levelsByName.set(lv.name, lv);
    }

    // 2. Normalize Endings (Join by Level Name)
    const endings = rawEndings
      .map((r, idx) => {
        const level = cleanStr(getField(r, ['樓層 Level', '樓層名稱 Level', '樓層', 'Level']));
        const name = cleanStr(getField(r, ['結局名稱 Name', '結局名稱', 'Name'])) || '（未具名結局）';
        if (!level) return null;
        const ending = {
          id: `end_${idx}`,
          level,
          name,
          verified: parseBool(getField(r, ['實測校對 Verified', '實測校對', 'Verified'])),
          type: cleanStr(getField(r, ['結局種類 Type', '結局種類', 'Type'])) || '其他',
          character: cleanStr(getField(r, ['角色專屬 Character', '角色專屬', 'Character'])),
          count: cleanStr(getField(r, ['次數 Count', '次數', 'Count'])),
          maxSteps: parseNumberOrNull(getField(r, ['滿進度 MaxSteps', '滿進度', 'MaxSteps'])),
          stage: cleanStr(getField(r, ['階段 Stage', '階段', 'Stage'])),
          preChoice: cleanStr(getField(r, ['前置選項 Pre-Choice', '前置選項', 'Pre-Choice'])),
          event: cleanStr(getField(r, ['事件 Event', '事件', 'Event'])),
          choice: cleanStr(getField(r, ['選項 Choice', '選項', 'Choice'])),
          condition: cleanStr(getField(r, ['檢定 / 條件 Condition', '檢定/條件 Condition', 'Condition'])),
          outcome: cleanStr(getField(r, ['結果分支 Outcome', '結果分支', 'Outcome'])),
          note: cleanStr(getField(r, ['備註 Note', '備註', 'Note'])),
        };
        const lvObj = levelsByName.get(level);
        if (lvObj) lvObj.endings.push(ending);
        return ending;
      })
      .filter(Boolean);

    // Sort endings by their host level's sortKey, then ending name
    endings.sort((a, b) => {
      const la = levelsByName.get(a.level);
      const lb = levelsByName.get(b.level);
      const ka = la ? la.sortKey : 999999;
      const kb = lb ? lb.sortKey : 999999;
      if (ka !== kb) return ka - kb;
      if (a.level !== b.level) return a.level.localeCompare(b.level, 'zh-Hant');
      return a.name.localeCompare(b.name, 'zh-Hant');
    });

    const endingsById = new Map();
    for (const end of endings) {
      endingsById.set(end.id, end);
    }

    // 3. Normalize Edges (Join by Level Name)
    const edges = rawEdges
      .map((r, idx) => {
        const from = cleanStr(getField(r, ['起點 From', '起點', 'From']));
        const to = cleanStr(getField(r, ['終點 To', '終點', 'To']));
        if (!from || !to) return null;
        const edge = {
          id: `edge_${idx}`,
          from,
          to,
          toIsKnownLevel: levelsByName.has(to),
          verified: parseBool(getField(r, ['實測校對 Verified', '實測校對', 'Verified'])),
          count: cleanStr(getField(r, ['次數 Count', '次數', 'Count'])),
          maxSteps: parseNumberOrNull(getField(r, ['滿進度 MaxSteps', '滿進度', 'MaxSteps'])),
          stage: cleanStr(getField(r, ['階段 Stage', '階段', 'Stage'])),
          preChoice: cleanStr(getField(r, ['前置選項 Pre-Choice', '前置選項', 'Pre-Choice'])),
          event: cleanStr(getField(r, ['事件 Event', '事件', 'Event'])),
          choice: cleanStr(getField(r, ['選項 Choice', '選項', 'Choice'])),
          condition: cleanStr(getField(r, ['檢定 / 條件 Condition', '檢定/條件 Condition', 'Condition'])),
          outcome: cleanStr(getField(r, ['結果分支 Outcome', '結果分支', 'Outcome'])),
          note: cleanStr(getField(r, ['備註 Note', '備註', 'Note'])),
        };
        const fromLv = levelsByName.get(from);
        if (fromLv) fromLv.outgoing.push(edge);
        const toLv = levelsByName.get(to);
        if (toLv) toLv.incoming.push(edge);
        return edge;
      })
      .filter(Boolean);

    // 4. Future extensible sheets (Events, Quests, Equips, or any extra array sheet)
    const knownKeys = new Set(['Levels', 'Edges', 'Endings']);
    const extras = {};
    for (const [sheetName, rows] of Object.entries(sheets)) {
      if (!knownKeys.has(sheetName) && Array.isArray(rows)) {
        extras[sheetName] = rows;
      }
    }

    const hellCount = levels.filter((l) => l.isHell).length;

    return {
      updatedAt: raw.updatedAt || '',
      levels,
      levelsByName,
      edges,
      endings,
      endingsById,
      extras,
      hellCount,
    };
  }

  // ========================================================================
  // Cost Model & Yen's K-Shortest Simple Paths Algorithm
  // ========================================================================

  function formatNum(n) {
    const rounded = Math.round(n * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  }

  function evaluateEdgeCost(edge, fromLevel, toLevel, weights) {
    let rawSteps;
    let baseSource;
    if (fromLevel && fromLevel.maxSteps !== null) {
      rawSteps = fromLevel.maxSteps;
      baseSource = '樓層進度';
    } else if (edge.maxSteps !== null) {
      rawSteps = edge.maxSteps;
      baseSource = '邊資料進度';
    } else {
      rawSteps = weights.defaultSteps;
      baseSource = '預設進度';
    }

    let baseSteps = rawSteps;
    let stageApplied = '';
    if (weights.useStage && edge.stage === '途中') {
      baseSteps = (rawSteps + 1) / 2;
      stageApplied = '途中';
    } else if (edge.stage === '出口') {
      stageApplied = '出口';
    }

    let dangerPenalty = 0;
    if (weights.useDanger && toLevel) {
      const key = toLevel.danger && Object.prototype.hasOwnProperty.call(weights.danger, toLevel.danger)
        ? toLevel.danger
        : '普通';
      dangerPenalty = Number(weights.danger[key]) || 0;
    }

    const condPenalty =
      weights.useCondition && hasCondition(edge.condition)
        ? Number(weights.conditionPenalty) || 0
        : 0;

    let outcomePenalty = 0;
    if (edge.outcome === '隨機' && weights.useRandom) {
      outcomePenalty = Number(weights.randomPenalty) || 0;
    } else if ((edge.outcome === '失敗' || edge.outcome === '成功') && weights.useFail) {
      outcomePenalty = Number(weights.failPenalty) || 0;
    }

    const total = Math.round((baseSteps + dangerPenalty + condPenalty + outcomePenalty) * 100) / 100;
    return {
      total,
      rawSteps,
      baseSteps,
      baseSource,
      stageApplied,
      dangerPenalty,
      condPenalty,
      outcomePenalty,
    };
  }

  function buildSearchGraph(db, requiredNames, filters, weights) {
    const allowedNodes = new Set();
    for (const lv of db.levels) {
      if (filters.excludeHell && lv.isHell) continue;
      // Allow extreme danger if it is explicitly one of the user-selected stops
      if (filters.excludeExtreme && lv.danger === '極度危險' && !requiredNames.has(lv.name)) {
        continue;
      }
      allowedNodes.add(lv.name);
    }

    const adj = new Map();
    for (const name of allowedNodes) {
      adj.set(name, []);
    }

    for (const fromName of allowedNodes) {
      const fromLv = db.levelsByName.get(fromName);
      if (!fromLv) continue;
      const byTo = new Map();

      for (const edge of fromLv.outgoing) {
        if (edge.to === fromName) continue; // ignore self-loops
        if (!allowedNodes.has(edge.to)) continue;
        if (filters.excludeRandom && edge.outcome === '隨機') continue;
        if (filters.verifiedOnly && !edge.verified) continue;

        const toLv = db.levelsByName.get(edge.to);
        const costInfo = evaluateEdgeCost(edge, fromLv, toLv, weights);
        const scored = { edge, costInfo };

        if (!byTo.has(edge.to)) {
          byTo.set(edge.to, [scored]);
        } else {
          byTo.get(edge.to).push(scored);
        }
      }

      const neighbors = [];
      for (const [toName, candidates] of byTo.entries()) {
        candidates.sort((a, b) => {
          if (a.costInfo.total !== b.costInfo.total) return a.costInfo.total - b.costInfo.total;
          if (a.edge.verified !== b.edge.verified) return a.edge.verified ? -1 : 1;
          return a.edge.id.localeCompare(b.edge.id);
        });
        neighbors.push({
          from: fromName,
          to: toName,
          best: candidates[0],
          alternatives: candidates.slice(1),
          cost: candidates[0].costInfo.total,
        });
      }
      adj.set(fromName, neighbors);
    }

    return { allowedNodes, adj };
  }

  class MinHeap {
    constructor() {
      this.a = [];
    }
    get size() {
      return this.a.length;
    }
    push(x) {
      const a = this.a;
      a.push(x);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (a[p].f <= a[i].f) break;
        [a[p], a[i]] = [a[i], a[p]];
        i = p;
      }
    }
    pop() {
      const a = this.a;
      const top = a[0];
      const last = a.pop();
      if (a.length > 0) {
        a[0] = last;
        let i = 0;
        const n = a.length;
        while (true) {
          let s = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < n && a[l].f < a[s].f) s = l;
          if (r < n && a[r].f < a[s].f) s = r;
          if (s === i) break;
          [a[i], a[s]] = [a[s], a[i]];
          i = s;
        }
      }
      return top;
    }
  }

  function summarizePath(db, nodes, steps, orderedNames = [], unorderedNames = []) {
    let totalCost = 0;
    let maxDangerRank = 0;
    let maxDangerLabel = '安全';
    let hasCond = false;
    let hasRandom = false;
    let verifiedSteps = 0;

    for (const lvName of nodes) {
      const lv = db.levelsByName.get(lvName);
      if (!lv) continue;
      const dm = getDangerMeta(lv.danger);
      if (dm.rank > maxDangerRank) {
        maxDangerRank = dm.rank;
        maxDangerLabel = dm.label;
      }
    }

    for (const tr of steps) {
      totalCost += tr.cost;
      if (hasCondition(tr.best.edge.condition)) hasCond = true;
      if (tr.best.edge.outcome === '隨機') hasRandom = true;
      if (tr.best.edge.verified) verifiedSteps++;
    }
    totalCost = Math.round(totalCost * 100) / 100;

    // Annotate which node positions satisfy ordered / unordered milestones
    const milestones = new Array(nodes.length).fill(null);
    const unordSet = new Set(unorderedNames);
    const seenUnord = new Set();
    let ordPtr = 0;
    for (let i = 0; i < nodes.length; i++) {
      const name = nodes[i];
      const tags = [];
      while (ordPtr < orderedNames.length && orderedNames[ordPtr] === name) {
        tags.push({ type: 'ordered', label: `順${ordPtr + 1}` });
        ordPtr++;
      }
      if (unordSet.has(name) && !seenUnord.has(name)) {
        seenUnord.add(name);
        tags.push({ type: 'unordered', label: '必經' });
      }
      if (tags.length > 0) milestones[i] = tags;
    }

    return {
      nodes,
      steps,
      milestones,
      hops: steps.length,
      totalCost,
      maxDangerRank,
      maxDangerLabel,
      hasCond,
      hasRandom,
      verifiedSteps,
    };
  }

  function findKShortestPaths(
    db,
    startName,
    targetName,
    mode,
    K,
    filters,
    weights,
    orderedNames = [],
    unorderedNames = []
  ) {
    const limitK = Math.max(1, Math.min(MAX_K, Math.floor(Number(K)) || MIN_K));
    const hasTarget = Boolean(targetName);
    const cleanOrdered = orderedNames.filter((n) => db.levelsByName.has(n));
    const cleanUnordered = Array.from(new Set(unorderedNames.filter((n) => db.levelsByName.has(n))));

    const requiredNames = new Set([
      startName,
      ...(hasTarget ? [targetName] : []),
      ...cleanOrdered,
      ...cleanUnordered,
    ]);

    const { allowedNodes, adj } = buildSearchGraph(db, requiredNames, filters, weights);

    for (const req of requiredNames) {
      if (!allowedNodes.has(req)) return [];
    }

    const nodeList = Array.from(allowedNodes);
    const nodeIdx = new Map(nodeList.map((n, i) => [n, i]));
    const N = nodeList.length;

    const sIdx = nodeIdx.get(startName);
    const tIdx = hasTarget ? nodeIdx.get(targetName) : -1;
    const ordIds = cleanOrdered.map((n) => nodeIdx.get(n));
    const unordIds = cleanUnordered.map((n) => nodeIdx.get(n));
    const unordBit = new Map(unordIds.map((id, i) => [id, 1 << i]));

    const M = ordIds.length;
    const P = unordIds.length;
    const fullMask = (1 << P) - 1;
    const numMasks = 1 << P;
    const numOrd = M + 1;
    const strideOrd = numMasks;
    const strideNode = numOrd * numMasks;
    const totalStates = N * strideNode;

    const encode = (u, o, m) => u * strideNode + o * strideOrd + m;
    const advance = (u, o, m) => {
      let no = o;
      while (no < M && ordIds[no] === u) no++;
      const bit = unordBit.get(u) || 0;
      const nm = bit ? m | bit : m;
      return [no, nm];
    };

    // 0-hop check: start node already fulfills all milestones and target
    const [initO, initM] = advance(sIdx, 0, 0);
    if (initO === M && initM === fullMask && (!hasTarget || sIdx === tIdx)) {
      return [summarizePath(db, [startName], [], cleanOrdered, cleanUnordered)];
    }

    // Build indexed adjacency and reverse adjacency with exact edge weights
    const idxAdj = Array.from({ length: N }, () => []);
    const revAdj = Array.from({ length: N }, () => []);
    for (let u = 0; u < N; u++) {
      const neighbors = adj.get(nodeList[u]) || [];
      for (const tr of neighbors) {
        const v = nodeIdx.get(tr.to);
        if (v === undefined) continue;
        const w =
          mode === 'hop'
            ? 1 + tr.cost * 1e-6
            : Math.max(0.0001, tr.cost) + 1e-5;
        idxAdj[u].push({ to: v, w, tr });
        revAdj[v].push({ from: u, w });
      }
    }

    // Step 1: Exact Reverse Dijkstra in state space to compute h(state) -> goal
    const h = new Float64Array(totalStates);
    h.fill(Infinity);
    const pq = new MinHeap();

    if (hasTarget) {
      const gs = encode(tIdx, M, fullMask);
      h[gs] = 0;
      pq.push({ s: gs, f: 0 });
    } else {
      for (let u = 0; u < N; u++) {
        const gs = encode(u, M, fullMask);
        h[gs] = 0;
        pq.push({ s: gs, f: 0 });
      }
    }

    while (pq.size > 0) {
      const { s, f: d } = pq.pop();
      if (d > h[s]) continue;

      const v = Math.floor(s / strideNode);
      const rem = s - v * strideNode;
      const no = Math.floor(rem / strideOrd);
      const nm = rem - no * strideOrd;

      // Determine valid predecessor (o, m) pairs that advance into (no, nm) upon entering v
      const b = unordBit.get(v) || 0;
      let prevMs;
      if (b === 0) {
        prevMs = [nm];
      } else if (nm & b) {
        prevMs = [nm, nm & ~b];
      } else {
        continue; // Impossible to be at v without its unordered bit set
      }

      const prevOs = [];
      if (no === M || ordIds[no] !== v) prevOs.push(no);
      let po = no - 1;
      while (po >= 0 && ordIds[po] === v) {
        prevOs.push(po);
        po--;
      }
      if (prevOs.length === 0) continue;

      const revEdges = revAdj[v];
      for (let ei = 0; ei < revEdges.length; ei++) {
        const { from: u, w } = revEdges[ei];
        const nd = d + w;
        for (let oi = 0; oi < prevOs.length; oi++) {
          const o = prevOs[oi];
          for (let mi = 0; mi < prevMs.length; mi++) {
            const ps = encode(u, o, prevMs[mi]);
            if (nd < h[ps]) {
              h[ps] = nd;
              pq.push({ s: ps, f: nd });
            }
          }
        }
      }
    }

    const startState = encode(sIdx, initO, initM);
    if (!Number.isFinite(h[startState])) return [];

    // Step 2: Best-First A* K-Shortest Enumeration using exact admissible heuristic h
    const simpleNodesOnly = Boolean(filters.noRevisit) || (M === 0 && P === 0);
    const open = new MinHeap();
    open.push({ s: startState, tr: null, g: 0, f: h[startState], prev: null });

    const results = [];
    let pops = 0;
    const maxPops = Math.max(150000, limitK * 800);

    while (open.size > 0 && results.length < limitK && pops < maxPops) {
      const cur = open.pop();
      pops++;

      const s = cur.s;
      const u = Math.floor(s / strideNode);
      const rem = s - u * strideNode;
      const o = Math.floor(rem / strideOrd);
      const m = rem - o * strideOrd;

      if (o === M && m === fullMask && (!hasTarget || u === tIdx)) {
        const nodes = [];
        const steps = [];
        let p = cur;
        while (p) {
          nodes.push(nodeList[Math.floor(p.s / strideNode)]);
          if (p.tr) steps.push(p.tr);
          p = p.prev;
        }
        nodes.reverse();
        steps.reverse();
        results.push(summarizePath(db, nodes, steps, cleanOrdered, cleanUnordered));
        continue;
      }

      const edges = idxAdj[u];
      for (let i = 0; i < edges.length; i++) {
        const { to: v, w, tr } = edges[i];
        const [no, nm] = advance(v, o, m);
        const ns = encode(v, no, nm);
        const hv = h[ns];
        if (!Number.isFinite(hv)) continue;

        // Prevent cycles:
        // - Standard mode: strictly simple path (no repeated level)
        // - Waypoint mode: no repeated (level, ordIdx, mask) state (allows hub backtracking after hitting a waypoint)
        let dup = false;
        let p = cur;
        if (simpleNodesOnly) {
          while (p) {
            if (Math.floor(p.s / strideNode) === v) {
              dup = true;
              break;
            }
            p = p.prev;
          }
        } else {
          while (p) {
            if (p.s === ns) {
              dup = true;
              break;
            }
            p = p.prev;
          }
        }
        if (dup) continue;

        const ng = cur.g + w;
        open.push({ s: ns, tr, g: ng, f: ng + hv, prev: cur });
      }
    }

    return results;
  }

  // ========================================================================
  // Searchable Comboboxes (Start & Target)
  // ========================================================================

  function getVisibleLevels() {
    if (!state.db) return [];
    return state.db.levels.filter((lv) => !(state.filters.excludeHell && lv.isHell));
  }

  function getVisibleEndings() {
    if (!state.db) return [];
    return state.db.endings.filter((end) => {
      const lv = state.db.levelsByName.get(end.level);
      if (state.filters.excludeHell && lv && lv.isHell) return false;
      return true;
    });
  }

  function renderDangerBadgeHtml(danger) {
    const dm = getDangerMeta(danger);
    return `<span class="danger-tag ${dm.cls}">${escapeHtml(dm.label)}</span>`;
  }

  function renderEndingTypeBadgeHtml(type, extraText = '') {
    const em = getEndingTypeMeta(type);
    const label = extraText ? `${type} ${extraText}` : type;
    return `<span class="ending-tag ${em.cls}">${escapeHtml(label)}</span>`;
  }

  function renderOutcomeBadgeHtml(outcome) {
    if (!outcome) return '';
    let cls = 'badge-muted';
    if (outcome.includes('必定')) cls = 'outcome-必';
    else if (outcome.includes('隨機')) cls = 'outcome-隨';
    else if (outcome.includes('成功') || outcome.includes('成敗')) cls = 'outcome-成';
    else if (outcome.includes('失敗')) cls = 'outcome-失';
    return `<span class="badge ${cls}">${escapeHtml(outcome)}</span>`;
  }

  function setupCombobox({
    inputEl,
    dropdownEl,
    clearBtnEl,
    getItems,
    onSelect,
    onClear,
    ignoreOutsideSelector = null,
  }) {
    let currentItems = [];
    let highlightIdx = -1;
    const comboId = inputEl.closest('.combobox').id;

    function openDropdown(overrideQuery) {
      renderDropdown(overrideQuery !== undefined ? overrideQuery : inputEl.value);
      dropdownEl.hidden = false;
      inputEl.setAttribute('aria-expanded', 'true');
    }

    function closeDropdown() {
      dropdownEl.hidden = true;
      inputEl.setAttribute('aria-expanded', 'false');
      highlightIdx = -1;
    }

    function renderDropdown(query) {
      const q = cleanStr(query).toLowerCase();
      currentItems = getItems(q);
      highlightIdx = currentItems.length > 0 ? 0 : -1;

      if (currentItems.length === 0) {
        dropdownEl.innerHTML = `<div class="combo-empty">找不到符合「${escapeHtml(query)}」的項目</div>`;
        return;
      }

      const maxShow = 90;
      const sliced = currentItems.slice(0, maxShow);
      let html = '';
      let lastGroup = null;

      sliced.forEach((item, idx) => {
        if (item.group && item.group !== lastGroup) {
          lastGroup = item.group;
          html += `<div class="combo-group-label">${escapeHtml(item.group)}</div>`;
        }
        html += `
          <button type="button" class="combo-item${idx === 0 ? ' highlighted' : ''}" data-idx="${idx}" role="option">
            <div class="combo-item-main">
              <span class="combo-item-title">${escapeHtml(item.title)}</span>
              ${item.sub ? `<span class="combo-item-sub">${escapeHtml(item.sub)}</span>` : ''}
            </div>
            <div class="combo-item-tags">${item.tagsHtml || ''}</div>
          </button>
        `;
      });

      if (currentItems.length > maxShow) {
        html += `<div class="combo-empty">尚有 ${currentItems.length - maxShow} 筆結果，請輸入更精確的關鍵字…</div>`;
      }

      dropdownEl.innerHTML = html;
    }

    function updateHighlight(nextIdx) {
      const btns = dropdownEl.querySelectorAll('.combo-item');
      if (btns.length === 0) return;
      highlightIdx = Math.max(0, Math.min(nextIdx, btns.length - 1));
      btns.forEach((b, i) => b.classList.toggle('highlighted', i === highlightIdx));
      btns[highlightIdx].scrollIntoView({ block: 'nearest' });
    }

    inputEl.addEventListener('focus', () => {
      openDropdown();
    });

    inputEl.addEventListener('mousedown', () => {
      if (document.activeElement === inputEl && dropdownEl.hidden) {
        openDropdown();
      }
    });

    inputEl.addEventListener('click', () => {
      if (dropdownEl.hidden) {
        openDropdown();
      }
    });

    inputEl.addEventListener('input', () => {
      if (clearBtnEl) clearBtnEl.hidden = inputEl.value.length === 0;
      openDropdown();
    });

    inputEl.addEventListener('keydown', (e) => {
      if (dropdownEl.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        openDropdown();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        updateHighlight(highlightIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        updateHighlight(highlightIdx - 1);
      } else if (e.key === 'Enter') {
        if (!dropdownEl.hidden && highlightIdx >= 0 && currentItems[highlightIdx]) {
          e.preventDefault();
          onSelect(currentItems[highlightIdx]);
          closeDropdown();
        } else {
          runPathSearch();
        }
      } else if (e.key === 'Escape' || e.key === 'Tab') {
        closeDropdown();
      }
    });

    dropdownEl.addEventListener('mousedown', (e) => {
      const btn = e.target.closest('.combo-item');
      if (!btn) return;
      e.preventDefault();
      const idx = Number(btn.dataset.idx);
      if (currentItems[idx]) {
        onSelect(currentItems[idx]);
        closeDropdown();
      }
    });

    if (clearBtnEl) {
      clearBtnEl.addEventListener('click', () => {
        inputEl.value = '';
        clearBtnEl.hidden = true;
        if (onClear) onClear();
        inputEl.focus();
        openDropdown();
      });
    }

    document.addEventListener('mousedown', (e) => {
      const inCombo = e.target.closest(`#${comboId}`);
      const inIgnored = ignoreOutsideSelector && e.target.closest(ignoreOutsideSelector);
      if (!inCombo && !inIgnored) {
        closeDropdown();
      }
    });

    return { openDropdown, closeDropdown, renderDropdown };
  }

  function updateEndpointPills() {
    const startMeta = $('#start-selected-meta');
    const targetMeta = $('#target-selected-meta');
    const swapBtn = $('#btn-swap');

    if (state.startLevel && state.db.levelsByName.has(state.startLevel)) {
      const lv = state.db.levelsByName.get(state.startLevel);
      const endCount = lv.endings.length;
      startMeta.innerHTML = `
        <span class="endpoint-drag-pill start js-drag-item" draggable="true" data-drag-role="start" data-level="${escapeHtml(lv.name)}" title="可拖曳至終點／依序必經／任意必經"><span class="drag-grip" aria-hidden="true">⋮⋮</span>拖曳起點</span>
        ${renderDangerBadgeHtml(lv.danger)}
        <span class="badge badge-muted">滿進度 ${lv.maxSteps !== null ? lv.maxSteps : `預設 ${state.weights.defaultSteps}`}</span>
        ${lv.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
        ${endCount > 0 ? `<span class="badge badge-accent">含 ${endCount} 個結局</span>` : ''}
      `;
    } else {
      startMeta.innerHTML = '<span>請從清單選擇起點樓層（或從其他欄位拖曳過來）</span>';
    }

    if (state.target) {
      if (state.target.type === 'level') {
        const lv = state.db.levelsByName.get(state.target.level);
        if (lv) {
          targetMeta.innerHTML = `
            <span class="endpoint-drag-pill target js-drag-item" draggable="true" data-drag-role="target" data-level="${escapeHtml(lv.name)}" title="可拖曳至起點／依序必經／任意必經"><span class="drag-grip" aria-hidden="true">⋮⋮</span>拖曳終點</span>
            ${renderDangerBadgeHtml(lv.danger)}
            <span class="badge badge-muted">滿進度 ${lv.maxSteps !== null ? lv.maxSteps : `預設 ${state.weights.defaultSteps}`}</span>
            ${lv.endings.length > 0 ? `<span class="badge badge-accent">含 ${lv.endings.length} 個結局</span>` : ''}
          `;
        }
      } else if (state.target.type === 'ending') {
        const end = state.db.endingsById.get(state.target.endingId);
        if (end) {
          targetMeta.innerHTML = `
            <span class="endpoint-drag-pill target js-drag-item" draggable="true" data-drag-role="target" data-level="${escapeHtml(end.level)}" title="可拖曳所屬樓層至依序必經／任意必經"><span class="drag-grip" aria-hidden="true">⋮⋮</span>拖曳結局樓層</span>
            ${renderEndingTypeBadgeHtml(end.type)}
            <span class="badge badge-muted">位於 ${escapeHtml(end.level)}</span>
            ${end.character ? `<span class="badge badge-special">角色：${escapeHtml(end.character)}</span>` : ''}
          `;
        }
      }
    } else {
      targetMeta.innerHTML = '<span>選填：可留空，或直接把下方必經標籤拖曳到此處設為終點</span>';
    }

    swapBtn.disabled = !(state.startLevel && state.target && state.target.type === 'level');
    updateClearButtonsState();
  }

  function updateClearButtonsState() {
    const btnRevOrd = $('#btn-reverse-ordered');
    const btnOrd = $('#btn-clear-ordered');
    const btnUnord = $('#btn-clear-unordered');
    const btnAll = $('#btn-clear-all');
    if (btnRevOrd) btnRevOrd.disabled = state.orderedWaypoints.length < 2;
    if (btnOrd) btnOrd.disabled = state.orderedWaypoints.length === 0;
    if (btnUnord) btnUnord.disabled = state.unorderedWaypoints.length === 0;
    if (btnAll) {
      btnAll.disabled =
        !state.target &&
        state.orderedWaypoints.length === 0 &&
        state.unorderedWaypoints.length === 0;
    }
  }

  function resetResultsToEmptyHero() {
    state.lastResults = null;
    state.currentK = getInitialK();
    state.pages = { hop: 1, cost: 1 };
    const container = $('#results-container');
    if (container) {
      container.innerHTML = `
        <div class="empty-hero">
          <div class="empty-hero-icon" aria-hidden="true">⌘</div>
          <h3>選擇起點與目標以計算最佳後室路線</h3>
          <p>支援查詢至任意樓層或特定結局。點擊路徑中的任意樓層節點可展開該層詳情與收錄結局。</p>
          <div class="quick-examples" id="quick-examples"></div>
        </div>
      `;
      renderQuickExamples();
    }
    syncUrlParams();
  }

  function renderWaypointChips() {
    const ordEl = $('#ordered-chips');
    const unordEl = $('#unordered-chips');

    if (state.orderedWaypoints.length === 0) {
      ordEl.innerHTML = '';
    } else {
      ordEl.innerHTML = state.orderedWaypoints
        .map(
          (lvName, i) => `
        <span class="waypoint-chip ordered js-drag-item" draggable="true" data-drag-role="ordered" data-idx="${i}" data-level="${escapeHtml(lvName)}" title="可拖曳調整順序，或拖拉至終點／起點／任意必經">
          <span class="drag-grip" aria-hidden="true">⋮⋮</span>
          <span class="waypoint-order-num">${i + 1}</span>
          <span>${escapeHtml(lvName)}</span>
          <button type="button" class="chip-act-btn js-ord-move" data-idx="${i}" data-dir="-1" title="往前移" ${i === 0 ? 'disabled' : ''}>⬅</button>
          <button type="button" class="chip-act-btn js-ord-move" data-idx="${i}" data-dir="1" title="往後移" ${i === state.orderedWaypoints.length - 1 ? 'disabled' : ''}>⮕</button>
          <button type="button" class="chip-act-btn js-ord-del" data-idx="${i}" title="移除">&times;</button>
        </span>`
        )
        .join('');
    }

    if (state.unorderedWaypoints.length === 0) {
      unordEl.innerHTML = '';
    } else {
      unordEl.innerHTML = state.unorderedWaypoints
        .map(
          (lvName, i) => `
        <span class="waypoint-chip unordered js-drag-item" draggable="true" data-drag-role="unordered" data-idx="${i}" data-level="${escapeHtml(lvName)}" title="可拖曳至終點／起點／依序必經">
          <span class="drag-grip" aria-hidden="true">⋮⋮</span>
          <span class="waypoint-star">★</span>
          <span>${escapeHtml(lvName)}</span>
          <button type="button" class="chip-act-btn js-unord-del" data-idx="${i}" title="移除">&times;</button>
        </span>`
        )
        .join('');
    }
    updateClearButtonsState();
  }

  function removeFromWaypoints(levelName) {
    let removed = false;
    const oi = state.orderedWaypoints.indexOf(levelName);
    if (oi !== -1) {
      state.orderedWaypoints.splice(oi, 1);
      removed = true;
    }
    const ui = state.unorderedWaypoints.indexOf(levelName);
    if (ui !== -1) {
      state.unorderedWaypoints.splice(ui, 1);
      removed = true;
    }
    if (removed) renderWaypointChips();
    return removed;
  }

  function addOrderedWaypoint(levelName) {
    if (levelName === state.startLevel) {
      showToast(`「${levelName}」已是出發樓層（起點），不須重複加入`);
      return false;
    }
    if (state.target && state.target.level === levelName) {
      showToast(`「${levelName}」已是最終目標樓層，不須重複加入`);
      return false;
    }
    if (state.orderedWaypoints.includes(levelName)) {
      showToast(`「${levelName}」已在依序必經清單中`);
      return false;
    }
    if (state.unorderedWaypoints.includes(levelName)) {
      showToast(`「${levelName}」已在任意必經清單中，請先移除再改放依序必經`);
      return false;
    }
    if (state.orderedWaypoints.length >= MAX_ORDERED) {
      showToast(`依序必經樓層最多可設定 ${MAX_ORDERED} 個`);
      return false;
    }
    state.orderedWaypoints.push(levelName);
    renderWaypointChips();
    if (hasValidSearchQuery()) runPathSearch();
    return true;
  }

  function addUnorderedWaypoint(levelName) {
    if (levelName === state.startLevel) {
      showToast(`「${levelName}」已是出發樓層（起點），不須重複加入`);
      return false;
    }
    if (state.target && state.target.level === levelName) {
      showToast(`「${levelName}」已是最終目標樓層，不須重複加入`);
      return false;
    }
    if (state.orderedWaypoints.includes(levelName)) {
      showToast(`「${levelName}」已在依序必經清單中，請先移除再改放任意必經`);
      return false;
    }
    if (state.unorderedWaypoints.includes(levelName)) {
      showToast(`「${levelName}」已在任意必經清單中`);
      return false;
    }
    if (state.unorderedWaypoints.length >= MAX_UNORDERED) {
      showToast(`任意必經樓層最多可設定 ${MAX_UNORDERED} 個`);
      return false;
    }
    state.unorderedWaypoints.push(levelName);
    renderWaypointChips();
    if (hasValidSearchQuery()) runPathSearch();
    return true;
  }

  function setStartLevel(levelName, silent = false) {
    state.startLevel = levelName;
    const input = $('#start-input');
    input.value = levelName || '';
    $('#start-clear').hidden = !levelName;

    if (levelName) {
      const removedWp = removeFromWaypoints(levelName);
      let clearedTarget = false;
      if (state.target && state.target.type === 'level' && state.target.level === levelName) {
        state.target = null;
        $('#target-input').value = '';
        $('#target-clear').hidden = true;
        clearedTarget = true;
      }
      if (!silent && (removedWp || clearedTarget)) {
        const notes = [];
        if (removedWp) notes.push('必經清單');
        if (clearedTarget) notes.push('最終目標');
        showToast(`已設為出發樓層，並移除重複的${notes.join('與')}`);
      }
    }
    updateEndpointPills();
    return true;
  }

  function setTargetLevel(levelName, silent = false) {
    if (levelName && levelName === state.startLevel) {
      if (!silent) showToast(`「${levelName}」已是出發樓層（起點），終點不可重複`);
      // Restore previous target display in input
      if (state.target) {
        if (state.target.type === 'level') $('#target-input').value = state.target.level;
        else {
          const end = state.db.endingsById.get(state.target.endingId);
          $('#target-input').value = end ? `[${end.type}] ${end.name}（${end.level}）` : '';
        }
      } else {
        $('#target-input').value = '';
        $('#target-clear').hidden = true;
      }
      return false;
    }
    state.target = levelName ? { type: 'level', level: levelName } : null;
    const input = $('#target-input');
    input.value = levelName || '';
    $('#target-clear').hidden = !levelName;
    if (levelName) {
      const removedWp = removeFromWaypoints(levelName);
      if (!silent && removedWp) {
        showToast(`已設為最終目標，並從必經清單移除重複的「${levelName}」`);
      }
    }
    updateEndpointPills();
    return true;
  }

  function setTargetEnding(endingId, silent = false) {
    const end = state.db.endingsById.get(endingId);
    if (!end) return false;
    state.target = { type: 'ending', endingId: end.id, level: end.level };
    const input = $('#target-input');
    input.value = `[${end.type}] ${end.name}（${end.level}）`;
    $('#target-clear').hidden = false;
    const removedWp = removeFromWaypoints(end.level);
    if (!silent && removedWp) {
      showToast(`已設為目標結局，並從必經清單移除重複樓層「${end.level}」`);
    }
    updateEndpointPills();
    return true;
  }

  // ========================================================================
  // Rendering: Pathfinding Results
  // ========================================================================

  function getLevelEndingSummaryBadges(lv) {
    const counts = new Map();
    for (const end of lv.endings) {
      counts.set(end.type, (counts.get(end.type) || 0) + 1);
    }
    // Fallback to Levels sheet checkmarks if any ending type isn't in Endings sheet
    for (const type of lv.endingFlags) {
      if (!counts.has(type)) counts.set(type, 1);
    }
    if (counts.size === 0) return '';
    return Array.from(counts.entries())
      .map(([type, cnt]) => renderEndingTypeBadgeHtml(type, cnt > 1 ? `×${cnt}` : ''))
      .join('');
  }

  function renderLevelNodeHtml(lvName, idx, totalNodes, milestoneTags = null) {
    const lv = state.db.levelsByName.get(lvName);
    if (!lv) {
      return `<div class="level-node"><div class="level-node-trigger"><span>${escapeHtml(lvName)}</span></div></div>`;
    }
    const isStart = idx === 0;
    const isEnd = idx === totalNodes - 1;
    const primaryTag = milestoneTags && milestoneTags.length > 0 ? milestoneTags[0] : null;
    let indexCls = '';
    let indexLabel = String(idx);
    if (isStart) {
      indexCls = 'is-start';
      indexLabel = '起';
    } else if (isEnd) {
      indexCls = 'is-end';
      indexLabel = '終';
    } else if (primaryTag) {
      indexCls = primaryTag.type === 'ordered' ? 'is-ordered' : 'is-unordered';
      indexLabel = primaryTag.type === 'ordered' ? primaryTag.label.replace('順', '') : '★';
    }
    const milestoneBadgesHtml = milestoneTags
      ? milestoneTags
        .map((t) => `<span class="milestone-tag ${t.type}">${escapeHtml(t.label)}</span>`)
        .join('')
      : '';
    const endingBadges = getLevelEndingSummaryBadges(lv);

    const endingsDetailHtml =
      lv.endings.length > 0
        ? `
        <div class="level-endings-section">
          <p class="level-endings-title">此樓層收錄結局（${lv.endings.length}）</p>
          <div class="mini-ending-list">
            ${lv.endings
          .map(
            (end) => `
              <div class="mini-ending-item">
                <div class="mini-ending-head">
                  <span class="mini-ending-name">${escapeHtml(end.name)}</span>
                  <div class="step-badges">
                    ${renderEndingTypeBadgeHtml(end.type)}
                    ${end.character ? `<span class="badge badge-special">${escapeHtml(end.character)}</span>` : ''}
                    ${end.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
                    ${end.stage ? `<span class="badge badge-muted">${escapeHtml(end.stage)}</span>` : ''}
                    ${renderOutcomeBadgeHtml(end.outcome)}
                  </div>
                </div>
                <div class="step-details-list">
                  ${end.preChoice ? `<div class="step-row"><span class="step-row-k">前置選項</span><span class="step-row-v">${escapeHtml(end.preChoice)}</span></div>` : ''}
                  ${end.event ? `<div class="step-row"><span class="step-row-k">事件</span><span class="step-row-v">${escapeHtml(end.event)}</span></div>` : ''}
                  ${end.choice ? `<div class="step-row"><span class="step-row-k">觸發選項</span><span class="step-row-v choice-text">${escapeHtml(end.choice)}</span></div>` : ''}
                  ${hasCondition(end.condition) ? `<div class="step-row"><span class="step-row-k">檢定／條件</span><span class="step-row-v">${escapeHtml(end.condition)}</span></div>` : ''}
                  ${end.note ? `<div class="step-row"><span class="step-row-k">備註</span><span class="step-row-v">${escapeHtml(end.note)}</span></div>` : ''}
                </div>
              </div>`
          )
          .join('')}
          </div>
        </div>`
        : '';

    return `
      <div class="level-node" data-level="${escapeHtml(lv.name)}">
        <button type="button" class="level-node-trigger" aria-expanded="false">
          <div class="level-node-left">
            <span class="node-index ${indexCls}">${indexLabel}</span>
            <span class="level-name">${escapeHtml(lv.name)}</span>
            ${milestoneBadgesHtml}
            ${renderDangerBadgeHtml(lv.danger)}
            ${lv.category !== '一般' ? `<span class="badge badge-special">${escapeHtml(lv.category)}</span>` : ''}
            ${lv.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
            ${endingBadges}
          </div>
          <div class="level-node-right">
            <span class="badge badge-muted">進度 ${lv.maxSteps !== null ? lv.maxSteps : `預設${state.weights.defaultSteps}`}</span>
            <svg class="expand-caret" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
          </div>
        </button>
        <div class="level-node-details" hidden>
          <div class="level-meta-grid">
            <div class="meta-kv"><span class="meta-k">危險度</span><span class="meta-v">${escapeHtml(lv.danger || '未標註')}</span></div>
            <div class="meta-kv"><span class="meta-k">穩定度</span><span class="meta-v">${escapeHtml(lv.stability || '未標註')}</span></div>
            <div class="meta-kv"><span class="meta-k">實體狀況</span><span class="meta-v">${escapeHtml(lv.entities || '未標註')}</span></div>
            <div class="meta-kv"><span class="meta-k">滿進度 MaxSteps</span><span class="meta-v">${lv.maxSteps !== null ? lv.maxSteps : `無資料（計算套用 ${state.weights.defaultSteps}）`}</span></div>
          </div>
          ${lv.note ? `<div class="level-note-box"><strong>備註：</strong>${escapeHtml(lv.note)}</div>` : ''}
          ${endingsDetailHtml}
          <div class="level-detail-actions">
            <button type="button" class="btn btn-sm btn-ghost js-set-start" data-level="${escapeHtml(lv.name)}">設為起點</button>
            <button type="button" class="btn btn-sm btn-ghost js-set-target" data-level="${escapeHtml(lv.name)}">設為終點</button>
            <button type="button" class="btn btn-sm btn-ghost js-add-ordered" data-level="${escapeHtml(lv.name)}">＋ 依序必經</button>
            <button type="button" class="btn btn-sm btn-ghost js-add-unordered" data-level="${escapeHtml(lv.name)}">＋ 任意必經</button>
          </div>
        </div>
      </div>
    `;
  }

  function formatCostBreakdown(costInfo) {
    const stepPrefix =
      costInfo.stageApplied === '途中'
        ? `途中進度 ${formatNum(costInfo.baseSteps)}`
        : costInfo.stageApplied === '出口'
          ? `出口進度 ${formatNum(costInfo.baseSteps)}`
          : `進度 ${formatNum(costInfo.baseSteps)}`;
    const parts = [stepPrefix];
    if (costInfo.dangerPenalty > 0) parts.push(`危險 +${costInfo.dangerPenalty}`);
    if (costInfo.condPenalty > 0) parts.push(`檢定 +${costInfo.condPenalty}`);
    if (costInfo.outcomePenalty > 0) parts.push(`分支 +${costInfo.outcomePenalty}`);
    return `Cost ${formatNum(costInfo.total)}（${parts.join(' / ')}）`;
  }

  function renderEdgeRowsHtml(edge) {
    const rows = [];
    if (edge.preChoice) {
      rows.push(`<div class="step-row"><span class="step-row-k">前置選項</span><span class="step-row-v">${escapeHtml(edge.preChoice)}</span></div>`);
    }
    if (edge.event) {
      rows.push(`<div class="step-row"><span class="step-row-k">事件</span><span class="step-row-v">${escapeHtml(edge.event)}</span></div>`);
    }
    rows.push(`<div class="step-row"><span class="step-row-k">選項</span><span class="step-row-v choice-text">${escapeHtml(edge.choice || '（未填寫選項）')}</span></div>`);
    if (edge.condition) {
      rows.push(`<div class="step-row"><span class="step-row-k">檢定／條件</span><span class="step-row-v">${escapeHtml(edge.condition)}</span></div>`);
    }
    if (edge.count) {
      rows.push(`<div class="step-row"><span class="step-row-k">次數</span><span class="step-row-v">${escapeHtml(edge.count)}</span></div>`);
    }
    if (edge.note) {
      rows.push(`<div class="step-row"><span class="step-row-k">備註</span><span class="step-row-v">${escapeHtml(edge.note)}</span></div>`);
    }
    return rows.join('');
  }

  function renderStepTransitionHtml(tr, stepIdx) {
    const { edge, costInfo } = tr.best;
    const altHtml =
      tr.alternatives.length > 0
        ? `
        <button type="button" class="alt-edges-toggle js-toggle-alts" aria-expanded="false">
          ＋ 展開同樓層轉換的其餘 ${tr.alternatives.length} 種走法
        </button>
        <div class="alt-edges-list" hidden>
          ${tr.alternatives
          .map(
            (alt) => `
            <div class="alt-edge-card">
              <div class="step-card-top">
                <div class="step-badges">
                  ${alt.edge.stage ? `<span class="badge badge-muted">${escapeHtml(alt.edge.stage)}</span>` : ''}
                  ${renderOutcomeBadgeHtml(alt.edge.outcome)}
                  ${alt.edge.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
                </div>
                <span class="cost-breakdown">${escapeHtml(formatCostBreakdown(alt.costInfo))}</span>
              </div>
              <div class="step-details-list">
                ${renderEdgeRowsHtml(alt.edge)}
              </div>
            </div>`
          )
          .join('')}
        </div>`
        : '';

    return `
      <div class="step-connector">
        <div class="step-card">
          <div class="step-card-top">
            <span class="step-route-label">
              步驟 ${stepIdx + 1}：${escapeHtml(tr.from)} → ${escapeHtml(tr.to)}
            </span>
            <div class="step-badges">
              ${edge.stage ? `<span class="badge badge-muted">階段：${escapeHtml(edge.stage)}</span>` : ''}
              ${renderOutcomeBadgeHtml(edge.outcome)}
              ${edge.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
              <span class="cost-breakdown">${escapeHtml(formatCostBreakdown(costInfo))}</span>
            </div>
          </div>
          <div class="step-details-list">
            ${renderEdgeRowsHtml(edge)}
          </div>
          ${altHtml}
        </div>
      </div>
    `;
  }

  function renderTargetEndingFinaleHtml(ending) {
    if (!ending) return '';
    return `
      <div class="ending-finale">
        <div class="ending-finale-card">
          <div class="ending-finale-head">
            <h4 class="ending-finale-title">
              <span>🏁 達成結局：${escapeHtml(ending.name)}</span>
              ${renderEndingTypeBadgeHtml(ending.type)}
            </h4>
            <div class="step-badges">
              ${ending.character ? `<span class="badge badge-special">角色專屬：${escapeHtml(ending.character)}</span>` : ''}
              ${ending.stage ? `<span class="badge badge-muted">階段：${escapeHtml(ending.stage)}</span>` : ''}
              ${renderOutcomeBadgeHtml(ending.outcome)}
              ${ending.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
            </div>
          </div>
          <div class="step-details-list">
            ${ending.preChoice ? `<div class="step-row"><span class="step-row-k">前置選項</span><span class="step-row-v">${escapeHtml(ending.preChoice)}</span></div>` : ''}
            ${ending.event ? `<div class="step-row"><span class="step-row-k">事件</span><span class="step-row-v">${escapeHtml(ending.event)}</span></div>` : ''}
            <div class="step-row"><span class="step-row-k">觸發選項</span><span class="step-row-v choice-text">${escapeHtml(ending.choice || '（未填寫選項）')}</span></div>
            ${ending.condition ? `<div class="step-row"><span class="step-row-k">檢定／條件</span><span class="step-row-v">${escapeHtml(ending.condition)}</span></div>` : ''}
            ${ending.note ? `<div class="step-row"><span class="step-row-k">備註</span><span class="step-row-v">${escapeHtml(ending.note)}</span></div>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function buildPlainTextWalkthrough(path, rank, endingObj) {
    const lines = [];
    const targetTitle = endingObj
      ? `[${endingObj.type}] ${endingObj.name}（${endingObj.level}）`
      : path.nodes[path.nodes.length - 1];
    lines.push(`【《狐霖的後室 RPG》推薦路線 #${rank}】`);
    lines.push(`路線：${path.nodes[0]} → ${targetTitle}`);
    lines.push(`總計：${path.hops} 跳（Hop）｜總成本 ${path.totalCost} Cost｜最高危險度：${path.maxDangerLabel}`);
    lines.push(`順序：${path.nodes.join(' → ')}`);
    lines.push('');

    if (path.steps.length === 0) {
      lines.push('（起點即為目標樓層，無須跨層移動）');
    } else {
      path.steps.forEach((tr, i) => {
        const e = tr.best.edge;
        const tags = [e.stage, e.outcome, e.verified ? '已實測' : ''].filter(Boolean).join(' / ');
        lines.push(`${i + 1}. ${tr.from} → ${tr.to}${tags ? ` [${tags}]` : ''}（Cost ${tr.cost}）`);
        if (e.preChoice) lines.push(`   前置：${e.preChoice}`);
        if (e.event) lines.push(`   事件：${e.event}`);
        lines.push(`   選項：${e.choice || '（無）'}`);
        if (hasCondition(e.condition)) lines.push(`   條件：${e.condition}`);
        if (e.note) lines.push(`   備註：${e.note}`);
      });
    }

    if (endingObj) {
      lines.push('');
      lines.push(`🏁 結局觸發：${endingObj.name}（${endingObj.type}）`);
      if (endingObj.character) lines.push(`   角色專屬：${endingObj.character}`);
      if (endingObj.stage) lines.push(`   階段：${endingObj.stage}`);
      if (endingObj.preChoice) lines.push(`   前置：${endingObj.preChoice}`);
      if (endingObj.event) lines.push(`   事件：${endingObj.event}`);
      lines.push(`   選項：${endingObj.choice || '（無）'}`);
      if (hasCondition(endingObj.condition)) lines.push(`   條件：${endingObj.condition}`);
      if (endingObj.note) lines.push(`   備註：${endingObj.note}`);
    }

    return lines.join('\n');
  }

  function renderTimelineHtml(path, endingObj) {
    let timelineHtml = '';
    path.nodes.forEach((lvName, i) => {
      const mTags = path.milestones ? path.milestones[i] : null;
      timelineHtml += renderLevelNodeHtml(lvName, i, path.nodes.length, mTags);
      if (i < path.steps.length) {
        timelineHtml += renderStepTransitionHtml(path.steps[i], i);
      }
    });
    if (endingObj) {
      timelineHtml += renderTargetEndingFinaleHtml(endingObj);
    }
    return timelineHtml;
  }

  function renderPathCardHtml(path, idx, endingObj, listId) {
    const rank = idx + 1;
    const maxDm = getDangerMeta(path.maxDangerLabel === '未標註' ? '' : path.maxDangerLabel);
    const stripHtml = path.nodes
      .map((name, i) => {
        const lv = state.db.levelsByName.get(name);
        const dm = getDangerMeta(lv ? lv.danger : '');
        const arrow = i < path.nodes.length - 1 ? '<span class="strip-arrow">→</span>' : '';
        const mTags = path.milestones ? path.milestones[i] : null;
        let nodeCls = '';
        let tagHtml = '';
        if (mTags && mTags.length > 0) {
          nodeCls = mTags[0].type === 'ordered' ? ' is-milestone-ordered' : ' is-milestone-unordered';
          tagHtml = mTags
            .map((t) => `<span class="milestone-tag ${t.type}">${escapeHtml(t.label)}</span>`)
            .join('');
        }
        return `<span class="strip-node${nodeCls}"><span class="strip-dot" style="background:${dm.dot}"></span>${tagHtml}${escapeHtml(name)}</span>${arrow}`;
      })
      .join('');

    return `
      <article class="path-card ${rank === 1 ? 'rank-1' : ''}" data-list-id="${listId}" data-path-idx="${idx}">
        <div class="path-card-summary js-toggle-path" role="button" tabindex="0" aria-expanded="false" title="點擊展開或收合此路徑的詳細節點與步驟">
          <div class="path-card-head">
            <div class="path-card-title">
              <span class="rank-badge">#${rank}${rank === 1 ? ' 推薦' : ''}</span>
              <span class="metric-pill"><span class="metric-label">跳數</span> ${path.hops} Hop</span>
              <span class="metric-pill"><span class="metric-label">成本</span> ${path.totalCost} Cost</span>
              <span class="danger-tag ${maxDm.cls}">最高：${escapeHtml(maxDm.label)}</span>
              ${path.hasCond ? '<span class="badge badge-info">含檢定</span>' : ''}
              ${path.hasRandom ? '<span class="badge outcome-隨">含隨機</span>' : ''}
              ${path.hops > 0 && path.verifiedSteps === path.hops ? '<span class="badge badge-verified">✓ 全程已實測</span>' : ''}
            </div>
            <div class="path-card-actions">
              <span class="path-toggle-hint">
                <span class="js-toggle-label">展開節點</span>
                <svg class="expand-caret" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
              </span>
              <button type="button" class="btn btn-sm btn-ghost js-copy-path" data-list-id="${listId}" data-path-idx="${idx}">
                複製攻略
              </button>
            </div>
          </div>
          <div class="route-strip">
            ${stripHtml}
            ${endingObj ? `<span class="strip-arrow">→</span>${renderEndingTypeBadgeHtml(endingObj.type, endingObj.name)}` : ''}
          </div>
        </div>
        <div class="timeline" hidden></div>
      </article>
    `;
  }

  function renderPaginationBarHtml(listId, totalCount, page, pageSize) {
    if (totalCount <= pageSize) return '';
    const totalPages = Math.ceil(totalCount / pageSize);
    const cur = Math.max(1, Math.min(page, totalPages));
    const startIdx = (cur - 1) * pageSize + 1;
    const endIdx = Math.min(totalCount, cur * pageSize);

    // Build compact page button list with ellipsis
    const pageNums = [];
    for (let p = 1; p <= totalPages; p++) {
      if (p === 1 || p === totalPages || (p >= cur - 2 && p <= cur + 2)) {
        pageNums.push(p);
      } else if (pageNums[pageNums.length - 1] !== '...') {
        pageNums.push('...');
      }
    }

    const buttonsHtml = pageNums
      .map((p) =>
        p === '...'
          ? '<span class="page-ellipsis">…</span>'
          : `<button type="button" class="page-btn js-page-btn${p === cur ? ' active' : ''}" data-list-id="${listId}" data-page="${p}">${p}</button>`
      )
      .join('');

    return `
      <div class="pagination-bar">
        <span class="page-info">顯示第 ${startIdx}–${endIdx} 條／共 ${totalCount} 條（第 ${cur}/${totalPages} 頁）</span>
        <div class="page-controls">
          <button type="button" class="page-btn js-page-btn" data-list-id="${listId}" data-page="${cur - 1}" ${cur <= 1 ? 'disabled' : ''}>上一頁</button>
          ${buttonsHtml}
          <button type="button" class="page-btn js-page-btn" data-list-id="${listId}" data-page="${cur + 1}" ${cur >= totalPages ? 'disabled' : ''}>下一頁</button>
        </div>
      </div>
    `;
  }

  function renderPagedListHtml(paths, endingObj, listId) {
    const total = paths.length;
    const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    const curPage = Math.max(1, Math.min(state.pages[listId] || 1, totalPages));
    state.pages[listId] = curPage;
    const sliceStart = (curPage - 1) * state.pageSize;
    const slice = paths.slice(sliceStart, sliceStart + state.pageSize);
    const cardsHtml = slice
      .map((p, offset) => renderPathCardHtml(p, sliceStart + offset, endingObj, listId))
      .join('');
    const pagHtml = renderPaginationBarHtml(listId, total, curPage, state.pageSize);
    return `
      <div class="path-list">${cardsHtml}</div>
      ${pagHtml}
    `;
  }

  function renderLoadMoreBarHtml(maxFoundCount, allowExpand = true) {
    const curK = getCurrentK();
    const hasNextStep = curK < MAX_K;
    const mayHaveMore = maxFoundCount >= curK;

    if (mayHaveMore && hasNextStep) {
      const nextK = getNextK(curK);
      const step = getKStep();
      if (!allowExpand) {
        return `
          <div class="load-more-bar">
            <span class="load-more-status">目前已計算前 ${curK} 條 · 翻至最末頁可載入更多（每批 +${step} 條，上限 ${MAX_K} 條）</span>
          </div>
        `;
      }
      return `
        <div class="load-more-bar">
          <button type="button" class="btn btn-primary load-more-btn js-load-more">
            載入更多路線（擴展至前 ${nextK} 條）
          </button>
          <span class="load-more-status">目前已計算前 ${curK} 條 · 每批 +${step} 條（上限 ${MAX_K} 條）</span>
        </div>
      `;
    }

    if (!mayHaveMore) {
      return `
        <div class="load-more-bar">
          <span class="load-more-status">已顯示此條件下全部 ${maxFoundCount} 條可用路線</span>
        </div>
      `;
    }

    return `
      <div class="load-more-bar">
        <span class="load-more-status">已達系統顯示上限（前 ${curK} 條路線）</span>
      </div>
    `;
  }

  function renderNoPathBox(startName, routeDesc) {
    const hints = [];
    if (state.filters.verifiedOnly) hints.push('關閉「僅限已實測路徑」（目前多數路線仍在逐步實測校對中）');
    if (state.filters.noRevisit) hints.push('關閉「全程不重複樓層（無折返）」（部分子層須先折返中轉樓層才能前往下一站）');
    if (state.filters.excludeRandom) hints.push('關閉「排除隨機結果」');
    if (state.filters.excludeExtreme) hints.push('關閉「避開極度危險」');
    if (state.filters.excludeHell) hints.push('若必經純陰間樓層，可嘗試取消「屏蔽純陰間樓層」');

    return `
      <div class="no-results-box">
        <h3>找不到從「${escapeHtml(startName)}」出發且符合條件（${escapeHtml(routeDesc)}）的可用路徑</h3>
        <p>${hints.length > 0
        ? `建議調整篩選條件：${hints.join('、')}。`
        : '在現有資料庫紀錄中，這些節點之間目前沒有相連的有向轉換路徑。'
      }</p>
      </div>
    `;
  }

  function renderCurrentResults() {
    const res = state.lastResults;
    if (!res) return;
    const container = $('#results-container');
    const { endingObj, startName, routeDesc, ordered, unordered } = res;

    const waypointBadges = [
      ordered.length > 0 ? `<span class="badge badge-info">依序：${escapeHtml(ordered.join(' → '))}</span>` : '',
      unordered.length > 0 ? `<span class="badge badge-special">任意必經：${escapeHtml(unordered.join('、'))}</span>` : '',
    ]
      .filter(Boolean)
      .join('');

    if (state.mode === 'compare') {
      const hopPaths = res.hop || [];
      const costPaths = res.cost || [];
      if (hopPaths.length === 0 && costPaths.length === 0) {
        container.innerHTML = renderNoPathBox(startName, routeDesc);
        return;
      }

      const maxFound = Math.max(hopPaths.length, costPaths.length);
      const curK = getCurrentK();
      const hopListHtml = renderPagedListHtml(hopPaths, endingObj, 'hop');
      const costListHtml = renderPagedListHtml(costPaths, endingObj, 'cost');
      const hopTotalPages = Math.max(1, Math.ceil(hopPaths.length / state.pageSize));
      const costTotalPages = Math.max(1, Math.ceil(costPaths.length / state.pageSize));
      const allowExpand =
        (hopPaths.length >= curK && state.pages.hop >= hopTotalPages) ||
        (costPaths.length >= curK && state.pages.cost >= costTotalPages);

      container.innerHTML = `
        <div class="results-summary">
          <h2>
            <span>${escapeHtml(startName)}</span>
            <span class="strip-arrow">→</span>
            <span>${escapeHtml(routeDesc)}</span>
            ${waypointBadges}
          </h2>
          <div class="summary-meta">
            <span>並排對照模式 · 目前載入前 ${res.currentK} 條</span>
            <button type="button" class="btn btn-sm btn-ghost js-share-url">複製分享連結</button>
          </div>
        </div>
        <div class="compare-grid">
          <div>
            <div class="compare-column-head">
              <span>依跳數排序（最少轉換優先）</span>
              <span class="badge badge-accent">共 ${hopPaths.length} 條</span>
            </div>
            ${hopListHtml}
          </div>
          <div>
            <div class="compare-column-head">
              <span>依成本排序（權重最低優先）</span>
              <span class="badge badge-info">共 ${costPaths.length} 條</span>
            </div>
            ${costListHtml}
          </div>
        </div>
        ${renderLoadMoreBarHtml(maxFound, allowExpand)}
      `;
    } else {
      const paths = res[state.mode] || [];
      if (paths.length === 0) {
        container.innerHTML = renderNoPathBox(startName, routeDesc);
        return;
      }

      const modeText = state.mode === 'hop' ? '依跳數（最少轉換優先）' : '依成本（權重最低優先）';
      const listHtml = renderPagedListHtml(paths, endingObj, state.mode);
      const totalPages = Math.max(1, Math.ceil(paths.length / state.pageSize));
      const allowExpand = state.pages[state.mode] >= totalPages;

      container.innerHTML = `
        <div class="results-summary">
          <h2>
            <span>${escapeHtml(startName)}</span>
            <span class="strip-arrow">→</span>
            <span>${escapeHtml(routeDesc)}</span>
            ${waypointBadges}
            <span class="badge badge-accent">已找到 ${paths.length} 條</span>
          </h2>
          <div class="summary-meta">
            <span>${modeText} · 點擊任一條路徑可展開詳細節點與步驟</span>
            <button type="button" class="btn btn-sm btn-ghost js-share-url">複製分享連結</button>
          </div>
        </div>
        ${listHtml}
        ${renderLoadMoreBarHtml(paths.length, allowExpand)}
      `;
    }
  }

  function runPathSearch(options = {}) {
    if (!state.db) return;
    const { preserveLadder = false, jumpToIndex = null } = options;
    const container = $('#results-container');

    if (!state.startLevel) {
      showToast('請先選擇出發樓層（起點）');
      return;
    }

    if (!state.target && state.orderedWaypoints.length === 0 && state.unorderedWaypoints.length === 0) {
      showToast('請選擇最終目標，或至少加入一個「依序必經／任意必經」樓層');
      return;
    }

    const startLv = state.db.levelsByName.get(state.startLevel);
    const targetLv = state.target ? state.db.levelsByName.get(state.target.level) : null;
    const endingObj =
      state.target && state.target.type === 'ending'
        ? state.db.endingsById.get(state.target.endingId)
        : null;

    if (!startLv || (state.target && !targetLv)) {
      showToast('起點或目標不在目前資料庫中');
      return;
    }

    // Check if any selected node is a shielded 純陰間 level
    if (state.filters.excludeHell) {
      const selectedNames = [
        startLv.name,
        ...(targetLv ? [targetLv.name] : []),
        ...state.orderedWaypoints,
        ...state.unorderedWaypoints,
      ];
      const hellHit = selectedNames.find((n) => state.db.levelsByName.get(n)?.isHell);
      if (hellHit) {
        container.innerHTML = `
          <div class="no-results-box">
            <h3>已屏蔽「純陰間」難度樓層</h3>
            <p>你選擇的節點包含「純陰間」難度樓層（${escapeHtml(hellHit)}）。如需查詢此路線，請取消勾選上方「屏蔽『純陰間』樓層」。</p>
          </div>
        `;
        return;
      }
    }

    if (!preserveLadder) {
      state.currentK = getInitialK();
      state.pages = { hop: 1, cost: 1 };
    }

    const curK = getCurrentK();
    syncUrlParams();

    const targetName = targetLv ? targetLv.name : null;
    const routeDesc = endingObj
      ? `${endingObj.name}（${endingObj.level}）`
      : targetLv
        ? targetLv.name
        : '走完所有必經樓層（不限終點）';

    const ordered = [...state.orderedWaypoints];
    const unordered = [...state.unorderedWaypoints];

    if (state.mode === 'compare') {
      const hopPaths = findKShortestPaths(
        state.db,
        startLv.name,
        targetName,
        'hop',
        curK,
        state.filters,
        state.weights,
        ordered,
        unordered
      );
      const costPaths = findKShortestPaths(
        state.db,
        startLv.name,
        targetName,
        'cost',
        curK,
        state.filters,
        state.weights,
        ordered,
        unordered
      );
      state.lastResults = {
        hop: hopPaths,
        cost: costPaths,
        endingObj,
        startName: startLv.name,
        routeDesc,
        ordered,
        unordered,
        currentK: curK,
      };
      if (jumpToIndex !== null) {
        const targetPage = Math.floor(jumpToIndex / state.pageSize) + 1;
        state.pages.hop = Math.min(targetPage, Math.max(1, Math.ceil(hopPaths.length / state.pageSize)));
        state.pages.cost = Math.min(targetPage, Math.max(1, Math.ceil(costPaths.length / state.pageSize)));
      }
    } else {
      const paths = findKShortestPaths(
        state.db,
        startLv.name,
        targetName,
        state.mode,
        curK,
        state.filters,
        state.weights,
        ordered,
        unordered
      );
      state.lastResults = {
        [state.mode]: paths,
        endingObj,
        startName: startLv.name,
        routeDesc,
        ordered,
        unordered,
        currentK: curK,
      };
      if (jumpToIndex !== null) {
        const targetPage = Math.floor(jumpToIndex / state.pageSize) + 1;
        state.pages[state.mode] = Math.min(targetPage, Math.max(1, Math.ceil(paths.length / state.pageSize)));
      }
    }

    renderCurrentResults();
  }

  // ========================================================================
  // Directory Views: Levels, Endings & Extensible Extras
  // ========================================================================

  function renderLevelsDirectory() {
    if (!state.db) return;
    const q = cleanStr($('#levels-search').value).toLowerCase();
    const dangerFilter = $('#levels-danger-filter').value;
    const catFilter = $('#levels-category-filter').value;
    const hasEndingOnly = $('#levels-has-ending').checked;
    const verifiedOnly = $('#levels-verified-only').checked;

    const filtered = state.db.levels.filter((lv) => {
      if (state.filters.excludeHell && lv.isHell) return false;
      if (dangerFilter === '__unknown__') {
        if (lv.danger !== '') return false;
      } else if (dangerFilter && lv.danger !== dangerFilter) {
        return false;
      }
      if (catFilter && lv.category !== catFilter) return false;
      if (hasEndingOnly && lv.endings.length === 0 && lv.endingFlags.length === 0) return false;
      if (verifiedOnly && !lv.verified) return false;
      if (q) {
        const hay = `${lv.name} ${lv.note} ${lv.entities} ${lv.stability} ${lv.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalVisible = getVisibleLevels().length;
    $('#levels-dir-meta').textContent = `顯示 ${filtered.length} / ${totalVisible} 個樓層${state.filters.excludeHell && state.db.hellCount > 0
        ? `（已屏蔽 ${state.db.hellCount} 個「純陰間」樓層，可於路徑頁取消屏蔽）`
        : ''
      }`;

    const listEl = $('#levels-list');
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="no-results-box"><h3>沒有符合條件的樓層</h3><p>請嘗試放寬關鍵字或篩選條件。</p></div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((lv) => {
        const endingBadges = getLevelEndingSummaryBadges(lv);
        const outCount = lv.outgoing.length;
        const inCount = lv.incoming.length;

        return `
        <article class="dir-card">
          <div class="dir-card-head">
            <h3 class="dir-card-title">${escapeHtml(lv.name)}</h3>
            <span class="badge badge-muted mono">#${escapeHtml(lv.sortKeyRaw)}</span>
          </div>
          <div class="dir-card-tags">
            ${renderDangerBadgeHtml(lv.danger)}
            ${lv.category !== '一般' ? `<span class="badge badge-special">${escapeHtml(lv.category)}</span>` : ''}
            <span class="badge badge-muted">滿進度 ${lv.maxSteps !== null ? lv.maxSteps : '未填'}</span>
            ${lv.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
            ${endingBadges}
          </div>
          <div class="dir-card-body">
            ${lv.stability ? `<div><strong>穩定度：</strong>${escapeHtml(lv.stability)}</div>` : ''}
            ${lv.entities ? `<div><strong>實體狀況：</strong>${escapeHtml(lv.entities)}</div>` : ''}
            ${lv.note ? `<div><strong>備註：</strong>${escapeHtml(lv.note)}</div>` : ''}
            ${lv.endings.length > 0
            ? `<div class="dir-edges-preview">
                    <strong>收錄結局（${lv.endings.length}）：</strong>
                    ${lv.endings
              .map(
                (e) =>
                  `<div class="dir-edge-row">${renderEndingTypeBadgeHtml(e.type)} <strong>${escapeHtml(e.name)}</strong>${e.choice ? ` — ${escapeHtml(e.choice)}` : ''}</div>`
              )
              .join('')}
                  </div>`
            : ''
          }
          </div>
          <div class="dir-card-footer">
            <span class="badge badge-muted">入口 ${inCount} · 出口 ${outCount}</span>
            <div class="step-badges">
              <button type="button" class="btn btn-sm btn-ghost js-set-start" data-level="${escapeHtml(lv.name)}">從此出發</button>
              <button type="button" class="btn btn-sm btn-ghost js-add-ordered" data-level="${escapeHtml(lv.name)}">＋依序必經</button>
              <button type="button" class="btn btn-sm btn-ghost js-add-unordered" data-level="${escapeHtml(lv.name)}">＋任意必經</button>
              <button type="button" class="btn btn-sm btn-primary js-set-target" data-level="${escapeHtml(lv.name)}">導航至此</button>
            </div>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderEndingsDirectory() {
    if (!state.db) return;
    const q = cleanStr($('#endings-search').value).toLowerCase();
    const typeFilter = $('#endings-type-filter').value;
    const verifiedOnly = $('#endings-verified-only').checked;

    const visibleEndings = getVisibleEndings();
    const filtered = visibleEndings.filter((end) => {
      if (typeFilter && end.type !== typeFilter) return false;
      if (verifiedOnly && !end.verified) return false;
      if (q) {
        const hay = `${end.name} ${end.level} ${end.type} ${end.choice} ${end.event} ${end.character} ${end.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('#endings-dir-meta').textContent = `顯示 ${filtered.length} / ${visibleEndings.length} 個結局`;

    const listEl = $('#endings-list');
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="no-results-box"><h3>沒有符合條件的結局</h3><p>請嘗試放寬關鍵字或種類篩選。</p></div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((end) => {
        const lv = state.db.levelsByName.get(end.level);
        return `
        <article class="dir-card">
          <div class="dir-card-head">
            <h3 class="dir-card-title">${escapeHtml(end.name)}</h3>
            ${renderEndingTypeBadgeHtml(end.type)}
          </div>
          <div class="dir-card-tags">
            <span class="badge badge-muted">${escapeHtml(end.level)}</span>
            ${lv ? renderDangerBadgeHtml(lv.danger) : ''}
            ${end.character ? `<span class="badge badge-special">角色：${escapeHtml(end.character)}</span>` : ''}
            ${end.stage ? `<span class="badge badge-muted">階段：${escapeHtml(end.stage)}</span>` : ''}
            ${renderOutcomeBadgeHtml(end.outcome)}
            ${end.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
          </div>
          <div class="dir-card-body">
            ${end.preChoice ? `<div><strong>前置選項：</strong>${escapeHtml(end.preChoice)}</div>` : ''}
            ${end.event ? `<div><strong>事件：</strong>${escapeHtml(end.event)}</div>` : ''}
            <div><strong>觸發選項：</strong><span class="choice-text">${escapeHtml(end.choice || '（未填寫）')}</span></div>
            ${hasCondition(end.condition) ? `<div><strong>檢定／條件：</strong>${escapeHtml(end.condition)}</div>` : ''}
            ${end.note ? `<div><strong>備註：</strong>${escapeHtml(end.note)}</div>` : ''}
          </div>
          <div class="dir-card-footer">
            <span class="badge badge-muted">從 Lv0 或目前起點規劃</span>
            <button type="button" class="btn btn-sm btn-primary js-nav-ending" data-ending-id="${escapeHtml(end.id)}">
              查詢此結局路線
            </button>
          </div>
        </article>`;
      })
      .join('');
  }

  function renderExtrasTab() {
    if (!state.db) return;
    const entries = Object.entries(state.db.extras).filter(([, rows]) => rows.length > 0);
    const tabBtn = $('#nav-tab-extras');
    const totalCount = entries.reduce((sum, [, rows]) => sum + rows.length, 0);

    if (totalCount === 0) {
      tabBtn.hidden = true;
      return;
    }

    tabBtn.hidden = false;
    $('#tab-count-extras').textContent = String(totalCount);

    const container = $('#extras-container');
    container.innerHTML = entries
      .map(([sheetName, rows]) => {
        const cols = Object.keys(rows[0] || {});
        return `
        <section class="card filter-card">
          <h3 style="margin:0 0 12px">${escapeHtml(sheetName)}（${rows.length} 筆）</h3>
          <div class="directory-grid">
            ${rows
            .map(
              (r) => `
              <article class="dir-card">
                <div class="dir-card-body">
                  ${cols
                  .filter((c) => cleanStr(r[c]) !== '')
                  .map((c) => `<div><strong>${escapeHtml(c)}：</strong>${escapeHtml(r[c])}</div>`)
                  .join('')}
                </div>
              </article>`
            )
            .join('')}
          </div>
        </section>`;
      })
      .join('');
  }

  function populateEndingTypeFilter() {
    const sel = $('#endings-type-filter');
    const types = Array.from(new Set(state.db.endings.map((e) => e.type))).filter(Boolean);
    sel.innerHTML =
      '<option value="">所有結局種類</option>' +
      types.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  }

  function renderQuickExamples() {
    const wrap = $('#quick-examples');
    if (!wrap || !state.db) return;

    const examples = [];
    const lv0 = state.db.levelsByName.has('Lv0 大廳') ? 'Lv0 大廳' : state.db.levels[0]?.name;
    if (!lv0) return;

    const hub = state.db.levelsByName.get('樞紐 The Hub');
    if (hub) {
      examples.push({
        label: `示範：${lv0} → 樞紐 The Hub`,
        action: () => {
          state.orderedWaypoints = [];
          state.unorderedWaypoints = [];
          renderWaypointChips();
          setStartLevel(lv0);
          setTargetLevel(hub.name);
          runPathSearch();
        },
      });
    }

    const megEnding = state.db.endings.find((e) => e.name.includes('M.E.G')) || state.db.endings[0];
    if (megEnding) {
      examples.push({
        label: `示範：${lv0} → 結局「${megEnding.name}」`,
        action: () => {
          state.orderedWaypoints = [];
          state.unorderedWaypoints = [];
          renderWaypointChips();
          setStartLevel(lv0);
          setTargetEnding(megEnding.id);
          runPathSearch();
        },
      });
    }

    const lv1 = state.db.levels.find((l) => l.name === 'Lv1 停車區');
    const lv4 = state.db.levels.find((l) => l.name === 'Lv4 廢棄辦公室');
    const lv11 = state.db.levels.find((l) => l.name.startsWith('Lv11 '));
    if (lv1 && lv4 && lv11) {
      examples.push({
        label: `示範（不限終點）：${lv0} 路過 Lv1、Lv4、Lv11`,
        action: () => {
          setStartLevel(lv0);
          setTargetLevel(null);
          state.orderedWaypoints = [];
          state.unorderedWaypoints = [lv1.name, lv4.name, lv11.name];
          renderWaypointChips();
          runPathSearch();
        },
      });
    }
    if (lv1 && lv4 && hub) {
      examples.push({
        label: `示範（依序必經）：${lv0} → Lv1 → Lv4 → 樞紐`,
        action: () => {
          setStartLevel(lv0);
          setTargetLevel(hub.name);
          state.orderedWaypoints = [lv1.name, lv4.name];
          state.unorderedWaypoints = [];
          renderWaypointChips();
          runPathSearch();
        },
      });
    }

    wrap.innerHTML = '';
    examples.forEach((ex) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'example-btn';
      btn.textContent = ex.label;
      btn.addEventListener('click', ex.action);
      wrap.appendChild(btn);
    });
  }

  // ========================================================================
  // URL Sync, Theme, Tabs, Settings & Global Events
  // ========================================================================

  function switchTab(tabName) {
    state.activeTab = tabName;
    $$('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    $$('.tab-view').forEach((sec) => {
      sec.hidden = sec.id !== `view-${tabName}`;
    });
  }

  function syncUrlParams() {
    try {
      const url = new URL(window.location.href);
      if (state.startLevel) url.searchParams.set('start', state.startLevel);
      else url.searchParams.delete('start');

      if (state.target) {
        url.searchParams.set('type', state.target.type);
        url.searchParams.set(
          'target',
          state.target.type === 'ending' ? state.target.endingId : state.target.level
        );
      } else {
        url.searchParams.delete('type');
        url.searchParams.delete('target');
      }

      if (state.orderedWaypoints.length > 0) {
        url.searchParams.set('ord', state.orderedWaypoints.join('|'));
      } else {
        url.searchParams.delete('ord');
      }

      if (state.unorderedWaypoints.length > 0) {
        url.searchParams.set('unord', state.unorderedWaypoints.join('|'));
      } else {
        url.searchParams.delete('unord');
      }

      url.searchParams.set('mode', state.mode);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore history API restrictions in file:// contexts
    }
  }

  function applyUrlParamsIfPresent() {
    try {
      const params = new URLSearchParams(window.location.search);
      const start = params.get('start');
      const target = params.get('target');
      const type = params.get('type');
      const mode = params.get('mode');
      const ordParam = params.get('ord');
      const unordParam = params.get('unord');

      if (mode && ['hop', 'cost', 'compare'].includes(mode)) {
        state.mode = mode;
        $$('.seg-btn').forEach((b) => {
          const active = b.dataset.mode === mode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
      }

      if (start && state.db.levelsByName.has(start)) {
        setStartLevel(start, true);
      } else if (state.db.levelsByName.has('Lv0 大廳')) {
        setStartLevel('Lv0 大廳', true);
      }

      if (target) {
        if (type === 'ending' && state.db.endingsById.has(target)) {
          setTargetEnding(target, true);
        } else if (state.db.levelsByName.has(target)) {
          setTargetLevel(target, true);
        }
      }

      const used = new Set([
        ...(state.startLevel ? [state.startLevel] : []),
        ...(state.target ? [state.target.level] : []),
      ]);
      if (ordParam) {
        const cleanOrd = [];
        for (const n of ordParam.split('|')) {
          if (state.db.levelsByName.has(n) && !used.has(n) && cleanOrd.length < MAX_ORDERED) {
            cleanOrd.push(n);
            used.add(n);
          }
        }
        state.orderedWaypoints = cleanOrd;
      }
      if (unordParam) {
        const cleanUnord = [];
        for (const n of unordParam.split('|')) {
          if (state.db.levelsByName.has(n) && !used.has(n) && cleanUnord.length < MAX_UNORDERED) {
            cleanUnord.push(n);
            used.add(n);
          }
        }
        state.unorderedWaypoints = cleanUnord;
      }
      renderWaypointChips();

      if (hasValidSearchQuery()) {
        runPathSearch();
      }
    } catch {
      if (state.db.levelsByName.has('Lv0 大廳')) {
        setStartLevel('Lv0 大廳');
      }
    }
  }

  function readWeightsFromUI() {
    const num = (sel, fallback) => {
      const v = Number($(sel).value);
      return Number.isFinite(v) && v >= 0 ? v : fallback;
    };
    state.weights = {
      defaultSteps: num('#w-default-steps', 9),
      useStage: $('#w-use-stage').checked,
      useDanger: $('#w-use-danger').checked,
      useCondition: $('#w-use-condition').checked,
      conditionPenalty: num('#w-condition-penalty', 6),
      useRandom: $('#w-use-random').checked,
      randomPenalty: num('#w-random-penalty', 5),
      useFail: $('#w-use-fail').checked,
      failPenalty: num('#w-fail-penalty', 3),
      danger: {
        '安全': num('#w-danger-安全', 0),
        '偏安全': num('#w-danger-偏安全', 1),
        '普通': num('#w-danger-普通', 2),
        '偏危險': num('#w-danger-偏危險', 4),
        '危險': num('#w-danger-危險', 8),
        '極度危險': num('#w-danger-極度危險', 16),
        '純陰間': num('#w-danger-純陰間', 50),
      },
    };
    updateEndpointPills();
  }

  function writeWeightsToUI(w) {
    $('#w-default-steps').value = w.defaultSteps;
    $('#w-use-stage').checked = w.useStage;
    $('#w-use-danger').checked = w.useDanger;
    $('#w-use-condition').checked = w.useCondition;
    $('#w-condition-penalty').value = w.conditionPenalty;
    $('#w-use-random').checked = w.useRandom;
    $('#w-random-penalty').value = w.randomPenalty;
    $('#w-use-fail').checked = w.useFail;
    $('#w-fail-penalty').value = w.failPenalty;
    for (const [k, v] of Object.entries(w.danger)) {
      const input = $(`#w-danger-${k}`);
      if (input) input.value = v;
    }
  }

  function initTheme() {
    const saved = localStorage.getItem('hulin_rpg_theme');
    const theme = saved === 'light' ? 'light' : 'dark';
    applyTheme(theme);

    $('#btn-theme').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem('hulin_rpg_theme', next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    $('#icon-sun').hidden = theme === 'light';
    $('#icon-moon').hidden = theme === 'dark';
  }

  function bindEvents() {
    // Tabs
    $$('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Mode segmented control
    $$('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.mode = btn.dataset.mode;
        $$('.seg-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        if (hasValidSearchQuery()) runPathSearch();
      });
    });

    let targetCombobox = null;

    // Target type mini pills
    $$('.mini-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.targetFilter = btn.dataset.targetFilter;
        $$('.mini-pill').forEach((b) => b.classList.toggle('active', b === btn));
        const input = $('#target-input');
        const isMismatchedSelection =
          state.target &&
          ((state.targetFilter === 'level' && state.target.type === 'ending') ||
            (state.targetFilter === 'ending' && state.target.type === 'level'));
        input.focus();
        if (targetCombobox) {
          targetCombobox.openDropdown(isMismatchedSelection ? '' : undefined);
        }
      });
    });

    // Page size selector (5, 10, 20, 50)
    $('#select-page-size').addEventListener('change', (e) => {
      state.pageSize = Number(e.target.value) || 20;
      state.pages = { hop: 1, cost: 1 };
      if (state.lastResults) renderCurrentResults();
    });

    // Settings drawer toggle
    $('#btn-toggle-settings').addEventListener('click', () => {
      const panel = $('#advanced-settings');
      const open = panel.hidden;
      panel.hidden = !open;
      $('#btn-toggle-settings').setAttribute('aria-expanded', String(open));
    });

    // Reset weights
    $('#btn-reset-weights').addEventListener('click', () => {
      state.weights = structuredClone(DEFAULT_WEIGHTS);
      writeWeightsToUI(state.weights);
      showToast('已重設為預設成本權重');
      if (hasValidSearchQuery()) runPathSearch();
    });

    // Live update weights
    $('#advanced-settings').addEventListener('change', () => {
      readWeightsFromUI();
      if (hasValidSearchQuery()) runPathSearch();
    });

    // Quick filters
    const syncFiltersAndRefresh = () => {
      state.filters.excludeHell = $('#chk-exclude-hell').checked;
      state.filters.excludeExtreme = $('#chk-exclude-extreme').checked;
      state.filters.excludeRandom = $('#chk-exclude-random').checked;
      state.filters.verifiedOnly = $('#chk-verified-only').checked;
      state.filters.noRevisit = $('#chk-no-revisit').checked;

      // Refresh header/tab counts and directory views to reflect hell shielding
      updateCounts();
      renderLevelsDirectory();
      renderEndingsDirectory();
      if (hasValidSearchQuery()) runPathSearch();
    };

    $('#chk-exclude-hell').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-exclude-extreme').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-exclude-random').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-verified-only').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-no-revisit').addEventListener('change', syncFiltersAndRefresh);

    // Reverse & Clear buttons: Ordered / Unordered / Clear Target & Waypoints (keeps Start)
    $('#btn-reverse-ordered').addEventListener('click', () => {
      if (state.orderedWaypoints.length < 2) return;
      state.orderedWaypoints.reverse();
      renderWaypointChips();
      showToast('已反轉依序必經順序');
      if (hasValidSearchQuery()) runPathSearch();
    });

    $('#btn-clear-ordered').addEventListener('click', () => {
      if (state.orderedWaypoints.length === 0) return;
      state.orderedWaypoints = [];
      renderWaypointChips();
      showToast('已清除所有依序必經樓層');
      if (hasValidSearchQuery()) runPathSearch();
      else resetResultsToEmptyHero();
    });

    $('#btn-clear-unordered').addEventListener('click', () => {
      if (state.unorderedWaypoints.length === 0) return;
      state.unorderedWaypoints = [];
      renderWaypointChips();
      showToast('已清除所有任意必經樓層');
      if (hasValidSearchQuery()) runPathSearch();
      else resetResultsToEmptyHero();
    });

    $('#btn-clear-all').addEventListener('click', () => {
      if (!state.target && state.orderedWaypoints.length === 0 && state.unorderedWaypoints.length === 0) return;
      state.orderedWaypoints = [];
      state.unorderedWaypoints = [];
      setTargetLevel(null, true);
      renderWaypointChips();
      resetResultsToEmptyHero();
      showToast('已清除終點與所有必經樓層（保留起點）');
    });

    // Search & Swap buttons
    $('#btn-search').addEventListener('click', runPathSearch);
    $('#btn-swap').addEventListener('click', () => {
      if (!state.startLevel || !state.target || state.target.type !== 'level') return;
      const oldStart = state.startLevel;
      const oldTarget = state.target.level;
      state.target = null;
      setStartLevel(oldTarget, true);
      setTargetLevel(oldStart, true);
      runPathSearch();
    });

    // Reload / Retry
    $('#btn-refresh').addEventListener('click', () => loadData(true));
    $('#btn-retry').addEventListener('click', () => loadData(true));

    // Comboboxes
    setupCombobox({
      inputEl: $('#start-input'),
      dropdownEl: $('#start-dropdown'),
      clearBtnEl: $('#start-clear'),
      getItems: (q) => {
        return getVisibleLevels()
          .filter((lv) => {
            if (!q) return true;
            return `${lv.name} ${lv.sortKeyRaw} ${lv.category}`.toLowerCase().includes(q);
          })
          .map((lv) => ({
            type: 'level',
            level: lv.name,
            title: lv.name,
            sub: lv.note ? lv.note.slice(0, 56) : `分類：${lv.category} · 出口 ${lv.outgoing.length}`,
            tagsHtml: `${renderDangerBadgeHtml(lv.danger)}${lv.endings.length > 0 ? `<span class="badge badge-accent">${lv.endings.length}結局</span>` : ''}`,
          }));
      },
      onSelect: (item) => {
        setStartLevel(item.level);
        if (hasValidSearchQuery()) runPathSearch();
      },
      onClear: () => {
        state.startLevel = null;
        updateEndpointPills();
      },
    });

    targetCombobox = setupCombobox({
      inputEl: $('#target-input'),
      dropdownEl: $('#target-dropdown'),
      clearBtnEl: $('#target-clear'),
      ignoreOutsideSelector: '.target-type-pills',
      getItems: (q) => {
        const items = [];
        const wantEndings = state.targetFilter === 'all' || state.targetFilter === 'ending';
        const wantLevels = state.targetFilter === 'all' || state.targetFilter === 'level';

        if (wantEndings) {
          getVisibleEndings()
            .filter((end) => {
              if (!q) return true;
              return `${end.name} ${end.type} ${end.level} ${end.character} ${end.choice}`.toLowerCase().includes(q);
            })
            .forEach((end) => {
              items.push({
                group: '結局目標（Endings）',
                type: 'ending',
                endingId: end.id,
                level: end.level,
                title: end.name,
                sub: `樓層：${end.level}${end.choice ? ` · 選項：${end.choice}` : ''}`,
                tagsHtml: `${renderEndingTypeBadgeHtml(end.type)}${end.verified ? '<span class="badge badge-verified">✓</span>' : ''}`,
              });
            });
        }

        if (wantLevels) {
          getVisibleLevels()
            .filter((lv) => {
              if (lv.name === state.startLevel) return false;
              if (!q) return true;
              return `${lv.name} ${lv.sortKeyRaw} ${lv.category}`.toLowerCase().includes(q);
            })
            .forEach((lv) => {
              items.push({
                group: '樓層目標（Levels）',
                type: 'level',
                level: lv.name,
                title: lv.name,
                sub: lv.note ? lv.note.slice(0, 56) : `分類：${lv.category} · 入口 ${lv.incoming.length}`,
                tagsHtml: `${renderDangerBadgeHtml(lv.danger)}${lv.endings.length > 0 ? `<span class="badge badge-accent">${lv.endings.length}結局</span>` : ''}`,
              });
            });
        }

        return items;
      },
      onSelect: (item) => {
        const ok = item.type === 'ending' ? setTargetEnding(item.endingId) : setTargetLevel(item.level);
        if (ok && hasValidSearchQuery()) runPathSearch();
      },
      onClear: () => {
        state.target = null;
        updateEndpointPills();
        if (hasValidSearchQuery()) runPathSearch();
      },
    });

    // Ordered & Unordered Waypoints Comboboxes (exclude already-assigned start/target/waypoints)
    const levelItemsForWaypointQuery = (q) => {
      const used = new Set([
        ...(state.startLevel ? [state.startLevel] : []),
        ...(state.target ? [state.target.level] : []),
        ...state.orderedWaypoints,
        ...state.unorderedWaypoints,
      ]);
      return getVisibleLevels()
        .filter((lv) => !used.has(lv.name))
        .filter((lv) => !q || `${lv.name} ${lv.sortKeyRaw} ${lv.category}`.toLowerCase().includes(q))
        .map((lv) => ({
          type: 'level',
          level: lv.name,
          title: lv.name,
          sub: lv.note ? lv.note.slice(0, 52) : `分類：${lv.category}`,
          tagsHtml: renderDangerBadgeHtml(lv.danger),
        }));
    };

    setupCombobox({
      inputEl: $('#ordered-input'),
      dropdownEl: $('#ordered-dropdown'),
      clearBtnEl: null,
      getItems: levelItemsForWaypointQuery,
      onSelect: (item) => {
        $('#ordered-input').value = '';
        addOrderedWaypoint(item.level);
      },
    });

    setupCombobox({
      inputEl: $('#unordered-input'),
      dropdownEl: $('#unordered-dropdown'),
      clearBtnEl: null,
      getItems: levelItemsForWaypointQuery,
      onSelect: (item) => {
        $('#unordered-input').value = '';
        addUnorderedWaypoint(item.level);
      },
    });

    // Unified Cross-Zone Drag-and-Drop across Start / Target / Ordered / Unordered
    const searchCard = $('.search-card');
    let dragPayload = null; // { role: 'start'|'target'|'ordered'|'unordered', idx: number, level: string }
    let ordDropIdx = -1;
    let ordDropBefore = true;

    const clearAllDragStyles = () => {
      searchCard
        .querySelectorAll('.dragging, .drop-zone-over, .drag-over-before, .drag-over-after')
        .forEach((el) =>
          el.classList.remove('dragging', 'drop-zone-over', 'drag-over-before', 'drag-over-after')
        );
    };

    searchCard.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.js-drag-item');
      if (!item || e.target.closest('button')) {
        if (e.target.closest('.waypoint-chip')) e.preventDefault();
        return;
      }
      const role = item.dataset.dragRole;
      const level = item.dataset.level;
      if (!role || !level) return;
      dragPayload = {
        role,
        idx: item.dataset.idx !== undefined ? Number(item.dataset.idx) : -1,
        level,
      };
      item.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', level);
    });

    searchCard.addEventListener('dragover', (e) => {
      if (!dragPayload) return;
      const zoneEl = e.target.closest('[data-drop-zone]');
      if (!zoneEl) return;

      const toZone = zoneEl.dataset.dropZone;
      // Ignore dropping back onto same non-ordered zone (start->start, target->target, unordered->unordered)
      if (toZone === dragPayload.role && toZone !== 'ordered') return;

      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';

      searchCard
        .querySelectorAll('.drop-zone-over, .drag-over-before, .drag-over-after')
        .forEach((el) => el.classList.remove('drop-zone-over', 'drag-over-before', 'drag-over-after'));

      if (toZone !== dragPayload.role) {
        zoneEl.classList.add('drop-zone-over');
      }

      if (toZone === 'ordered') {
        const chip = e.target.closest('.waypoint-chip.ordered');
        if (chip) {
          const idx = Number(chip.dataset.idx);
          if (dragPayload.role === 'ordered' && idx === dragPayload.idx) {
            ordDropIdx = -1;
            return;
          }
          const rect = chip.getBoundingClientRect();
          ordDropBefore = e.clientX < rect.left + rect.width / 2;
          ordDropIdx = idx;
          chip.classList.add(ordDropBefore ? 'drag-over-before' : 'drag-over-after');
        } else {
          ordDropIdx = state.orderedWaypoints.length;
          ordDropBefore = true;
        }
      } else {
        ordDropIdx = -1;
      }
    });

    searchCard.addEventListener('drop', (e) => {
      if (!dragPayload) return;
      const zoneEl = e.target.closest('[data-drop-zone]');
      if (!zoneEl) {
        clearAllDragStyles();
        dragPayload = null;
        return;
      }
      e.preventDefault();

      const from = dragPayload;
      const toZone = zoneEl.dataset.dropZone;
      let changed = false;

      if (toZone === 'ordered') {
        let insertIdx =
          ordDropIdx >= 0 && ordDropIdx < state.orderedWaypoints.length
            ? ordDropBefore
              ? ordDropIdx
              : ordDropIdx + 1
            : state.orderedWaypoints.length;

        if (from.role === 'ordered') {
          const [moved] = state.orderedWaypoints.splice(from.idx, 1);
          if (from.idx < insertIdx) insertIdx--;
          state.orderedWaypoints.splice(insertIdx, 0, moved);
          changed = insertIdx !== from.idx;
        } else if (from.role === 'unordered') {
          if (state.orderedWaypoints.length >= MAX_ORDERED) {
            showToast(`依序必經樓層最多可設定 ${MAX_ORDERED} 個`);
          } else {
            state.unorderedWaypoints.splice(from.idx, 1);
            state.orderedWaypoints.splice(insertIdx, 0, from.level);
            showToast(`已移至依序必經：${from.level}`);
            changed = true;
          }
        } else if (from.role === 'target') {
          if (from.level === state.startLevel) {
            showToast(`「${from.level}」已是出發樓層，不可移入依序必經`);
          } else if (state.orderedWaypoints.length >= MAX_ORDERED) {
            showToast(`依序必經樓層最多可設定 ${MAX_ORDERED} 個`);
          } else {
            setTargetLevel(null, true);
            state.orderedWaypoints.splice(insertIdx, 0, from.level);
            showToast(`已從最終目標移至依序必經：${from.level}`);
            changed = true;
          }
        } else if (from.role === 'start') {
          const targetChip = e.target.closest('.waypoint-chip.ordered');
          if (targetChip) {
            const swapIdx = Number(targetChip.dataset.idx);
            const swappedLv = state.orderedWaypoints[swapIdx];
            state.orderedWaypoints[swapIdx] = from.level;
            setStartLevel(swappedLv, true);
            showToast(`已對調起點與依序必經：${swappedLv} ⇄ ${from.level}`);
            changed = true;
          } else if (state.orderedWaypoints.length >= MAX_ORDERED) {
            showToast(`依序必經樓層最多可設定 ${MAX_ORDERED} 個`);
          } else {
            setStartLevel(null, true);
            state.orderedWaypoints.splice(insertIdx, 0, from.level);
            showToast(`已移至依序必經：${from.level}（請重新選擇出發樓層）`);
            changed = true;
          }
        }
      } else if (toZone === 'unordered') {
        if (from.role === 'ordered') {
          if (state.unorderedWaypoints.length >= MAX_UNORDERED) {
            showToast(`任意必經樓層最多可設定 ${MAX_UNORDERED} 個`);
          } else {
            state.orderedWaypoints.splice(from.idx, 1);
            state.unorderedWaypoints.push(from.level);
            showToast(`已移至任意必經：${from.level}`);
            changed = true;
          }
        } else if (from.role === 'target') {
          if (from.level === state.startLevel) {
            showToast(`「${from.level}」已是出發樓層，不可移入任意必經`);
          } else if (state.unorderedWaypoints.length >= MAX_UNORDERED) {
            showToast(`任意必經樓層最多可設定 ${MAX_UNORDERED} 個`);
          } else {
            setTargetLevel(null, true);
            state.unorderedWaypoints.push(from.level);
            showToast(`已從最終目標移至任意必經：${from.level}`);
            changed = true;
          }
        } else if (from.role === 'start') {
          const targetChip = e.target.closest('.waypoint-chip.unordered');
          if (targetChip) {
            const swapIdx = Number(targetChip.dataset.idx);
            const swappedLv = state.unorderedWaypoints[swapIdx];
            state.unorderedWaypoints[swapIdx] = from.level;
            setStartLevel(swappedLv, true);
            showToast(`已對調起點與任意必經：${swappedLv} ⇄ ${from.level}`);
            changed = true;
          } else if (state.unorderedWaypoints.length >= MAX_UNORDERED) {
            showToast(`任意必經樓層最多可設定 ${MAX_UNORDERED} 個`);
          } else {
            setStartLevel(null, true);
            state.unorderedWaypoints.push(from.level);
            showToast(`已移至任意必經：${from.level}（請重新選擇出發樓層）`);
            changed = true;
          }
        }
      } else if (toZone === 'target') {
        const oldTargetLv = state.target && state.target.type === 'level' ? state.target.level : null;
        if (from.role === 'ordered') {
          state.orderedWaypoints.splice(from.idx, 1);
          if (oldTargetLv && oldTargetLv !== state.startLevel) {
            state.orderedWaypoints.splice(from.idx, 0, oldTargetLv);
            showToast(`已將「${from.level}」設為終點，原終點「${oldTargetLv}」換回依序必經`);
          } else {
            showToast(`已將「${from.level}」設為最終目標`);
          }
          setTargetLevel(from.level, true);
          changed = true;
        } else if (from.role === 'unordered') {
          state.unorderedWaypoints.splice(from.idx, 1);
          if (oldTargetLv && oldTargetLv !== state.startLevel) {
            state.unorderedWaypoints.splice(from.idx, 0, oldTargetLv);
            showToast(`已將「${from.level}」設為終點，原終點「${oldTargetLv}」換回任意必經`);
          } else {
            showToast(`已將「${from.level}」設為最終目標`);
          }
          setTargetLevel(from.level, true);
          changed = true;
        } else if (from.role === 'start') {
          if (oldTargetLv) {
            state.target = null;
            setStartLevel(oldTargetLv, true);
            setTargetLevel(from.level, true);
            showToast(`已對調起點與終點：${oldTargetLv} ⇄ ${from.level}`);
          } else {
            setStartLevel(null, true);
            setTargetLevel(from.level, true);
            showToast(`已移至最終目標：${from.level}（請重新選擇出發樓層）`);
          }
          changed = true;
        }
      } else if (toZone === 'start') {
        const oldStart = state.startLevel;
        if (from.role === 'ordered') {
          state.orderedWaypoints.splice(from.idx, 1);
          if (oldStart) state.orderedWaypoints.splice(from.idx, 0, oldStart);
          setStartLevel(from.level, true);
          showToast(oldStart ? `已對調起點與依序必經：${from.level} ⇄ ${oldStart}` : `已設為起點：${from.level}`);
          changed = true;
        } else if (from.role === 'unordered') {
          state.unorderedWaypoints.splice(from.idx, 1);
          if (oldStart) state.unorderedWaypoints.splice(from.idx, 0, oldStart);
          setStartLevel(from.level, true);
          showToast(oldStart ? `已對調起點與任意必經：${from.level} ⇄ ${oldStart}` : `已設為起點：${from.level}`);
          changed = true;
        } else if (from.role === 'target') {
          if (from.level === oldStart) {
            showToast(`「${from.level}」已是出發樓層`);
          } else {
            setTargetLevel(null, true);
            setStartLevel(from.level, true);
            if (oldStart) setTargetLevel(oldStart, true);
            showToast(oldStart ? `已對調起點與終點：${from.level} ⇄ ${oldStart}` : `已設為起點：${from.level}`);
            changed = true;
          }
        }
      }

      if (changed) {
        renderWaypointChips();
        updateEndpointPills();
        if (hasValidSearchQuery()) runPathSearch();
      }

      clearAllDragStyles();
      dragPayload = null;
      ordDropIdx = -1;
    });

    searchCard.addEventListener('dragend', () => {
      clearAllDragStyles();
      dragPayload = null;
      ordDropIdx = -1;
    });

    // Directory Filters
    $('#levels-search').addEventListener('input', renderLevelsDirectory);
    $('#levels-danger-filter').addEventListener('change', renderLevelsDirectory);
    $('#levels-category-filter').addEventListener('change', renderLevelsDirectory);
    $('#levels-has-ending').addEventListener('change', renderLevelsDirectory);
    $('#levels-verified-only').addEventListener('change', renderLevelsDirectory);

    $('#endings-search').addEventListener('input', renderEndingsDirectory);
    $('#endings-type-filter').addEventListener('change', renderEndingsDirectory);
    $('#endings-verified-only').addEventListener('change', renderEndingsDirectory);

    function togglePathCard(card) {
      if (!card) return;
      const timeline = card.querySelector('.timeline');
      if (!timeline) return;
      const opening = timeline.hidden;
      if (opening && timeline.dataset.rendered !== 'true' && state.lastResults) {
        const listId = card.dataset.listId;
        const idx = Number(card.dataset.pathIdx);
        const path = state.lastResults[listId]?.[idx];
        if (path) {
          timeline.innerHTML = renderTimelineHtml(path, state.lastResults.endingObj);
          timeline.dataset.rendered = 'true';
        }
      }
      timeline.hidden = !opening;
      card.classList.toggle('open', opening);
      const summary = card.querySelector('.path-card-summary');
      if (summary) summary.setAttribute('aria-expanded', String(opening));
      const label = card.querySelector('.js-toggle-label');
      if (label) label.textContent = opening ? '收合節點' : '展開節點';
    }

    // Event delegation for dynamic elements (expand path card, level nodes, alt edges, copy, quick set)
    document.body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button')) return;
      const summary = e.target.closest('.path-card-summary.js-toggle-path');
      if (summary) {
        e.preventDefault();
        togglePathCard(summary.closest('.path-card'));
      }
    });

    document.body.addEventListener('click', (e) => {
      // Copy route walkthrough (handle before summary toggle so clicking copy doesn't expand/collapse)
      const copyBtn = e.target.closest('.js-copy-path');
      if (copyBtn && state.lastResults) {
        e.stopPropagation();
        const listId = copyBtn.dataset.listId;
        const idx = Number(copyBtn.dataset.pathIdx);
        const path = state.lastResults[listId]?.[idx];
        if (path) {
          const text = buildPlainTextWalkthrough(path, idx + 1, state.lastResults.endingObj);
          navigator.clipboard
            ?.writeText(text)
            .then(() => showToast('已複製路線文字攻略至剪貼簿'))
            .catch(() => showToast('無法存取剪貼簿，請手動選取複製'));
        }
        return;
      }

      // Toggle entire path card timeline
      const pathToggle = e.target.closest('.js-toggle-path');
      if (pathToggle) {
        togglePathCard(pathToggle.closest('.path-card'));
        return;
      }

      // Toggle level node accordion
      const nodeTrigger = e.target.closest('.level-node-trigger');
      if (nodeTrigger) {
        const node = nodeTrigger.closest('.level-node');
        const details = node.querySelector('.level-node-details');
        if (details) {
          const opening = details.hidden;
          details.hidden = !opening;
          node.classList.toggle('open', opening);
          nodeTrigger.setAttribute('aria-expanded', String(opening));
        }
        return;
      }

      // Toggle parallel alternative edges
      const altBtn = e.target.closest('.js-toggle-alts');
      if (altBtn) {
        const list = altBtn.nextElementSibling;
        if (list) {
          const opening = list.hidden;
          list.hidden = !opening;
          altBtn.setAttribute('aria-expanded', String(opening));
          altBtn.textContent = opening
            ? '－ 收合其餘走法'
            : `＋ 展開同樓層轉換的其餘 ${list.children.length} 種走法`;
        }
        return;
      }

      // Share URL
      const shareBtn = e.target.closest('.js-share-url');
      if (shareBtn) {
        navigator.clipboard
          ?.writeText(window.location.href)
          .then(() => showToast('已複製路線分享連結'))
          .catch(() => showToast('已更新網址列，可直接複製網址分享'));
        return;
      }

      // Waypoint chip actions: move / delete ordered, delete unordered
      const ordMove = e.target.closest('.js-ord-move');
      if (ordMove) {
        const idx = Number(ordMove.dataset.idx);
        const dir = Number(ordMove.dataset.dir);
        const next = idx + dir;
        if (next >= 0 && next < state.orderedWaypoints.length) {
          [state.orderedWaypoints[idx], state.orderedWaypoints[next]] = [
            state.orderedWaypoints[next],
            state.orderedWaypoints[idx],
          ];
          renderWaypointChips();
          if (hasValidSearchQuery()) runPathSearch();
        }
        return;
      }

      const ordDel = e.target.closest('.js-ord-del');
      if (ordDel) {
        const idx = Number(ordDel.dataset.idx);
        state.orderedWaypoints.splice(idx, 1);
        renderWaypointChips();
        if (hasValidSearchQuery()) runPathSearch();
        else resetResultsToEmptyHero();
        return;
      }

      const unordDel = e.target.closest('.js-unord-del');
      if (unordDel) {
        const idx = Number(unordDel.dataset.idx);
        state.unorderedWaypoints.splice(idx, 1);
        renderWaypointChips();
        if (hasValidSearchQuery()) runPathSearch();
        else resetResultsToEmptyHero();
        return;
      }

      // Pagination button
      const pageBtn = e.target.closest('.js-page-btn');
      if (pageBtn && !pageBtn.disabled && state.lastResults) {
        const listId = pageBtn.dataset.listId;
        const nextPage = Number(pageBtn.dataset.page);
        if (listId && Number.isFinite(nextPage)) {
          state.pages[listId] = nextPage;
          renderCurrentResults();
          const summary = $('#results-container');
          if (summary) summary.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }

      // Progressive Load-More button (dynamic multiple of pageSize, min batch 20, capped at 500)
      const loadMoreBtn = e.target.closest('.js-load-more');
      if (loadMoreBtn && state.currentK < MAX_K) {
        const prevK = getCurrentK();
        state.currentK = getNextK(prevK);
        // If previous routes already filled at least one page, jump straight to the page where new routes begin
        const jumpIdx = prevK >= state.pageSize ? prevK : null;
        runPathSearch({ preserveLadder: true, jumpToIndex: jumpIdx });
        if (jumpIdx !== null) {
          const summary = $('#results-container');
          if (summary) summary.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }

      // Quick Add Ordered / Unordered Waypoint from directory or level node
      const addOrdBtn = e.target.closest('.js-add-ordered');
      if (addOrdBtn) {
        const lvName = addOrdBtn.dataset.level;
        if (addOrderedWaypoint(lvName)) {
          showToast(`已加入依序必經（第 ${state.orderedWaypoints.length} 站）：${lvName}`);
        }
        return;
      }

      const addUnordBtn = e.target.closest('.js-add-unordered');
      if (addUnordBtn) {
        const lvName = addUnordBtn.dataset.level;
        if (addUnorderedWaypoint(lvName)) {
          showToast(`已加入任意必經（共 ${state.unorderedWaypoints.length} 個）：${lvName}`);
        }
        return;
      }

      // Quick Set Start
      const setStartBtn = e.target.closest('.js-set-start');
      if (setStartBtn) {
        const lvName = setStartBtn.dataset.level;
        setStartLevel(lvName);
        switchTab('pathfinder');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        showToast(`已設為起點：${lvName}`);
        if (hasValidSearchQuery()) runPathSearch();
        return;
      }

      // Quick Set Target Level
      const setTargetBtn = e.target.closest('.js-set-target');
      if (setTargetBtn) {
        const lvName = setTargetBtn.dataset.level;
        if (setTargetLevel(lvName)) {
          switchTab('pathfinder');
          window.scrollTo({ top: 0, behavior: 'smooth' });
          if (hasValidSearchQuery()) runPathSearch();
        }
        return;
      }

      // Quick Navigate to Ending
      const navEndBtn = e.target.closest('.js-nav-ending');
      if (navEndBtn) {
        const endId = navEndBtn.dataset.endingId;
        setTargetEnding(endId);
        if (!state.startLevel && state.db.levelsByName.has('Lv0 大廳')) {
          setStartLevel('Lv0 大廳');
        }
        switchTab('pathfinder');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        runPathSearch();
      }
    });
  }

  function updateCounts() {
    if (!state.db) return;
    const visLevels = getVisibleLevels().length;
    const visEndings = getVisibleEndings().length;
    $('#stat-levels').textContent = String(visLevels);
    $('#stat-edges').textContent = String(state.db.edges.length);
    $('#stat-endings').textContent = String(visEndings);
    $('#tab-count-levels').textContent = String(visLevels);
    $('#tab-count-endings').textContent = String(visEndings);
    $('#hell-count-hint').textContent = state.db.hellCount > 0 ? `(${state.db.hellCount}層)` : '';
  }

  // ========================================================================
  // Data Loading
  // ========================================================================

  async function loadData(isManualRefresh = false) {
    const loadingPanel = $('#loading-panel');
    const errorPanel = $('#error-panel');
    const statusDot = $('#status-dot');
    const statusText = $('#api-status-text');
    const refreshBtn = $('#btn-refresh');

    refreshBtn.classList.add('spinning');
    statusDot.className = 'status-dot loading';
    statusText.textContent = isManualRefresh ? '正在重新同步最新資料…' : '正在連線至後室資料庫…';

    if (!state.db) {
      loadingPanel.hidden = false;
      errorPanel.hidden = true;
      $$('.tab-view').forEach((v) => (v.hidden = true));
    }

    try {
      const res = await fetch(API_URL, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP 錯誤（狀態碼 ${res.status}）`);
      }
      const raw = await res.json();
      if (!raw || !raw.sheets || !Array.isArray(raw.sheets.Levels)) {
        throw new Error('API 回傳格式不符合預期（缺少 sheets.Levels 資料）');
      }

      state.db = normalizeDatabase(raw);

      statusDot.className = 'status-dot online';
      statusText.textContent = `資料已同步 · 更新時間：${formatDateTime(state.db.updatedAt)}`;
      $('#header-stats').hidden = false;
      loadingPanel.hidden = true;
      errorPanel.hidden = true;

      // Footer sheets summary (shows extensibility for Events/Quests/Equips)
      const extraSummary = Object.entries(state.db.extras)
        .map(([k, rows]) => `${k}: ${rows.length}`)
        .join(' · ');
      $('#footer-sheets-status').textContent = extraSummary
        ? `擴充資料表狀態：${extraSummary}`
        : '';

      updateCounts();
      populateEndingTypeFilter();
      renderQuickExamples();
      renderLevelsDirectory();
      renderEndingsDirectory();
      renderExtrasTab();

      switchTab(state.activeTab);

      if (!isManualRefresh) {
        applyUrlParamsIfPresent();
      } else {
        showToast('已同步最新攻略資料庫');
        if (hasValidSearchQuery()) runPathSearch({ preserveLadder: true });
      }
    } catch (err) {
      statusDot.className = 'status-dot error';
      statusText.textContent = '資料庫載入失敗';
      if (!state.db) {
        loadingPanel.hidden = true;
        errorPanel.hidden = false;
        $('#error-message').textContent = `錯誤詳情：${err.message || err}。請確認網路連線或稍後重試。`;
      } else {
        showToast(`重新同步失敗：${err.message}`);
      }
    } finally {
      refreshBtn.classList.remove('spinning');
    }
  }

  // Expose pure functions for optional automated testing in Node.js environments
  if (typeof window !== 'undefined') {
    window.__HulinRPG = {
      normalizeDatabase,
      findKShortestPaths,
      DEFAULT_WEIGHTS,
      state,
    };
  }

  // Bootstrap
  document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    bindEvents();
    loadData(false);
  });
})();
