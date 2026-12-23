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

  // Application State
  const state = {
    db: null,
    activeTab: 'pathfinder',
    mode: 'hop', // 'hop' | 'cost' | 'compare'
    k: 10,
    startLevel: null, // string (level name)
    target: null, // { type: 'level', level: string } | { type: 'ending', endingId: string, level: string }
    targetFilter: 'all', // 'all' | 'level' | 'ending'
    filters: {
      excludeHell: true,
      excludeExtreme: false,
      excludeRandom: false,
      verifiedOnly: false,
    },
    weights: structuredClone(DEFAULT_WEIGHTS),
    lastResults: null,
    toastTimer: null,
  };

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

  function buildSearchGraph(db, startName, targetName, filters, weights) {
    // Determine allowed nodes
    const allowedNodes = new Set();
    for (const lv of db.levels) {
      if (filters.excludeHell && lv.isHell) continue;
      // Allow extreme danger if it is explicitly the chosen start or target
      if (filters.excludeExtreme && lv.danger === '極度危險' && lv.name !== startName && lv.name !== targetName) {
        continue;
      }
      allowedNodes.add(lv.name);
    }

    // Group parallel edges between (from -> to), evaluate costs, keep best as representative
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

  function dijkstra(adj, start, target, mode, blockedNodes, blockedEdges) {
    if (blockedNodes.has(start) || blockedNodes.has(target)) return null;

    const dist = new Map();
    const prev = new Map(); // node -> { node, transition }
    const visited = new Set();

    // Simple binary min-heap for fast priority queue
    const heap = [];
    const push = (item) => {
      heap.push(item);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].d <= heap[i].d) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        const n = heap.length;
        while (true) {
          let smallest = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < n && heap[l].d < heap[smallest].d) smallest = l;
          if (r < n && heap[r].d < heap[smallest].d) smallest = r;
          if (smallest === i) break;
          [heap[i], heap[smallest]] = [heap[smallest], heap[i]];
          i = smallest;
        }
      }
      return top;
    };

    dist.set(start, 0);
    push({ node: start, d: 0 });

    while (heap.length > 0) {
      const { node, d } = pop();
      if (visited.has(node)) continue;
      visited.add(node);
      if (node === target) break;

      const neighbors = adj.get(node);
      if (!neighbors) continue;

      for (const tr of neighbors) {
        if (blockedNodes.has(tr.to)) continue;
        if (blockedEdges.has(`${node}\u0000${tr.to}`)) continue;

        // Strictly positive weight:
        // - hop mode: prioritize fewest hops, tie-break by lower cost
        // - cost mode: prioritize lowest cost, tie-break by fewest hops
        const w =
          mode === 'hop'
            ? 1 + tr.cost * 1e-6
            : Math.max(0.0001, tr.cost) + 1e-5;

        const nd = d + w;
        const cur = dist.get(tr.to);
        if (cur === undefined || nd < cur) {
          dist.set(tr.to, nd);
          prev.set(tr.to, { node, transition: tr });
          push({ node: tr.to, d: nd });
        }
      }
    }

    if (!dist.has(target)) return null;

    const nodes = [];
    const steps = [];
    let cur = target;
    while (cur !== start) {
      nodes.push(cur);
      const p = prev.get(cur);
      if (!p) return null;
      steps.push(p.transition);
      cur = p.node;
    }
    nodes.push(start);
    nodes.reverse();
    steps.reverse();

    return { nodes, steps, weight: dist.get(target) };
  }

  function summarizePath(db, nodes, steps) {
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

    return {
      nodes,
      steps,
      hops: steps.length,
      totalCost,
      maxDangerRank,
      maxDangerLabel,
      hasCond,
      hasRandom,
      verifiedSteps,
    };
  }

  const MAX_K = 100;

  function clampK(val) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n < 1) return 10;
    return Math.min(MAX_K, n);
  }

  function findKShortestPaths(db, startName, targetName, mode, K, filters, weights) {
    const limitK = clampK(K);
    const { allowedNodes, adj } = buildSearchGraph(db, startName, targetName, filters, weights);

    if (!allowedNodes.has(startName) || !allowedNodes.has(targetName)) {
      return [];
    }

    // 0-hop special case (start === target, e.g., finding an ending on current level)
    if (startName === targetName) {
      return [summarizePath(db, [startName], [])];
    }

    const emptyNodes = new Set();
    const emptyEdges = new Set();
    const first = dijkstra(adj, startName, targetName, mode, emptyNodes, emptyEdges);
    if (!first) return [];

    const A = [first];
    const B = [];
    const seenCandidates = new Set([first.nodes.join('\u0001')]);

    for (let k = 1; k < limitK; k++) {
      const prevPath = A[k - 1];

      for (let i = 0; i < prevPath.nodes.length - 1; i++) {
        const spurNode = prevPath.nodes[i];
        const rootNodes = prevPath.nodes.slice(0, i + 1);
        const rootSteps = prevPath.steps.slice(0, i);

        const blockedEdges = new Set();
        for (const p of A) {
          if (p.nodes.length > i + 1) {
            let samePrefix = true;
            for (let j = 0; j <= i; j++) {
              if (p.nodes[j] !== rootNodes[j]) {
                samePrefix = false;
                break;
              }
            }
            if (samePrefix) {
              blockedEdges.add(`${p.nodes[i]}\u0000${p.nodes[i + 1]}`);
            }
          }
        }

        const blockedNodes = new Set();
        for (let j = 0; j < i; j++) {
          blockedNodes.add(rootNodes[j]);
        }

        const spurPath = dijkstra(adj, spurNode, targetName, mode, blockedNodes, blockedEdges);
        if (!spurPath) continue;

        const totalNodes = rootNodes.concat(spurPath.nodes.slice(1));
        const key = totalNodes.join('\u0001');
        if (seenCandidates.has(key)) continue;
        seenCandidates.add(key);

        const totalSteps = rootSteps.concat(spurPath.steps);
        let rootWeight = 0;
        for (const tr of rootSteps) {
          rootWeight +=
            mode === 'hop'
              ? 1 + tr.cost * 1e-6
              : Math.max(0.0001, tr.cost) + 1e-5;
        }

        B.push({
          nodes: totalNodes,
          steps: totalSteps,
          weight: rootWeight + spurPath.weight,
        });
      }

      if (B.length === 0) break;
      B.sort((a, b) => a.weight - b.weight);
      A.push(B.shift());
    }

    return A.map((p) => summarizePath(db, p.nodes, p.steps));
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
  }) {
    let currentItems = [];
    let highlightIdx = -1;

    function openDropdown() {
      renderDropdown(inputEl.value);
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

    inputEl.addEventListener('input', () => {
      clearBtnEl.hidden = inputEl.value.length === 0;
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
      } else if (e.key === 'Escape') {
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

    clearBtnEl.addEventListener('click', () => {
      inputEl.value = '';
      clearBtnEl.hidden = true;
      onClear();
      inputEl.focus();
      openDropdown();
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest(`#${inputEl.closest('.combobox').id}`)) {
        closeDropdown();
      }
    });

    return { closeDropdown, renderDropdown };
  }

  function updateEndpointPills() {
    const startMeta = $('#start-selected-meta');
    const targetMeta = $('#target-selected-meta');
    const swapBtn = $('#btn-swap');

    if (state.startLevel && state.db.levelsByName.has(state.startLevel)) {
      const lv = state.db.levelsByName.get(state.startLevel);
      const endCount = lv.endings.length;
      startMeta.innerHTML = `
        ${renderDangerBadgeHtml(lv.danger)}
        <span class="badge badge-muted">滿進度 ${lv.maxSteps !== null ? lv.maxSteps : `預設 ${state.weights.defaultSteps}`}</span>
        ${lv.verified ? '<span class="badge badge-verified">✓ 已實測</span>' : ''}
        ${endCount > 0 ? `<span class="badge badge-accent">含 ${endCount} 個結局</span>` : ''}
      `;
    } else {
      startMeta.innerHTML = '<span>請從清單選擇起點樓層</span>';
    }

    if (state.target) {
      if (state.target.type === 'level') {
        const lv = state.db.levelsByName.get(state.target.level);
        if (lv) {
          targetMeta.innerHTML = `
            <span class="badge badge-info">目標樓層</span>
            ${renderDangerBadgeHtml(lv.danger)}
            <span class="badge badge-muted">滿進度 ${lv.maxSteps !== null ? lv.maxSteps : `預設 ${state.weights.defaultSteps}`}</span>
            ${lv.endings.length > 0 ? `<span class="badge badge-accent">含 ${lv.endings.length} 個結局</span>` : ''}
          `;
        }
      } else if (state.target.type === 'ending') {
        const end = state.db.endingsById.get(state.target.endingId);
        if (end) {
          targetMeta.innerHTML = `
            <span class="badge badge-accent">目標結局</span>
            ${renderEndingTypeBadgeHtml(end.type)}
            <span class="badge badge-muted">位於 ${escapeHtml(end.level)}</span>
            ${end.character ? `<span class="badge badge-special">角色：${escapeHtml(end.character)}</span>` : ''}
          `;
        }
      }
    } else {
      targetMeta.innerHTML = '<span>可選擇任意樓層或特定結局作為目標</span>';
    }

    swapBtn.disabled = !(state.startLevel && state.target && state.target.type === 'level');
  }

  function setStartLevel(levelName) {
    state.startLevel = levelName;
    const input = $('#start-input');
    input.value = levelName || '';
    $('#start-clear').hidden = !levelName;
    updateEndpointPills();
  }

  function setTargetLevel(levelName) {
    state.target = levelName ? { type: 'level', level: levelName } : null;
    const input = $('#target-input');
    input.value = levelName || '';
    $('#target-clear').hidden = !levelName;
    updateEndpointPills();
  }

  function setTargetEnding(endingId) {
    const end = state.db.endingsById.get(endingId);
    if (!end) return;
    state.target = { type: 'ending', endingId: end.id, level: end.level };
    const input = $('#target-input');
    input.value = `[${end.type}] ${end.name}（${end.level}）`;
    $('#target-clear').hidden = false;
    updateEndpointPills();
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

  function renderLevelNodeHtml(lvName, idx, totalNodes) {
    const lv = state.db.levelsByName.get(lvName);
    if (!lv) {
      return `<div class="level-node"><div class="level-node-trigger"><span>${escapeHtml(lvName)}</span></div></div>`;
    }
    const isStart = idx === 0;
    const isEnd = idx === totalNodes - 1;
    const indexCls = isStart ? 'is-start' : isEnd ? 'is-end' : '';
    const indexLabel = isStart ? '起' : isEnd ? '終' : String(idx);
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
      timelineHtml += renderLevelNodeHtml(lvName, i, path.nodes.length);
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
        return `<span class="strip-node"><span class="strip-dot" style="background:${dm.dot}"></span>${escapeHtml(name)}</span>${arrow}`;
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

  function renderNoPathBox(startName, targetLabel) {
    const hints = [];
    if (state.filters.verifiedOnly) hints.push('關閉「僅限已實測路徑」（目前多數路線仍在逐步實測校對中）');
    if (state.filters.excludeRandom) hints.push('關閉「排除隨機結果」');
    if (state.filters.excludeExtreme) hints.push('關閉「避開極度危險」');
    if (state.filters.excludeHell) hints.push('若該路線必經純陰間樓層，可嘗試取消「屏蔽純陰間樓層」');

    return `
      <div class="no-results-box">
        <h3>找不到從「${escapeHtml(startName)}」前往「${escapeHtml(targetLabel)}」的可用路徑</h3>
        <p>${
          hints.length > 0
            ? `建議調整篩選條件：${hints.join('、')}。`
            : '在現有資料庫紀錄中，兩者之間目前沒有相連的有向轉換路徑。'
        }</p>
      </div>
    `;
  }

  function runPathSearch() {
    if (!state.db) return;
    const container = $('#results-container');

    if (!state.startLevel || !state.target) {
      showToast('請先選擇起點樓層與目標終點');
      return;
    }

    const startLv = state.db.levelsByName.get(state.startLevel);
    const targetLv = state.db.levelsByName.get(state.target.level);
    const endingObj =
      state.target.type === 'ending' ? state.db.endingsById.get(state.target.endingId) : null;

    if (!startLv || !targetLv) {
      showToast('起點或終點不在目前資料庫中');
      return;
    }

    if (state.filters.excludeHell && (startLv.isHell || targetLv.isHell)) {
      container.innerHTML = `
        <div class="no-results-box">
          <h3>已屏蔽「純陰間」難度樓層</h3>
          <p>你選擇的起點或目標包含「純陰間」難度樓層（${escapeHtml(startLv.isHell ? startLv.name : targetLv.name)}）。如需查詢此路線，請取消勾選上方「屏蔽『純陰間』樓層」。</p>
        </div>
      `;
      return;
    }

    syncUrlParams();

    const targetLabel = endingObj ? `${endingObj.name}（${endingObj.level}）` : targetLv.name;

    if (state.mode === 'compare') {
      const hopPaths = findKShortestPaths(
        state.db,
        startLv.name,
        targetLv.name,
        'hop',
        state.k,
        state.filters,
        state.weights
      );
      const costPaths = findKShortestPaths(
        state.db,
        startLv.name,
        targetLv.name,
        'cost',
        state.k,
        state.filters,
        state.weights
      );
      state.lastResults = { hop: hopPaths, cost: costPaths, endingObj };

      if (hopPaths.length === 0 && costPaths.length === 0) {
        container.innerHTML = renderNoPathBox(startLv.name, targetLabel);
        return;
      }

      container.innerHTML = `
        <div class="results-summary">
          <h2>
            <span>${escapeHtml(startLv.name)}</span>
            <span class="strip-arrow">→</span>
            <span>${escapeHtml(targetLabel)}</span>
          </h2>
          <div class="summary-meta">
            <span>並排對照模式 · 最多前 ${state.k} 條不重複簡單路徑</span>
            <button type="button" class="btn btn-sm btn-ghost js-share-url">複製分享連結</button>
          </div>
        </div>
        <div class="compare-grid">
          <div>
            <div class="compare-column-head">
              <span>依跳數排序（最少轉換優先）</span>
              <span class="badge badge-accent">共 ${hopPaths.length} 條</span>
            </div>
            <div class="path-list">
              ${hopPaths.map((p, i) => renderPathCardHtml(p, i, endingObj, 'hop')).join('')}
            </div>
          </div>
          <div>
            <div class="compare-column-head">
              <span>依成本排序（權重最低優先）</span>
              <span class="badge badge-info">共 ${costPaths.length} 條</span>
            </div>
            <div class="path-list">
              ${costPaths.map((p, i) => renderPathCardHtml(p, i, endingObj, 'cost')).join('')}
            </div>
          </div>
        </div>
      `;
    } else {
      const paths = findKShortestPaths(
        state.db,
        startLv.name,
        targetLv.name,
        state.mode,
        state.k,
        state.filters,
        state.weights
      );
      state.lastResults = { [state.mode]: paths, endingObj };

      if (paths.length === 0) {
        container.innerHTML = renderNoPathBox(startLv.name, targetLabel);
        return;
      }

      const modeText = state.mode === 'hop' ? '依跳數（最少轉換優先）' : '依成本（權重最低優先）';
      container.innerHTML = `
        <div class="results-summary">
          <h2>
            <span>${escapeHtml(startLv.name)}</span>
            <span class="strip-arrow">→</span>
            <span>${escapeHtml(targetLabel)}</span>
            <span class="badge badge-accent">找到 ${paths.length} 條路徑</span>
          </h2>
          <div class="summary-meta">
            <span>${modeText} · 點擊任一條路徑可展開詳細節點與步驟</span>
            <button type="button" class="btn btn-sm btn-ghost js-share-url">複製分享連結</button>
          </div>
        </div>
        <div class="path-list">
          ${paths.map((p, i) => renderPathCardHtml(p, i, endingObj, state.mode)).join('')}
        </div>
      `;
    }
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
    $('#levels-dir-meta').textContent = `顯示 ${filtered.length} / ${totalVisible} 個樓層${
      state.filters.excludeHell && state.db.hellCount > 0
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
            ${
              lv.endings.length > 0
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
          setStartLevel(lv0);
          setTargetEnding(megEnding.id);
          runPathSearch();
        },
      });
    }

    const lv11 = state.db.levels.find((l) => l.name.startsWith('Lv11 '));
    if (lv11) {
      examples.push({
        label: `示範：${lv0} → ${lv11.name}`,
        action: () => {
          setStartLevel(lv0);
          setTargetLevel(lv11.name);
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

      if (mode && ['hop', 'cost', 'compare'].includes(mode)) {
        state.mode = mode;
        $$('.seg-btn').forEach((b) => {
          const active = b.dataset.mode === mode;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
      }

      if (start && state.db.levelsByName.has(start)) {
        setStartLevel(start);
      } else if (state.db.levelsByName.has('Lv0 大廳')) {
        setStartLevel('Lv0 大廳');
      }

      if (target) {
        if (type === 'ending' && state.db.endingsById.has(target)) {
          setTargetEnding(target);
          runPathSearch();
        } else if (state.db.levelsByName.has(target)) {
          setTargetLevel(target);
          runPathSearch();
        }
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
        if (state.startLevel && state.target) runPathSearch();
      });
    });

    // Target type mini pills
    $$('.mini-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.targetFilter = btn.dataset.targetFilter;
        $$('.mini-pill').forEach((b) => b.classList.toggle('active', b === btn));
        const input = $('#target-input');
        input.focus();
      });
    });

    // K count (presets + custom 1..100)
    const selectK = $('#select-k');
    const customKInput = $('#input-k-custom');

    const applyCustomK = () => {
      const raw = Number(customKInput.value);
      const clamped = clampK(raw);
      if (Number.isFinite(raw) && raw > MAX_K) {
        showToast(`上限為 ${MAX_K} 條，已自動調整`);
      }
      customKInput.value = String(clamped);
      state.k = clamped;
      if (state.startLevel && state.target) runPathSearch();
    };

    selectK.addEventListener('change', (e) => {
      if (e.target.value === 'custom') {
        customKInput.hidden = false;
        customKInput.value = String(state.k);
        customKInput.focus();
        customKInput.select();
      } else {
        customKInput.hidden = true;
        state.k = clampK(e.target.value);
        if (state.startLevel && state.target) runPathSearch();
      }
    });

    customKInput.addEventListener('change', applyCustomK);
    customKInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyCustomK();
      }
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
      if (state.startLevel && state.target) runPathSearch();
    });

    // Live update weights
    $('#advanced-settings').addEventListener('change', () => {
      readWeightsFromUI();
      if (state.startLevel && state.target) runPathSearch();
    });

    // Quick filters
    const syncFiltersAndRefresh = () => {
      state.filters.excludeHell = $('#chk-exclude-hell').checked;
      state.filters.excludeExtreme = $('#chk-exclude-extreme').checked;
      state.filters.excludeRandom = $('#chk-exclude-random').checked;
      state.filters.verifiedOnly = $('#chk-verified-only').checked;

      // Refresh header/tab counts and directory views to reflect hell shielding
      updateCounts();
      renderLevelsDirectory();
      renderEndingsDirectory();
      if (state.startLevel && state.target) runPathSearch();
    };

    $('#chk-exclude-hell').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-exclude-extreme').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-exclude-random').addEventListener('change', syncFiltersAndRefresh);
    $('#chk-verified-only').addEventListener('change', syncFiltersAndRefresh);

    // Search & Swap buttons
    $('#btn-search').addEventListener('click', runPathSearch);
    $('#btn-swap').addEventListener('click', () => {
      if (!state.startLevel || !state.target || state.target.type !== 'level') return;
      const oldStart = state.startLevel;
      const oldTarget = state.target.level;
      setStartLevel(oldTarget);
      setTargetLevel(oldStart);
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
        if (state.target) runPathSearch();
      },
      onClear: () => {
        state.startLevel = null;
        updateEndpointPills();
      },
    });

    setupCombobox({
      inputEl: $('#target-input'),
      dropdownEl: $('#target-dropdown'),
      clearBtnEl: $('#target-clear'),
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
        if (item.type === 'ending') setTargetEnding(item.endingId);
        else setTargetLevel(item.level);
        if (state.startLevel) runPathSearch();
      },
      onClear: () => {
        state.target = null;
        updateEndpointPills();
      },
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

      // Quick Set Start
      const setStartBtn = e.target.closest('.js-set-start');
      if (setStartBtn) {
        const lvName = setStartBtn.dataset.level;
        setStartLevel(lvName);
        switchTab('pathfinder');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        showToast(`已設為起點：${lvName}`);
        if (state.target) runPathSearch();
        return;
      }

      // Quick Set Target Level
      const setTargetBtn = e.target.closest('.js-set-target');
      if (setTargetBtn) {
        const lvName = setTargetBtn.dataset.level;
        setTargetLevel(lvName);
        switchTab('pathfinder');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (state.startLevel) runPathSearch();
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
        if (state.startLevel && state.target) runPathSearch();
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
