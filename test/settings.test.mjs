import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_WORKSPACE, normalizeRoute, routeKey, routeLabel, publicCatalog,
  defaultAdvisor, normalizeAdvisor, ADVISOR_MODES,
} from '../settings.js';

const catalog = {
  default: { provider: 'deepseek-account', model: 'deepseek-flash' },
  groups: [
    { id: 'deepseek-account', name: 'DeepSeek', models: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash' },
      { id: 'deepseek-pro', name: 'DeepSeek Pro', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    ] },
  ],
};

test('default workspace is the requested project directory', () => {
  assert.equal(DEFAULT_WORKSPACE, 'D:\\DSH\\2026\\Whale');
});

test('a route is accepted only when the catalog still lists it', () => {
  assert.deepEqual(normalizeRoute({ provider: 'deepseek-account', model: 'deepseek-flash' }, catalog),
    { provider: 'deepseek-account', model: 'deepseek-flash' });
  assert.deepEqual(normalizeRoute({ provider: 'deepseek-account', model: 'deepseek-pro', reasoningEffort: 'high' }, catalog),
    { provider: 'deepseek-account', model: 'deepseek-pro', reasoningEffort: 'high' });
  // Unknown provider/model, unsupported effort, and null selection.
  assert.equal(normalizeRoute({ provider: 'nope', model: 'x' }, catalog), null);
  assert.equal(normalizeRoute({ provider: 'deepseek-account', model: 'gone' }, catalog), null);
  assert.equal(normalizeRoute({ provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }, catalog), null);
  assert.equal(normalizeRoute(null, catalog), null);
  assert.equal(normalizeRoute({ provider: 1, model: 2 }, catalog), null);
});

test('route labels and keys describe the catalog entry or an unavailable route', () => {
  assert.equal(routeLabel(null, catalog), '跟随 DSH 默认');
  assert.equal(routeLabel({ provider: 'deepseek-account', model: 'deepseek-pro' }, catalog), 'DeepSeek · DeepSeek Pro');
  assert.match(routeLabel({ provider: 'deepseek-account', model: 'gone' }, catalog), /当前不可用/);
  assert.equal(routeKey(null), 'default');
  assert.equal(routeKey({ provider: 'p', model: 'm' }), 'p::m');
});

test('public catalog omits connection data and keeps reasoning metadata', () => {
  const value = publicCatalog(catalog);
  assert.deepEqual(value.defaultModel, { provider: 'deepseek-account', model: 'deepseek-flash' });
  assert.equal(value.groups[0].models[1].reasoning.efforts[0].id, 'high');
  assert.equal('failures' in value, false);
});

test('advisor settings validate mode, interval, and model availability', () => {
  const previous = defaultAdvisor();
  assert.deepEqual(previous, { mode: 'off', model: null, everySteps: 5, finalReview: false });
  assert.deepEqual(ADVISOR_MODES, ['off', 'on-demand', 'periodic']);

  const route = { provider: 'deepseek-account', model: 'deepseek-pro' };
  const next = normalizeAdvisor({ mode: 'periodic', model: route, everySteps: 12 }, previous, catalog);
  assert.deepEqual(next, { mode: 'periodic', model: route, everySteps: 12, finalReview: false });

  // Interval clamps into range, invalid mode falls back, and a model that
  // left the catalog is dropped rather than silently replaced.
  assert.equal(normalizeAdvisor({ everySteps: 0 }, next, catalog).everySteps, 1);
  assert.equal(normalizeAdvisor({ everySteps: 5000 }, next, catalog).everySteps, 1000);
  // The delivery review belongs to periodic mode only and is off unless asked.
  assert.equal(normalizeAdvisor({}, { mode: 'periodic', model: route, everySteps: 5 }, catalog).finalReview, false);
  assert.equal(normalizeAdvisor({ mode: 'off', finalReview: true }, next, catalog).finalReview, true);
  assert.equal(normalizeAdvisor({ finalReview: true }, { mode: 'periodic', model: route, everySteps: 5 }, catalog).finalReview, true);
  assert.equal(normalizeAdvisor({ mode: 'bogus' }, next, catalog).mode, 'periodic');
  assert.equal(normalizeAdvisor({ model: { provider: 'x', model: 'y' } }, next, catalog).model, null);
  assert.equal(normalizeAdvisor({ model: null }, next, catalog).model, null);
});
