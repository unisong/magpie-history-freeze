(function () {
  'use strict';

  const {
    THEME_STORAGE_KEY,
    PIN_STORAGE_KEY,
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
  } = globalThis.HistoryFreezeViewModel;

const BRIDGE_TIMEOUT_MS = 12000;

const el = {
  list: document.querySelector('#providers'),
  skeleton: document.querySelector('#skeleton'),
  empty: document.querySelector('#empty'),
  noMatch: document.querySelector('#no-match'),
  noMatchTitle: document.querySelector('#no-match-title'),
  noMatchSub: document.querySelector('#no-match-sub'),
  resetFilter: document.querySelector('#reset-filter'),
  errorState: document.querySelector('#error-state'),
  toolbar: document.querySelector('#toolbar'),
  filterButtons: [...document.querySelectorAll('#filter-tabs .filter-pill')],
  filterDirtyBtn: document.querySelector('#filter-dirty'),
  countAll: document.querySelector('#count-all'),
  countEnabled: document.querySelector('#count-enabled'),
  countDisabled: document.querySelector('#count-disabled'),
  countDirty: document.querySelector('#count-dirty'),
  pinEnabled: document.querySelector('#pin-enabled'),
  visibleHint: document.querySelector('#visible-hint'),
  searchWrap: document.querySelector('#search-wrap'),
  search: document.querySelector('#search'),
  searchClear: document.querySelector('#search-clear'),
  selectAll: document.querySelector('#select-all'),
  clearAll: document.querySelector('#clear-all'),
  statPill: document.querySelector('#stat-pill'),
  count: document.querySelector('#selection-count'),
  themeToggle: document.querySelector('#theme-toggle'),
  themeLabel: document.querySelector('#theme-label'),
  refresh: document.querySelector('#refresh'),
  retry: document.querySelector('#retry'),
  actionBar: document.querySelector('#action-bar'),
  status: document.querySelector('#status'),
  discard: document.querySelector('#discard'),
  save: document.querySelector('#save'),
  saveSpinner: document.querySelector('#save-spinner'),
  saveLabel: document.querySelector('#save-label'),

  policyToggle: document.querySelector('#policy-toggle'),
  policyPanel: document.querySelector('#policy-panel'),
  policyBadge: document.querySelector('#policy-badge'),
  policySummary: document.querySelector('#policy-summary'),
  presetButtons: [...document.querySelectorAll('#preset-group .preset-btn')],
  budgetFormula: document.querySelector('#budget-formula'),
  barHard: document.querySelector('#bar-hard'),
  barBlock: document.querySelector('#bar-block'),
  barKeep: document.querySelector('#bar-keep'),
  tickBlock: document.querySelector('#tick-block'),
  tickTrigger: document.querySelector('#tick-trigger'),
  tickHard: document.querySelector('#tick-hard'),
  tickLimit: document.querySelector('#tick-limit'),
  legBlock: document.querySelector('#leg-block'),
  legKeep: document.querySelector('#leg-keep'),
  legTrigger: document.querySelector('#leg-trigger'),
  legHard: document.querySelector('#leg-hard'),
  legAnchor: document.querySelector('#leg-anchor'),
  metricButtons: [...document.querySelectorAll('#metric-group .seg-btn')],
  optLimit: document.querySelector('#opt-limit'),
  errLimit: document.querySelector('#err-limit'),
  optBlockKb: document.querySelector('#opt-block-kb'),
  errBlockKb: document.querySelector('#err-block-kb'),
  optHardItems: document.querySelector('#opt-hard-items'),
  optHardMsg: document.querySelector('#opt-hard-msg'),
  optHardBody: document.querySelector('#opt-hard-body'),
  optHardToken: document.querySelector('#opt-hard-token'),
  resetPolicy: document.querySelector('#reset-policy'),

  proxyToggle: document.querySelector('#proxy-toggle'),
  proxyPanel: document.querySelector('#proxy-panel'),
  copyChips: [...document.querySelectorAll('.code-chip')],
};

let providers = [];
let savedProviders = new Set();
let draftProviders = new Set();
let anchorProviders = new Set();
let savedPolicy = { ...DEFAULT_POLICY };
let draftPolicy = { ...DEFAULT_POLICY };
let loading = false;
let saving = false;
let loadFailed = false;
let hasLoadedOnce = false;
let query = '';
let filterMode = 'all';
let pinEnabledFirst = readStoredBool(PIN_STORAGE_KEY, true);
let themeMode = readStoredThemeMode();
let lastView = null;

const colorSchemeMedia = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

function readStoredThemeMode() {
  try {
    return normalizeThemeMode(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

function readStoredBool(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {}
  return fallback;
}

function applyTheme(mode, { persist = false } = {}) {
  themeMode = normalizeThemeMode(mode);
  const systemDark = Boolean(colorSchemeMedia?.matches);
  const effective = resolveEffectiveTheme(themeMode, systemDark);
  const meta = themeMeta(themeMode, effective, systemDark);

  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themeMode = themeMode;
  document.documentElement.style.colorScheme = effective;
  el.themeLabel.textContent = meta.shortLabel;
  el.themeToggle.title = meta.tooltip;
  el.themeToggle.setAttribute('aria-label', meta.tooltip);

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {}
  }
}

function selectedProviders(options) {
  return new Set(
    Array.isArray(options?.providers)
      ? options.providers.filter((id) => typeof id === 'string' && id.length > 0)
      : []
  );
}

function withTimeout(promise, ms = BRIDGE_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function providerChanges() {
  const ids = new Set([...savedProviders, ...draftProviders]);
  const changes = [];
  for (const id of ids) {
    const now = draftProviders.has(id);
    if (now !== savedProviders.has(id)) changes.push([id, now]);
  }
  return changes;
}

function totalDirtyCount() {
  return providerChanges().length + (policiesEqual(draftPolicy, savedPolicy) ? 0 : 1);
}

function optionalInputValid(inputEl) {
  const raw = inputEl.value.trim();
  const ok = raw === '' || positiveInt(raw, null) !== null;
  inputEl.classList.toggle('is-invalid', !ok);
  return ok;
}

function hasInvalidPolicyInput() {
  const rawLimit = el.optLimit.value.trim();
  const limitNum = rawLimit === '' ? DEFAULT_POLICY.measuredLimit : Number(rawLimit);
  const limitOk = Number.isInteger(limitNum) && limitNum >= 6;
  el.optLimit.classList.toggle('is-invalid', !limitOk);
  el.errLimit.hidden = limitOk;

  const rawKb = el.optBlockKb.value.trim();
  const kbNum = rawKb === '' ? 24 : Number(rawKb);
  const kbOk = Number.isInteger(kbNum) && kbNum >= 4;
  el.optBlockKb.classList.toggle('is-invalid', !kbOk);
  el.errBlockKb.hidden = kbOk;

  const optOk = [el.optHardItems, el.optHardMsg, el.optHardBody, el.optHardToken]
    .every((node) => optionalInputValid(node));

  return !limitOk || !kbOk || !optOk;
}

function readDraftPolicyFromInputs() {
  const rawLimit = el.optLimit.value.trim();
  const rawKb = el.optBlockKb.value.trim();
  draftPolicy = {
    ...draftPolicy,
    measuredLimit: rawLimit === '' ? DEFAULT_POLICY.measuredLimit : Number(rawLimit),
    maxBlockTextBytes: (rawKb === '' ? 24 : Number(rawKb)) * 1024,
    hardTotalItems: positiveInt(el.optHardItems.value.trim(), null),
    hardSingleMsgBytes: positiveInt(el.optHardMsg.value.trim(), null),
    hardBodyBytes: positiveInt(el.optHardBody.value.trim(), null),
    hardTokenLimit: positiveInt(el.optHardToken.value.trim(), null),
  };
}

function writePolicyInputs(policy) {
  el.optLimit.value = policy.measuredLimit === DEFAULT_POLICY.measuredLimit ? '' : String(policy.measuredLimit);
  el.optBlockKb.value = policy.maxBlockTextBytes === DEFAULT_POLICY.maxBlockTextBytes
    ? ''
    : String(Math.max(1, Math.round(policy.maxBlockTextBytes / 1024)));
  el.optHardItems.value = policy.hardTotalItems ? String(policy.hardTotalItems) : '';
  el.optHardMsg.value = policy.hardSingleMsgBytes ? String(policy.hardSingleMsgBytes) : '';
  el.optHardBody.value = policy.hardBodyBytes ? String(policy.hardBodyBytes) : '';
  el.optHardToken.value = policy.hardTokenLimit ? String(policy.hardTokenLimit) : '';
  for (const btn of el.metricButtons) {
    btn.setAttribute('aria-checked', String(btn.dataset.metric === policy.primaryMetric));
  }
  hasInvalidPolicyInput();
  renderPolicySummary();
}

function renderPolicySummary() {
  const validPolicy = {
    ...draftPolicy,
    measuredLimit: Number.isInteger(draftPolicy.measuredLimit) && draftPolicy.measuredLimit >= 6
      ? draftPolicy.measuredLimit
      : DEFAULT_POLICY.measuredLimit,
    maxBlockTextBytes: Number.isInteger(draftPolicy.maxBlockTextBytes) && draftPolicy.maxBlockTextBytes >= 1024
      ? draftPolicy.maxBlockTextBytes
      : DEFAULT_POLICY.maxBlockTextBytes,
  };
  const p = derivePreview(validPolicy);
  const label = METRIC_LABELS[validPolicy.primaryMetric] || '模型轮数';
  const anchorKb = p.anchorBytes >= 1024
    ? `${(p.anchorBytes / 1024).toFixed(p.anchorBytes % 1024 === 0 ? 0 : 1)} KB`
    : `${p.anchorBytes} B`;

  el.policySummary.textContent =
    `${label} · 上限 ${p.limit} · ${p.safePeak} 触发 · 块长 ${p.blockSize} · 保留尾部 ${p.keepMin}`;
  el.budgetFormula.textContent = `硬上限 ${p.hardPeak} / ${p.limit} · 重试保底 ${p.keepFloor}`;
  el.legBlock.textContent = String(p.blockSize);
  el.legKeep.textContent = String(p.keepMin);
  el.legTrigger.textContent = String(p.safePeak);
  el.legHard.textContent = String(p.hardPeak);
  el.legAnchor.textContent = anchorKb;
  el.tickBlock.textContent = `冻结窗 ${p.blockSize}`;
  el.tickTrigger.textContent = `触发线 ${p.safePeak}`;
  el.tickHard.textContent = `硬峰 ${p.hardPeak}`;
  el.tickLimit.textContent = `上限 ${p.limit}`;
  el.policyBadge.hidden = !isPolicyCustomized(validPolicy);

  const activePreset = matchingPresetId(validPolicy);
  for (const btn of el.presetButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.preset === activePreset));
  }

  const hardW = Math.round((p.hardPeak / p.limit) * 1000);
  const blockW = Math.max(20, Math.round((p.blockSize / p.limit) * 1000));
  const keepX = Math.min(980, blockW + 6);
  const keepW = Math.max(16, Math.round((p.keepMin / p.limit) * 1000) - 6);
  el.barHard.setAttribute('width', String(hardW));
  el.barBlock.setAttribute('width', String(blockW));
  el.barKeep.setAttribute('x', String(keepX));
  el.barKeep.setAttribute('width', String(keepW));
}

function setStatus(message, tone = 'idle') {
  el.status.textContent = message;
  el.actionBar.classList.remove('is-ok', 'is-dirty', 'is-error');
  if (tone === 'ok') el.actionBar.classList.add('is-ok');
  else if (tone === 'dirty') el.actionBar.classList.add('is-dirty');
  else if (tone === 'error') el.actionBar.classList.add('is-error');
}

function avatarGlyph(name) {
  const clean = (name || '?').trim();
  const chars = Array.from(clean);
  if (!chars.length) return '?';
  const first = chars[0];
  if (/^[a-z0-9]$/i.test(first) && chars[1] && /^[a-z0-9]$/i.test(chars[1])) {
    return (first + chars[1]).toUpperCase();
  }
  return first.toUpperCase();
}

function createGroupHeader(title, count) {
  const li = document.createElement('li');
  li.className = 'provider-group-header';
  li.setAttribute('role', 'presentation');
  const left = document.createElement('span');
  left.textContent = title;
  const right = document.createElement('span');
  right.textContent = `${count} 项`;
  li.append(left, right);
  return li;
}

function createProviderRow(row) {
  const li = document.createElement('li');
  li.className = 'provider-item';
  if (row.dirtyKind === 'enable') li.classList.add('is-pending-on');
  else if (row.dirtyKind === 'disable') li.classList.add('is-pending-off');
  else if (row.checked) li.classList.add('is-enabled');
  if (row.missing) li.classList.add('is-missing');

  const label = document.createElement('label');
  label.className = 'provider-row';

  const left = document.createElement('div');
  left.className = 'provider-left';

  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = avatarGlyph(row.name);

  const info = document.createElement('div');
  info.className = 'provider-info';

  const nameLine = document.createElement('div');
  nameLine.className = 'provider-name-line';

  const title = document.createElement('strong');
  title.className = 'provider-name';
  title.textContent = row.name;
  nameLine.append(title);

  if (row.dirtyKind === 'enable') {
    const tag = document.createElement('span');
    tag.className = 'tag tag-pending-on';
    tag.textContent = '待开启';
    nameLine.append(tag);
  } else if (row.dirtyKind === 'disable') {
    const tag = document.createElement('span');
    tag.className = 'tag tag-pending-off';
    tag.textContent = '待关闭';
    nameLine.append(tag);
  } else if (row.checked) {
    const tag = document.createElement('span');
    tag.className = 'tag tag-on';
    tag.textContent = '已开启';
    nameLine.append(tag);
  }

  if (row.missing) {
    const missingTag = document.createElement('span');
    missingTag.className = 'tag tag-missing';
    missingTag.textContent = '列表外残留';
    nameLine.append(missingTag);
  }

  const detail = document.createElement('small');
  detail.className = 'provider-id';
  detail.textContent = row.missing ? `${row.id} · 当前供应商列表未显示` : row.id;
  detail.hidden = !row.missing && row.name === row.id;

  info.append(nameLine, detail);
  left.append(avatar, info);

  const switchWrap = document.createElement('span');
  switchWrap.className = 'switch';

  const input = document.createElement('input');
  input.className = 'switch-input';
  input.type = 'checkbox';
  input.dataset.providerId = row.id;
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', `${row.name}（${row.id}）历史冻结开关`);
  input.checked = row.checked;
  input.setAttribute('aria-checked', String(row.checked));
  input.disabled = loading || saving;
  input.addEventListener('change', () => {
    if (input.checked) draftProviders.add(row.id);
    else draftProviders.delete(row.id);
    renderView({ focusProviderId: row.id });
  });

  const track = document.createElement('span');
  track.className = 'switch-track';
  track.setAttribute('aria-hidden', 'true');

  switchWrap.append(input, track);
  label.append(left, switchWrap);
  li.append(label);
  return li;
}

function buildDirtyStatusText(counts, policyDirty) {
  const parts = [];
  if (counts.enableDiffCount > 0) parts.push(`待开启 ${counts.enableDiffCount}`);
  if (counts.disableDiffCount > 0) parts.push(`待关闭 ${counts.disableDiffCount}`);
  if (policyDirty) parts.push('策略参数已修改');
  const total = counts.dirtyCount + (policyDirty ? 1 : 0);
  return parts.length > 0
    ? `有 ${total} 项未保存更改（${parts.join(' · ')}）`
    : `有 ${total} 项未保存更改`;
}

function renderView({ statusOverride = null, focusProviderId = null } = {}) {
  const view = buildProviderRows({
    providers,
    savedSet: savedProviders,
    draftSet: draftProviders,
    anchorSet: anchorProviders,
    pinEnabledFirst,
    filterMode,
    query,
  });

  if (filterMode === 'dirty' && view.counts.dirtyCount === 0) {
    filterMode = 'all';
    return renderView({ statusOverride, focusProviderId });
  }
  lastView = view;

  const { counts, visibleRows, showGroupHeaders, visiblePinned, visibleRest } = view;
  const hasItems = counts.totalCount > 0;
  const narrowed = filterMode !== 'all' || query.trim() !== '';

  el.count.textContent = loadFailed ? '读取失败' : `已启用 ${counts.enabledCount} / ${counts.totalCount}`;
  el.statPill.classList.toggle('is-active', !loadFailed && counts.enabledCount > 0);

  el.countAll.textContent = String(counts.totalCount);
  el.countEnabled.textContent = String(counts.enabledCount);
  el.countDisabled.textContent = String(counts.disabledCount);
  el.countDirty.textContent = String(counts.dirtyCount);
  el.filterDirtyBtn.hidden = counts.dirtyCount === 0;

  for (const btn of el.filterButtons) {
    btn.setAttribute('aria-selected', String(btn.dataset.filter === filterMode));
    btn.disabled = loading || saving;
  }

  el.pinEnabled.setAttribute('aria-pressed', String(pinEnabledFirst));
  el.pinEnabled.disabled = loading || saving || !hasItems;
  el.searchClear.hidden = query.length === 0;

  if (narrowed && hasItems) {
    el.visibleHint.textContent = `显示 ${visibleRows.length} / ${counts.totalCount}`;
    el.visibleHint.hidden = false;
  } else {
    el.visibleHint.hidden = true;
  }

  el.list.replaceChildren();
  if (hasItems && !loadFailed) {
    const frag = document.createDocumentFragment();
    let insertedPinnedHeader = false;
    let insertedRestHeader = false;

    for (const row of visibleRows) {
      if (showGroupHeaders) {
        if (row.pinnedGroup === 'pinned' && !insertedPinnedHeader) {
          frag.append(createGroupHeader('已开启', visiblePinned));
          insertedPinnedHeader = true;
        } else if (row.pinnedGroup === 'rest' && !insertedRestHeader) {
          frag.append(createGroupHeader('其他供应商', visibleRest));
          insertedRestHeader = true;
        }
      }
      frag.append(createProviderRow(row));
    }
    el.list.append(frag);
  }

  const showNoMatch = hasItems && !loadFailed && visibleRows.length === 0;
  if (showNoMatch) {
    if (filterMode === 'enabled' && !query.trim()) {
      el.noMatchTitle.textContent = '当前没有已开启的供应商';
      el.noMatchSub.textContent = '切换到「全部」或「未开启」即可勾选需要历史冻结的供应商。';
    } else if (filterMode === 'disabled' && !query.trim()) {
      el.noMatchTitle.textContent = '全部供应商均已开启';
      el.noMatchSub.textContent = '当前列表中没有处于关闭状态的供应商。';
    } else {
      el.noMatchTitle.textContent = '没有匹配的供应商';
      el.noMatchSub.textContent = '换个关键词试试，或点击下方按钮重置筛选条件。';
    }
  }

  el.skeleton.hidden = !loading || hasLoadedOnce;
  el.errorState.hidden = !loadFailed;
  el.empty.hidden = loading || loadFailed || hasItems;
  el.toolbar.hidden = loadFailed || !hasItems;
  el.list.hidden = loading && !hasLoadedOnce ? true : (loadFailed || !hasItems || showNoMatch);
  el.noMatch.hidden = !showNoMatch;

  const visibleEnabledCount = visibleRows.filter((row) => row.checked).length;
  el.selectAll.textContent = narrowed ? '开启当前' : '全开';
  el.clearAll.textContent = narrowed ? '关闭当前' : '全关';
  el.selectAll.disabled = loading || saving || visibleRows.length === 0 || visibleEnabledCount === visibleRows.length;
  el.clearAll.disabled = loading || saving || visibleEnabledCount === 0;

  const policyDirty = !policiesEqual(draftPolicy, savedPolicy);
  const dirty = counts.dirtyCount + (policyDirty ? 1 : 0);
  const invalid = hasInvalidPolicyInput();

  el.discard.hidden = dirty === 0 || loading || saving;
  el.save.disabled = loading || saving || dirty === 0 || invalid;
  el.refresh.disabled = loading || saving;
  el.refresh.classList.toggle('is-spinning', loading);

  if (statusOverride) {
    setStatus(statusOverride.text, statusOverride.tone);
  } else if (!loading && !saving && !loadFailed) {
    if (invalid) setStatus('请先修正策略参数中的无效数值', 'error');
    else if (dirty > 0) setStatus(buildDirtyStatusText(counts, policyDirty), 'dirty');
    else setStatus('所有配置已同步', 'idle');
  }

  if (focusProviderId) {
    const target = [...el.list.querySelectorAll('input.switch-input')]
      .find((input) => input.dataset.providerId === focusProviderId);
    target?.focus({ preventScroll: true });
  }
}

function setPolicyControlsDisabled(disabled) {
  for (const btn of el.metricButtons) btn.disabled = disabled;
  for (const btn of el.presetButtons) btn.disabled = disabled;
  el.optLimit.disabled = disabled;
  el.optBlockKb.disabled = disabled;
  el.optHardItems.disabled = disabled;
  el.optHardMsg.disabled = disabled;
  el.optHardBody.disabled = disabled;
  el.optHardToken.disabled = disabled;
  el.resetPolicy.disabled = disabled;
}

async function load({ preserveDraft = false } = {}) {
  if (loading || saving) return;
  const keepDraft = preserveDraft && hasLoadedOnce && totalDirtyCount() > 0;

  loading = true;
  loadFailed = false;
  setPolicyControlsDisabled(true);
  renderView({ statusOverride: { text: '正在读取供应商…', tone: 'idle' } });

  let finalStatus = { text: '所有配置已同步', tone: 'idle' };
  try {
    if (typeof magpie === 'undefined') throw new Error('Magpie bridge unavailable');
    await withTimeout(magpie.ready);
    const [available, options] = await withTimeout(
      Promise.all([
        magpie.read('providers:list'),
        keepDraft ? Promise.resolve(null) : magpie.options.get(),
      ])
    );
    providers = Array.isArray(available) ? available : [];
    if (!keepDraft) {
      savedProviders = selectedProviders(options);
      draftProviders = new Set(savedProviders);
      anchorProviders = new Set(savedProviders);
      savedPolicy = normalizePolicy(options?.policy);
      draftPolicy = { ...savedPolicy };
      writePolicyInputs(draftPolicy);
      finalStatus = hasLoadedOnce
        ? { text: '供应商列表已刷新', tone: 'ok' }
        : { text: '所有配置已同步', tone: 'idle' };
    } else {
      finalStatus = { text: '已刷新供应商列表（未保存草稿已保留）', tone: 'dirty' };
    }
    hasLoadedOnce = true;
  } catch {
    loadFailed = !hasLoadedOnce;
    finalStatus = { text: '读取失败，请点击重新读取或刷新重试', tone: 'error' };
  } finally {
    loading = false;
    setPolicyControlsDisabled(false);
    renderView({ statusOverride: finalStatus });
  }
}

async function saveChanges() {
  if (loading || saving || totalDirtyCount() === 0 || hasInvalidPolicyInput()) return;
  const provChanges = providerChanges();
  const policyChanged = !policiesEqual(draftPolicy, savedPolicy);

  saving = true;
  setPolicyControlsDisabled(true);
  el.saveSpinner.hidden = false;
  el.saveLabel.textContent = '保存中…';
  renderView({ statusOverride: { text: '正在保存配置…', tone: 'idle' } });

  let finalStatus = { text: '已保存，对后续请求立即生效', tone: 'ok' };
  try {
    const latest = (await withTimeout(magpie.options.get())) || {};
    const enabled = selectedProviders(latest);
    for (const [id, checked] of provChanges) {
      if (checked) enabled.add(id);
      else enabled.delete(id);
    }

    const nextOptions = { ...latest, providers: [...enabled] };
    if (policyChanged) {
      const serialized = serializePolicy(draftPolicy);
      if (Object.keys(serialized).length > 0) nextOptions.policy = serialized;
      else delete nextOptions.policy;
    }

    const updated = await withTimeout(magpie.options.set(nextOptions));
    savedProviders = selectedProviders(updated);
    draftProviders = new Set(savedProviders);
    anchorProviders = new Set(savedProviders);
    savedPolicy = normalizePolicy(updated?.policy);
    draftPolicy = { ...savedPolicy };
    writePolicyInputs(draftPolicy);
  } catch {
    finalStatus = { text: '保存失败，当前更改已保留，请重试', tone: 'error' };
  } finally {
    saving = false;
    el.saveSpinner.hidden = true;
    el.saveLabel.textContent = '保存更改';
    setPolicyControlsDisabled(false);
    renderView({ statusOverride: finalStatus });
  }
}

function discardChanges() {
  if (loading || saving) return;
  draftProviders = new Set(savedProviders);
  anchorProviders = new Set(savedProviders);
  draftPolicy = { ...savedPolicy };
  writePolicyInputs(draftPolicy);
  renderView({ statusOverride: { text: '已还原未保存的更改', tone: 'idle' } });
}

function wireAccordion(trigger, panel) {
  trigger.addEventListener('click', () => {
    const expanded = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!expanded));
    panel.hidden = expanded;
  });
}

wireAccordion(el.policyToggle, el.policyPanel);
wireAccordion(el.proxyToggle, el.proxyPanel);

el.themeToggle.addEventListener('click', () => {
  const systemDark = Boolean(colorSchemeMedia?.matches);
  applyTheme(nextThemeMode(themeMode, systemDark), { persist: true });
});

colorSchemeMedia?.addEventListener?.('change', () => {
  if (themeMode === 'auto') applyTheme('auto', { persist: false });
});

for (const btn of el.filterButtons) {
  btn.addEventListener('click', () => {
    const next = normalizeFilterMode(btn.dataset.filter);
    if (next === filterMode) return;
    filterMode = next;
    anchorProviders = new Set(draftProviders);
    renderView();
  });
}

el.pinEnabled.addEventListener('click', () => {
  pinEnabledFirst = !pinEnabledFirst;
  anchorProviders = new Set(draftProviders);
  try {
    localStorage.setItem(PIN_STORAGE_KEY, String(pinEnabledFirst));
  } catch {}
  renderView();
});

el.search.addEventListener('input', () => {
  query = el.search.value;
  renderView();
});

el.searchClear.addEventListener('click', () => {
  query = '';
  el.search.value = '';
  renderView();
  el.search.focus();
});

el.resetFilter.addEventListener('click', () => {
  query = '';
  el.search.value = '';
  filterMode = 'all';
  anchorProviders = new Set(draftProviders);
  renderView();
});

el.selectAll.addEventListener('click', () => {
  if (!lastView) return;
  for (const row of lastView.visibleRows) draftProviders.add(row.id);
  renderView();
});

el.clearAll.addEventListener('click', () => {
  if (!lastView) return;
  for (const row of lastView.visibleRows) draftProviders.delete(row.id);
  renderView();
});

for (const btn of el.presetButtons) {
  btn.addEventListener('click', () => {
    const preset = POLICY_PRESETS.find((item) => item.id === btn.dataset.preset);
    if (!preset) return;
    draftPolicy = {
      ...draftPolicy,
      primaryMetric: 'model_turns',
      measuredLimit: preset.limit,
    };
    writePolicyInputs(draftPolicy);
    renderView();
  });
}

for (const btn of el.metricButtons) {
  btn.addEventListener('click', () => {
    draftPolicy = { ...draftPolicy, primaryMetric: btn.dataset.metric };
    for (const other of el.metricButtons) {
      other.setAttribute('aria-checked', String(other === btn));
    }
    renderPolicySummary();
    renderView();
  });
}

for (const input of [el.optLimit, el.optBlockKb, el.optHardItems, el.optHardMsg, el.optHardBody, el.optHardToken]) {
  input.addEventListener('input', () => {
    readDraftPolicyFromInputs();
    renderPolicySummary();
    renderView();
  });
}

el.resetPolicy.addEventListener('click', () => {
  draftPolicy = { ...DEFAULT_POLICY };
  writePolicyInputs(draftPolicy);
  renderView();
});

for (const chip of el.copyChips) {
  chip.addEventListener('click', async () => {
    const text = chip.dataset.copy || '';
    const hint = chip.querySelector('.copy-hint');
    try {
      await navigator.clipboard.writeText(text);
      chip.classList.add('is-copied');
      if (hint) hint.textContent = '已复制';
      setTimeout(() => {
        chip.classList.remove('is-copied');
        if (hint) hint.textContent = '复制';
      }, 1600);
    } catch {
      if (hint) hint.textContent = '手动选中复制';
      setTimeout(() => {
        if (hint) hint.textContent = '复制';
      }, 1800);
    }
  });
}

el.save.addEventListener('click', saveChanges);
el.discard.addEventListener('click', discardChanges);
el.retry.addEventListener('click', () => load({ preserveDraft: false }));
el.refresh.addEventListener('click', () => load({ preserveDraft: true }));

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    saveChanges();
    return;
  }
  const tag = event.target?.tagName;
  const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable;
  if (event.key === '/' && !isEditing && !el.toolbar.hidden) {
    event.preventDefault();
    el.search.focus();
    el.search.select();
    return;
  }
  if (event.key === 'Escape' && document.activeElement === el.search && query.length > 0) {
    event.preventDefault();
    query = '';
    el.search.value = '';
    renderView();
  }
});

if (typeof magpie !== 'undefined') {
  magpie.onVisibility?.((visible) => {
    if (visible) load({ preserveDraft: true });
  });
}

  applyTheme(themeMode, { persist: false });
  renderPolicySummary();
  load({ preserveDraft: false });
})();
