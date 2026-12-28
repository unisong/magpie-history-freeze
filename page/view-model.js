(function () {
  'use strict';

  const THEME_MODES = Object.freeze(['auto', 'light', 'dark']);
  const THEME_STORAGE_KEY = 'taaf-history-freeze-theme';
  const PIN_STORAGE_KEY = 'taaf-history-freeze-pin-enabled';
  const FILTER_MODES = Object.freeze(['all', 'enabled', 'disabled', 'dirty']);

  const THEME_LABELS = Object.freeze({
    auto: '跟随系统',
    light: '浅色',
    dark: '深色',
  });

  const THEME_SHORT_LABELS = Object.freeze({
    auto: '自动',
    light: '浅色',
    dark: '深色',
  });

  const METRIC_LABELS = Object.freeze({
    model_turns: '模型轮数',
    model_items: '模型条目',
    total_items: '总条数',
    estimated_tokens: '估算 Token',
  });

  const DEFAULT_POLICY = Object.freeze({
    measuredLimit: 100,
    primaryMetric: 'model_turns',
    maxBlockTextBytes: 24 * 1024,
    hardTotalItems: null,
    hardSingleMsgBytes: null,
    hardBodyBytes: null,
    hardTokenLimit: null,
  });

  const POLICY_PRESETS = Object.freeze([
    Object.freeze({ id: 'standard-100', label: '标准百轮', limit: 100, desc: '65 轮默认触发 · 留 25 轮尾部' }),
    Object.freeze({ id: 'strict-80', label: '严格防爆', limit: 80, desc: '52 轮提早折叠 · 留 20 轮尾部' }),
    Object.freeze({ id: 'long-120', label: '长尾保真', limit: 120, desc: '78 轮触发 · 留 30 轮原生尾' }),
  ]);

  function positiveInt(value, fallback = null) {
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : fallback;
  }

  function normalizeThemeMode(value) {
    return typeof value === 'string' && THEME_MODES.includes(value) ? value : 'auto';
  }

  function resolveEffectiveTheme(mode, systemPrefersDark = false) {
    const current = normalizeThemeMode(mode);
    if (current === 'dark') return 'dark';
    if (current === 'light') return 'light';
    return systemPrefersDark ? 'dark' : 'light';
  }

  function nextThemeMode(mode, systemPrefersDark = false) {
    const current = normalizeThemeMode(mode);
    if (systemPrefersDark) {
      return current === 'auto' ? 'light' : current === 'light' ? 'dark' : 'auto';
    }
    return current === 'auto' ? 'dark' : current === 'dark' ? 'light' : 'auto';
  }

  function themeMeta(mode, effectiveTheme, systemPrefersDark = effectiveTheme === 'dark') {
    const current = normalizeThemeMode(mode);
    const resolved = effectiveTheme === 'dark' ? 'dark' : 'light';
    const next = nextThemeMode(current, systemPrefersDark);
    const nextLabel = THEME_LABELS[next];
    const shortLabel = THEME_SHORT_LABELS[current];
    const tooltip = current === 'auto'
      ? `主题：跟随电脑系统（当前${resolved === 'dark' ? '深色' : '浅色'}）· 点击切换为${nextLabel}`
      : `主题：固定${THEME_LABELS[current]} · 点击切换为${nextLabel}`;
    return { mode: current, effectiveTheme: resolved, nextMode: next, shortLabel, tooltip };
  }

  function normalizeFilterMode(value) {
    return typeof value === 'string' && FILTER_MODES.includes(value) ? value : 'all';
  }

  function compareProviders(a, b) {
    const byName = (a.name || a.id).localeCompare(b.name || b.id, 'zh-CN', { sensitivity: 'base' });
    return byName !== 0 ? byName : a.id.localeCompare(b.id);
  }

  function buildProviderRows({
    providers = [],
    savedSet = new Set(),
    draftSet = new Set(),
    anchorSet = savedSet,
    pinEnabledFirst = true,
    filterMode = 'all',
    query = '',
  } = {}) {
    const mode = normalizeFilterMode(filterMode);
    const activeIds = new Set();
    const byId = new Map();

    for (const item of Array.isArray(providers) ? providers : []) {
      if (!item || typeof item.id !== 'string' || !item.id) continue;
      activeIds.add(item.id);
      byId.set(item.id, {
        id: item.id,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id,
        missing: false,
      });
    }

    for (const id of savedSet) {
      if (typeof id === 'string' && id && !byId.has(id)) {
        byId.set(id, { id, name: id, missing: true });
      }
    }
    for (const id of draftSet) {
      if (typeof id === 'string' && id && !byId.has(id)) {
        byId.set(id, { id, name: id, missing: !activeIds.has(id) });
      }
    }

    const rows = [...byId.values()].map((item) => {
      const saved = savedSet.has(item.id);
      const checked = draftSet.has(item.id);
      const dirty = checked !== saved;
      const dirtyKind = !dirty ? null : checked ? 'enable' : 'disable';
      const pinnedGroup = anchorSet.has(item.id) ? 'pinned' : 'rest';
      return {
        ...item,
        saved,
        checked,
        dirty,
        dirtyKind,
        pinnedGroup,
        searchText: `${item.name} ${item.id}`.toLowerCase(),
      };
    });

    rows.sort((a, b) => {
      if (pinEnabledFirst) {
        const groupDiff = (b.pinnedGroup === 'pinned' ? 1 : 0) - (a.pinnedGroup === 'pinned' ? 1 : 0);
        if (groupDiff !== 0) return groupDiff;
      }
      return compareProviders(a, b);
    });

    const counts = {
      totalCount: rows.length,
      enabledCount: 0,
      disabledCount: 0,
      dirtyCount: 0,
      enableDiffCount: 0,
      disableDiffCount: 0,
      pinnedCount: 0,
      restCount: 0,
    };

    for (const row of rows) {
      if (row.checked) counts.enabledCount++;
      else counts.disabledCount++;
      if (row.dirty) {
        counts.dirtyCount++;
        if (row.dirtyKind === 'enable') counts.enableDiffCount++;
        else counts.disableDiffCount++;
      }
      if (row.pinnedGroup === 'pinned') counts.pinnedCount++;
      else counts.restCount++;
    }

    const normalizedQuery = String(query ?? '').trim().toLowerCase();
    const visibleRows = rows.filter((row) => {
      if (mode === 'enabled' && !row.checked) return false;
      if (mode === 'disabled' && row.checked) return false;
      if (mode === 'dirty' && !row.dirty) return false;
      if (normalizedQuery && !row.searchText.includes(normalizedQuery)) return false;
      return true;
    });

    const visiblePinned = visibleRows.filter((row) => row.pinnedGroup === 'pinned').length;
    const visibleRest = visibleRows.length - visiblePinned;
    const showGroupHeaders = Boolean(
      pinEnabledFirst && mode === 'all' && !normalizedQuery && visiblePinned > 0 && visibleRest > 0
    );

    return {
      rows,
      visibleRows,
      counts,
      showGroupHeaders,
      visiblePinned,
      visibleRest,
    };
  }

  function normalizePolicy(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const limit = positiveInt(src.measuredLimit, DEFAULT_POLICY.measuredLimit);
    return {
      measuredLimit: limit >= 6 ? limit : DEFAULT_POLICY.measuredLimit,
      primaryMetric: Object.hasOwn(METRIC_LABELS, src.primaryMetric)
        ? src.primaryMetric
        : DEFAULT_POLICY.primaryMetric,
      maxBlockTextBytes: positiveInt(src.maxBlockTextBytes, DEFAULT_POLICY.maxBlockTextBytes),
      hardTotalItems: positiveInt(src.hardTotalItems, null),
      hardSingleMsgBytes: positiveInt(src.hardSingleMsgBytes, null),
      hardBodyBytes: positiveInt(src.hardBodyBytes, null),
      hardTokenLimit: positiveInt(src.hardTokenLimit, null),
    };
  }

  function policiesEqual(a, b) {
    return Object.keys(DEFAULT_POLICY).every((key) => a[key] === b[key]);
  }

  function isPolicyCustomized(policy) {
    return !policiesEqual(policy, DEFAULT_POLICY);
  }

  function serializePolicy(policy) {
    const out = {};
    if (policy.measuredLimit !== DEFAULT_POLICY.measuredLimit) out.measuredLimit = policy.measuredLimit;
    if (policy.primaryMetric !== DEFAULT_POLICY.primaryMetric) out.primaryMetric = policy.primaryMetric;
    if (policy.maxBlockTextBytes !== DEFAULT_POLICY.maxBlockTextBytes) out.maxBlockTextBytes = policy.maxBlockTextBytes;
    if (policy.hardTotalItems) out.hardTotalItems = policy.hardTotalItems;
    if (policy.hardSingleMsgBytes) out.hardSingleMsgBytes = policy.hardSingleMsgBytes;
    if (policy.hardBodyBytes) out.hardBodyBytes = policy.hardBodyBytes;
    if (policy.hardTokenLimit) out.hardTokenLimit = policy.hardTokenLimit;
    return out;
  }

  function derivePreview(policy) {
    const limit = Math.max(6, positiveInt(policy?.measuredLimit, DEFAULT_POLICY.measuredLimit));
    const blockBytes = positiveInt(policy?.maxBlockTextBytes, DEFAULT_POLICY.maxBlockTextBytes);
    const safePeak = Math.max(3, Math.floor(limit * 0.65));
    const hardPeak = Math.max(safePeak, Math.min(limit - 1, Math.floor(limit * 0.9)));
    const keepMin = Math.min(Math.max(2, Math.floor(limit * 0.25)), Math.max(2, safePeak - 1));
    const keepFloor = Math.min(keepMin, Math.max(2, Math.floor(limit * 0.15)));
    const blockSize = Math.max(1, safePeak - keepMin);
    const anchorBytes = Math.min(
      12 * 1024,
      Math.floor(blockBytes * 0.5),
      policy?.hardSingleMsgBytes ?? Number.MAX_SAFE_INTEGER
    );
    return { limit, safePeak, hardPeak, keepMin, keepFloor, blockSize, anchorBytes };
  }

  function matchingPresetId(policy) {
    if (!policy || policy.primaryMetric !== 'model_turns') return null;
    const hit = POLICY_PRESETS.find((preset) => preset.limit === policy.measuredLimit);
    return hit ? hit.id : null;
  }

  globalThis.HistoryFreezeViewModel = Object.freeze({
    THEME_MODES,
    THEME_STORAGE_KEY,
    PIN_STORAGE_KEY,
    FILTER_MODES,
    THEME_LABELS,
    THEME_SHORT_LABELS,
    METRIC_LABELS,
    DEFAULT_POLICY,
    POLICY_PRESETS,
    positiveInt,
    normalizeThemeMode,
    resolveEffectiveTheme,
    nextThemeMode,
    themeMeta,
    normalizeFilterMode,
    buildProviderRows,
    normalizePolicy,
    policiesEqual,
    isPolicyCustomized,
    serializePolicy,
    derivePreview,
    matchingPresetId,
  });
})();
