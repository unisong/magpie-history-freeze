import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import '../page/view-model.js';

const {
  THEME_MODES,
  normalizeThemeMode,
  resolveEffectiveTheme,
  nextThemeMode,
  themeMeta,
  buildProviderRows,
  DEFAULT_POLICY,
  POLICY_PRESETS,
  normalizePolicy,
  serializePolicy,
  derivePreview,
  matchingPresetId,
} = globalThis.HistoryFreezeViewModel;

test('theme state machine follows OS prefers-color-scheme and cycles cleanly', () => {
  assert.deepEqual(THEME_MODES, ['auto', 'light', 'dark']);
  assert.equal(normalizeThemeMode(undefined), 'auto');
  assert.equal(normalizeThemeMode('invalid'), 'auto');
  assert.equal(normalizeThemeMode('dark'), 'dark');

  assert.equal(resolveEffectiveTheme('auto', true), 'dark');
  assert.equal(resolveEffectiveTheme('auto', false), 'light');
  assert.equal(resolveEffectiveTheme('light', true), 'light');
  assert.equal(resolveEffectiveTheme('dark', false), 'dark');

  // Clicking from auto always produces an immediate visible theme change first.
  assert.equal(nextThemeMode('auto', true), 'light');
  assert.equal(nextThemeMode('light', true), 'dark');
  assert.equal(nextThemeMode('dark', true), 'auto');

  assert.equal(nextThemeMode('auto', false), 'dark');
  assert.equal(nextThemeMode('dark', false), 'light');
  assert.equal(nextThemeMode('light', false), 'auto');

  const autoDark = themeMeta('auto', 'dark', true);
  assert.equal(autoDark.shortLabel, '自动');
  assert.ok(autoDark.tooltip.includes('跟随电脑系统'));
  assert.ok(autoDark.tooltip.includes('浅色'));
});

test('provider pinning places enabled providers first while preserving row position mid-edit', () => {
  const providers = [
    { id: 'ziro', name: 'Ziro' },
    { id: 'xingchiapi', name: '星驰' },
    { id: 'ag-linux', name: 'Ag-Linux' },
    { id: 'omniai', name: 'Omini' },
    { id: 'pirten', name: 'Pirten' },
  ];
  const savedSet = new Set(['xingchiapi', 'omniai']);
  const draftSet = new Set(['xingchiapi', 'omniai']);
  const anchorSet = new Set(savedSet);

  const initial = buildProviderRows({ providers, savedSet, draftSet, anchorSet, pinEnabledFirst: true });
  assert.equal(initial.showGroupHeaders, true);
  assert.deepEqual(initial.visibleRows.slice(0, 2).map((r) => r.id).sort(), ['omniai', 'xingchiapi']);
  assert.equal(initial.visibleRows[0].pinnedGroup, 'pinned');
  assert.equal(initial.visibleRows[1].pinnedGroup, 'pinned');
  assert.equal(initial.visibleRows[2].pinnedGroup, 'rest');
  assert.equal(initial.counts.enabledCount, 2);
  assert.equal(initial.counts.disabledCount, 3);
  assert.equal(initial.counts.dirtyCount, 0);

  // Turning on ziro and turning off xingchiapi mid-edit must NOT reorder rows until re-anchored.
  const midDraft = new Set(['omniai', 'ziro']);
  const edited = buildProviderRows({ providers, savedSet, draftSet: midDraft, anchorSet, pinEnabledFirst: true });
  assert.deepEqual(edited.visibleRows.map((r) => r.id), initial.visibleRows.map((r) => r.id));
  assert.equal(edited.visibleRows.find((r) => r.id === 'ziro').dirtyKind, 'enable');
  assert.equal(edited.visibleRows.find((r) => r.id === 'xingchiapi').dirtyKind, 'disable');
  assert.equal(edited.counts.dirtyCount, 2);
  assert.equal(edited.counts.enableDiffCount, 1);
  assert.equal(edited.counts.disableDiffCount, 1);

  // Re-anchoring after save moves newly enabled ziro into the pinned group.
  const afterSave = buildProviderRows({
    providers,
    savedSet: midDraft,
    draftSet: midDraft,
    anchorSet: midDraft,
    pinEnabledFirst: true,
  });
  assert.deepEqual(afterSave.visibleRows.slice(0, 2).map((r) => r.id), ['omniai', 'ziro']);
});

test('provider filter modes (enabled, disabled, dirty), search, residual IDs, and unpinned sort work', () => {
  const providers = [
    { id: 'ziro', name: 'Ziro' },
    { id: 'xingchiapi', name: '星驰' },
    { id: 'ag-linux', name: 'Ag-Linux' },
  ];
  const savedSet = new Set(['xingchiapi', 'removed-relay']);
  const draftSet = new Set(['xingchiapi', 'removed-relay', 'ziro']);

  const onlyEnabled = buildProviderRows({ providers, savedSet, draftSet, filterMode: 'enabled' });
  assert.deepEqual(onlyEnabled.visibleRows.map((r) => r.id).sort(), ['removed-relay', 'xingchiapi', 'ziro']);
  assert.equal(onlyEnabled.visibleRows.find((r) => r.id === 'removed-relay').missing, true);

  const onlyDisabled = buildProviderRows({ providers, savedSet, draftSet, filterMode: 'disabled' });
  assert.deepEqual(onlyDisabled.visibleRows.map((r) => r.id), ['ag-linux']);

  const onlyDirty = buildProviderRows({ providers, savedSet, draftSet, filterMode: 'dirty' });
  assert.deepEqual(onlyDirty.visibleRows.map((r) => r.id), ['ziro']);

  const searched = buildProviderRows({ providers, savedSet, draftSet, filterMode: 'all', query: '星驰' });
  assert.deepEqual(searched.visibleRows.map((r) => r.id), ['xingchiapi']);
  assert.equal(searched.showGroupHeaders, false);

  const pinnedWithZiro = buildProviderRows({
    providers,
    savedSet: new Set(['ziro']),
    draftSet: new Set(['ziro']),
    anchorSet: new Set(['ziro']),
    pinEnabledFirst: true,
    filterMode: 'all',
  });
  assert.equal(pinnedWithZiro.visibleRows[0].id, 'ziro');

  const unpinned = buildProviderRows({
    providers,
    savedSet: new Set(['ziro']),
    draftSet: new Set(['ziro']),
    anchorSet: new Set(['ziro']),
    pinEnabledFirst: false,
    filterMode: 'all',
  });
  assert.equal(unpinned.showGroupHeaders, false);
  const unpinnedIds = unpinned.visibleRows.map((r) => r.id);
  assert.ok(unpinnedIds.indexOf('ag-linux') < unpinnedIds.indexOf('ziro'));
});

test('policy presets, normalization, serialization, and preview derivation stay consistent', () => {
  assert.equal(POLICY_PRESETS.length, 3);
  assert.equal(matchingPresetId(DEFAULT_POLICY), 'standard-100');
  assert.equal(matchingPresetId({ ...DEFAULT_POLICY, measuredLimit: 80 }), 'strict-80');
  assert.equal(matchingPresetId({ ...DEFAULT_POLICY, measuredLimit: 80, primaryMetric: 'model_items' }), null);

  const preview80 = derivePreview({ ...DEFAULT_POLICY, measuredLimit: 80 });
  assert.equal(preview80.safePeak, 52);
  assert.equal(preview80.keepMin, 20);
  assert.equal(preview80.blockSize, 32);
  assert.equal(preview80.hardPeak, 72);

  assert.deepEqual(serializePolicy(DEFAULT_POLICY), {});
  assert.deepEqual(serializePolicy(normalizePolicy({ measuredLimit: 80, hardTotalItems: 200 })), {
    measuredLimit: 80,
    hardTotalItems: 200,
  });
});

test('page assets exist, version pill matches package.json, and GitHub repo link is valid', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const html = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8');
  const viewModelJs = readFileSync(new URL('../page/view-model.js', import.meta.url), 'utf8');

  for (const rel of ['page/index.html', 'page/view-model.js', 'page/app.js', 'page/style.css']) {
    assert.ok(existsSync(new URL('../' + rel, import.meta.url)), `missing ${rel}`);
  }
  assert.equal(existsSync(new URL('../page/view-model.mjs', import.meta.url)), false, 'legacy .mjs helper should not exist');
  for (const vendor of ['星驰', 'Omini']) {
    assert.equal(html.includes(vendor), false, `page/index.html must not hardcode vendor name ${vendor}`);
    assert.equal(viewModelJs.includes(vendor), false, `page/view-model.js must not hardcode vendor name ${vendor}`);
  }

  assert.ok(
    html.includes(`TAAF v${pkg.version}`),
    `expected page/index.html to display TAAF v${pkg.version}`
  );
  assert.ok(
    html.includes('href="https://github.com/unisong/magpie-history-freeze"'),
    'missing GitHub repo link in page/index.html'
  );
  assert.match(
    html,
    /id="github-link"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    'GitHub repo link must open in external browser with noopener noreferrer'
  );
  assert.ok(html.includes('prefers-color-scheme: dark'), 'missing zero-flash system theme init script');
  assert.ok(html.includes('<script src="view-model.js" defer></script>'), 'view-model.js should load as classic deferred script');
  assert.ok(html.includes('<script src="app.js" defer></script>'), 'app.js should load as classic deferred script');
  assert.equal(html.includes('type="module"'), false, 'page must avoid ES module scripts for Magpie host compatibility');
});
