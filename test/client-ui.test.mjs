import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');

test('Whale settings expose reasoning effort for assistant, task, and advisor models', () => {
  assert.match(client, /function ReasoningSelect/);
  assert.match(client, /'Whale 助手推理强度'/);
  assert.match(client, /'任务推理强度'/);
  assert.match(client, /'顾问推理强度'/);
  assert.match(client, /findCatalogModel\(route, catalog\)\?\.reasoning\?\.defaultEffort/);
  assert.match(client, /saveEffort\('assistantModel'/);
  assert.match(client, /saveEffort\('taskModel'/);
  assert.match(client, /withEffort\(draft\.model, value\)/);
  assert.match(client, /done: \['已完成', 'done'\]/);
});

test('the advisor pane fits the host model menu width instead of forcing a wider clipped box', () => {
  assert.match(client, /\.wh-adv-pane,\.wh-adv-pane \*\{box-sizing:border-box\}/);
  assert.match(client, /\.wh-adv-pane\{width:100%;max-width:100%;min-width:0;/);
  assert.doesNotMatch(client, /\.wh-adv-pane\{[^}]*width:330px/);
  assert.match(client, /\.wh-adv-pane p\{[^}]*overflow-wrap:anywhere/);
  assert.match(client, /\.wh-adv-pane \.wh-save-row \.wh-btn\{white-space:normal;text-align:center\}/);
  assert.match(client, /\[data-model-menu\]:has\(\.wh-adv-pane\)\{[^}]*width:min\(360px,calc\(100vw - 24px\)\)/);
});

test('saving advisor settings also refreshes the new-conversation defaults when they are on', () => {
  const start = client.indexOf('async function save()');
  const end = client.indexOf("setOk('已保存", start);
  const save = client.slice(start, end);
  assert.ok(start > 0 && end > start, 'save() body was located');
  assert.match(save, /advisor-defaults-set/);
  assert.match(save, /const defaults = defaultOn/);
  assert.match(save, /mode: result\.mode, everySteps: result\.everySteps/);
});
