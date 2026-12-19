import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WhaleCore } from '../core.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeAdapter {
  constructor() {
    this.calls = [];
    this.continuations = [];
    this.cancelled = [];
    this.gates = new Map();
    this.sessionSeq = 0;
  }

  async run(task, hooks) {
    this.calls.push(task.id);
    const gate = deferred();
    const sessionId = `session-${task.id}-${++this.sessionSeq}`;
    this.gates.set(task.id, { ...gate, sessionId, hooks });
    await hooks.onSession(sessionId);
    return gate.promise;
  }

  async continue(task, followUp, hooks) {
    this.continuations.push({
      id: task.id, sessionId: task.sessionId, text: followUp.text, brief: followUp.brief,
      ...(followUp.images?.length ? { images: followUp.images } : {}),
    });
    const gate = deferred();
    this.gates.set(task.id, { ...gate, sessionId: task.sessionId, hooks });
    await hooks.onSession(task.sessionId);
    return gate.promise;
  }

  cancel(sessionId) {
    this.cancelled.push(sessionId);
    for (const gate of this.gates.values()) {
      if (gate.sessionId === sessionId) queueMicrotask(() => gate.resolve({ outcome: 'aborted' }));
    }
  }

  complete(id, summary) {
    this.gates.get(id).resolve({ outcome: 'completed', summary });
  }

  fail(id, message) {
    this.gates.get(id).reject(new Error(message));
  }
}

async function waitFor(predicate, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const quiet = { warn() {}, error() {}, info() {} };

async function makeCore(adapter = new FakeAdapter(), options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-core-'));
  const core = new WhaleCore({
    stateDir: path.join(root, 'state'),
    defaultWorkspace: path.join(root, 'work'),
    adapter,
    maxParallel: 2,
    logger: quiet,
    ...options,
  });
  core.init();
  return { core, root, adapter };
}

test('submission auto-dispatches, respects maxParallel, returns report and auto-accepts', async (t) => {
  const { core, root, adapter } = await makeCore();
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  const first = await core.submit({ text: 'Task one' });
  const second = await core.submit({ text: 'Task two' });
  const third = await core.submit({ text: 'Task three' });
  assert.equal(first.tasks.find((x) => x.id === 'T-1').status, 'starting');
  assert.equal(second.tasks.find((x) => x.id === 'T-2').status, 'starting');
  assert.equal(third.tasks.find((x) => x.id === 'T-3').status, 'queued');
  await waitFor(() => adapter.gates.size === 2 && adapter.gates.get('T-1') && adapter.gates.get('T-2'), 'two running tasks');
  assert.deepEqual(adapter.calls, ['T-1', 'T-2']);

  adapter.complete('T-1', 'Checked the deliverable. READY');
  await waitFor(async () => {
    const state = core.snapshot();
    return state.tasks.find((x) => x.id === 'T-1').status === 'done'
      && state.tasks.find((x) => x.id === 'T-3').status === 'running';
  }, 'first completion and third task dispatch');
  let state = core.snapshot();
  const one = state.tasks.find((x) => x.id === 'T-1');
  assert.equal(one.summary, 'Checked the deliverable. READY');
  assert.equal(one.status, 'done');
  assert.equal(one.autoAccepted, true);
  assert.ok(one.acceptedAt);
  assert.match(one.sessionId, /^session-T-1-/);
  const whaleReplies = state.feed.filter((item) => item.role === 'whale' && item.taskId === 'T-1' && item.kind === 'result');
  assert.equal(whaleReplies.length, 1);
  assert.match(whaleReplies[0].text, /Checked the deliverable/);
  assert.match(whaleReplies[0].text, /已完成/);
  assert.doesNotMatch(whaleReplies[0].text, /验收/);
  assert.deepEqual(adapter.calls, ['T-1', 'T-2', 'T-3']);
  await assert.rejects(() => core.acceptTask('T-1'), /等待验收/);
});

test('pause holds the queue; resume releases queued work', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.pause();
  await core.submit({ text: 'Hold this task' });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(core.snapshot().tasks[0].status, 'queued');
  assert.equal(adapter.calls.length, 0);
  await core.resume();
  await waitFor(() => adapter.gates.get('T-1')?.hooks, 'resumed task');
  assert.deepEqual(adapter.calls, ['T-1']);
  assert.equal(core.snapshot().tasks[0].status, 'running');
});

test('running cancellation goes through the driver and a cancelled task can retry in a new session', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Cancel me' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  const firstSession = core.snapshot().tasks[0].sessionId;
  await core.cancelTask('T-1');
  await waitFor(() => core.snapshot().tasks[0].status === 'cancelled', 'cancelled');
  assert.deepEqual(adapter.cancelled, [firstSession]);

  await core.retryTask('T-1');
  await waitFor(() => core.snapshot().tasks[0].status === 'running' && adapter.gates.get('T-1').sessionId !== firstSession, 'retry running');
  let task = core.snapshot().tasks[0];
  assert.equal(task.attempts, 1);
  assert.notEqual(task.sessionId, firstSession);
  adapter.complete('T-1', 'Retry succeeded');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'retry auto-accepted');
  task = core.snapshot().tasks[0];
  assert.equal(task.summary, 'Retry succeeded');
  assert.equal(core.snapshot().feed.filter((item) => item.text === 'Cancel me').length, 1);
});

test('driver failures are visible, never reported as finished, and can be retried', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'This fails' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  adapter.fail('T-1', 'model route unavailable');
  await waitFor(() => core.snapshot().tasks[0].status === 'failed', 'failed');
  let state = core.snapshot();
  assert.match(state.tasks[0].error, /model route unavailable/);
  assert.equal(state.tasks[0].summary, undefined);
  assert.ok(state.feed.some((item) => item.kind === 'error' && /model route unavailable/.test(item.text)));
  await core.retryTask('T-1');
  await waitFor(() => core.snapshot().tasks[0].status === 'running', 'retry running');
  adapter.complete('T-1', 'Recovered');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'auto-accepted');
  state = core.snapshot();
  assert.equal(state.tasks[0].attempts, 1);
  assert.equal(state.tasks[0].summary, 'Recovered');
});

test('state survives restart; an unfinished task is not revived as done', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-recovery-'));
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const options = { stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work'), maxParallel: 1, logger: quiet };
  const adapter1 = new FakeAdapter();
  const first = new WhaleCore({ ...options, adapter: adapter1 });
  first.init();
  await first.submit({ text: 'Survive restart' });
  await waitFor(() => first.snapshot().tasks[0]?.status === 'running', 'first run');
  const oldSession = first.snapshot().tasks[0].sessionId;
  first.dispose();

  const adapter2 = new FakeAdapter();
  const second = new WhaleCore({ ...options, adapter: adapter2 });
  second.init();
  let task = second.snapshot().tasks[0];
  // A dispose can settle the cancelled state before the reload reads the
  // store; both outcomes mean "ended during shutdown", never "done".
  assert.ok(['failed', 'cancelled'].includes(task.status), `unexpected status ${task.status}`);
  assert.equal(task.sessionId, oldSession);
  if (task.status === 'failed') assert.match(task.error, /重载或重启/);
  assert.equal(adapter2.calls.length, 0);

  await second.retryTask('T-1');
  await waitFor(() => second.snapshot().tasks[0].status === 'running', 'retry after restart');
  adapter2.complete('T-1', 'Recovered after restart');
  await waitFor(() => second.snapshot().tasks[0].status === 'done', 'second auto-accepted');
  second.dispose();

  const third = new WhaleCore({ ...options, adapter: new FakeAdapter() });
  third.init();
  task = third.snapshot().tasks[0];
  assert.equal(task.status, 'done');
  assert.equal(task.summary, 'Recovered after restart');
  assert.equal(task.attempts, 1);
  third.dispose();
});

test('relative workdir resolves under the Whale workspace; invalid input is rejected', async (t) => {
  const { core, root } = await makeCore(new FakeAdapter(), { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await assert.rejects(() => core.submit({ text: '   ' }), /请先写下/);
  const state = await core.submit({ text: 'Write in a folder', workdir: 'reports/weekly' });
  assert.equal(state.tasks[0].workdir, path.join(root, 'work', 'reports', 'weekly'));
  assert.equal(state.feed[0].role, 'user');
  await assert.rejects(() => core.acceptTask('T-999'), /找不到/);
});

test('cancelling a starting task marks it cancelled even before a session exists', async (t) => {
  let reachedHooks;
  const adapter = {
    run: async (_task, hooks) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      reachedHooks = hooks.isCancelled();
      return { outcome: hooks.isCancelled() ? 'aborted' : 'completed', summary: 'must not report' };
    },
    async cancel(sessionId) { assert.equal(sessionId, undefined); },
  };
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Cancel during startup' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'starting', 'starting state');
  await core.cancelTask('T-1');
  await waitFor(() => core.snapshot().tasks[0].status === 'cancelled', 'cancelled during startup');
  assert.equal(reachedHooks, true);
  const task = core.snapshot().tasks[0];
  assert.equal(task.sessionId, undefined);
  assert.equal(task.summary, undefined);
  assert.equal(task.cancelRequested, undefined);
});

test('a completion that wins the race with cancel is shown as done, not hidden as cancelled', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Late cancel' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  // The fake cancel cannot abort an already completed gate; resolving the
  // original gate with success models a real completion racing a no-op cancel.
  adapter.gates.get('T-1').resolve({ outcome: 'completed', summary: 'Work had already finished' });
  await core.cancelTask('T-1');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'auto-accepted');
  const task = core.snapshot().tasks[0];
  assert.equal(task.summary, 'Work had already finished');
  assert.equal(task.autoAccepted, true);
  assert.equal(task.cancelRequested, undefined);
  assert.ok(core.snapshot().feed.some((item) => item.kind === 'notice' && /已执行完成，结果已保留/.test(item.text)));
});

test('dispose cancels in-flight agent sessions before a reload can mark them failed and allow a duplicate retry', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Do not leave me running' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  const sessionId = core.snapshot().tasks[0].sessionId;
  core.dispose();
  assert.deepEqual(adapter.cancelled, [sessionId]);
  await waitFor(() => core.snapshot().tasks[0].status === 'cancelled', 'old in-memory task settles as cancelled');
  core.dispose();
  assert.deepEqual(adapter.cancelled, [sessionId], 'dispose is idempotent');
});

test('a follow-up to a completed task continues the same task and session without creating a new item', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Repair the opencode installation' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'first run');
  const originalSession = core.snapshot().tasks[0].sessionId;
  adapter.complete('T-1', 'First fix done');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'first auto-accepted');

  const continued = await core.continueTask('T-1', { text: 'It is the opencode CLI, not the desktop app', prepared: { brief: 'CLI only' } });
  assert.equal(continued.continuedId, 'T-1');
  await waitFor(() => adapter.continuations.length === 1, 'continuation dispatched');
  assert.deepEqual(adapter.continuations[0], { id: 'T-1', sessionId: originalSession, text: 'It is the opencode CLI, not the desktop app', brief: 'CLI only' });
  assert.deepEqual(adapter.calls, ['T-1'], 'no new session was created');
  assert.equal(core.snapshot().tasks.length, 1, 'still one Whale item');
  await waitFor(() => core.snapshot().tasks[0].status === 'running', 'continuation running');
  adapter.complete('T-1', 'Continued fix done');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'continuation auto-accepted');
  const task = core.snapshot().tasks[0];
  assert.equal(task.sessionId, originalSession);
  assert.equal(task.summary, 'Continued fix done');
  assert.equal(task.autoAccepted, true);
  assert.ok(core.snapshot().feed.some((item) => item.kind === 'followup' && /opencode CLI/.test(item.text)));
  assert.equal(core.snapshot().feed.filter((item) => item.kind === 'followup').length, 1);
});

test('a follow-up cannot start a parallel continuation while the task is still running', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Busy task' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  await assert.rejects(() => core.continueTask('T-1', { text: 'extra' }), /正在执行/);
  assert.equal(adapter.continuations.length, 0);
});

test('legacy awaiting_acceptance tasks are auto-accepted once when loaded', async (t) => {
  const adapter = new FakeAdapter();
  const { core, root } = await makeCore(adapter, { maxParallel: 1 });
  t.after(async () => { core.dispose(); await new Promise((resolve) => setTimeout(resolve, 20)); await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  await core.submit({ text: 'Legacy wait' });
  await waitFor(() => core.snapshot().tasks[0]?.status === 'running', 'running');
  adapter.complete('T-1', 'Legacy result');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'done');
  core.dispose();
  const stateFile = path.join(root, 'state', 'state.json');
  const legacy = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  legacy.tasks['T-1'].status = 'awaiting_acceptance';
  delete legacy.tasks['T-1'].acceptedAt;
  delete legacy.tasks['T-1'].autoAccepted;
  await fs.writeFile(stateFile, JSON.stringify(legacy, null, 2));

  const loaded = new WhaleCore({ stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work'), adapter: new FakeAdapter(), maxParallel: 1, logger: quiet });
  loaded.init();
  t.after(() => loaded.dispose());
  const task = loaded.snapshot().tasks[0];
  assert.equal(task.status, 'done');
  assert.equal(task.autoAccepted, true);
  assert.ok(task.acceptedAt);
  assert.equal(loaded.snapshot().feed.filter((item) => /已标记为完成/.test(item.text) && item.kind === 'notice').length, 1);
});

test('pasted images are stored on the task, shown in the feed, and forwarded on continuation', async (t) => {
  const { core, adapter } = await makeCore();
  t.after(() => core.dispose());
  const images = [{ id: 'a.png', path: 'C:/tmp/a.png', mediaType: 'image/png', name: 'a.png', bytes: 10 }];

  await core.submit({ text: '看看这个界面', images });
  await waitFor(() => adapter.calls.length === 1, 'first dispatch');
  const queued = core.snapshot();
  assert.equal(queued.tasks[0].images.length, 1);
  assert.equal(queued.tasks[0].images[0].name, 'a.png');
  const request = queued.feed.find((item) => item.role === 'user' && item.kind === 'request');
  assert.match(request.text, /附带图片 1 张：a\.png/);

  adapter.complete('T-1', 'done');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'done');

  await core.continueTask('T-1', { text: '再按这张图改一下', images });
  await waitFor(() => adapter.continuations.length === 1, 'continuation');
  assert.equal(adapter.continuations[0].images.length, 1);
  assert.equal(adapter.continuations[0].images[0].path, 'C:/tmp/a.png');
});

test('the same request inside ten minutes reuses the existing task instead of dispatching twice', async (t) => {
  const { core, adapter } = await makeCore();
  t.after(() => core.dispose());
  const first = await core.submit({ text: '写一个测试文件' });
  const second = await core.submit({ text: ' 写一个测试文件 ' });
  assert.equal(first.submittedId, 'T-1');
  assert.equal(second.duplicateId, 'T-1');
  assert.equal(second.submittedId, undefined);
  assert.equal(Object.keys(core.state.tasks).length, 1);
  assert.equal(adapter.calls.length, 1);
  assert.ok(core.snapshot().feed.some((item) => item.kind === 'notice' && /没有重复新建/.test(item.text)));
});

test('the queue position is reported while a task has to wait', async (t) => {
  const { core } = await makeCore(new FakeAdapter(), { maxParallel: 1 });
  t.after(() => core.dispose());
  await core.pause();
  const first = await core.submit({ text: '第一个任务' });
  const second = await core.submit({ text: '第二个任务' });
  assert.equal(first.queuePosition, 1);
  assert.equal(second.queuePosition, 2);
});

test('a transient failure is retried once automatically', async (t) => {
  let attempts = 0;
  const adapter = {
    async run() {
      attempts += 1;
      if (attempts === 1) throw new Error('429 rate limit: Token Plan 用量上限');
      return { outcome: 'completed', summary: 'retry ok' };
    },
    async continue() { throw new Error('not used'); },
    cancel() {},
  };
  const { core } = await makeCore(adapter, { maxParallel: 1, retryDelayMs: 50 });
  t.after(() => core.dispose());
  await core.submit({ text: '会自动重试的任务' });
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'auto retry');
  const task = core.snapshot().tasks[0];
  assert.equal(task.attempts, 0, 'manual attempts stay untouched');
  assert.equal(task.autoRetryCount, 1);
  assert.match(task.summary, /retry ok/);
  assert.ok(core.snapshot().feed.some((item) => item.kind === 'retry' && /自动重试/.test(item.text)));
});

test('a long-running task without state changes is reported once as possibly stalled', async (t) => {
  let now = 1_000_000;
  const adapter = new FakeAdapter();
  const { core } = await makeCore(adapter, { maxParallel: 1, now: () => now });
  t.after(() => core.dispose());
  await core.submit({ text: '可能卡住的任务' });
  await waitFor(() => core.snapshot().tasks[0].status === 'running', 'running');
  now += 31 * 60 * 1000;
  await core.checkStalls();
  const task = core.snapshot().tasks[0];
  assert.equal(task.stalled, true);
  const notices = core.snapshot().feed.filter((item) => item.kind === 'notice' && /可能卡住了/.test(item.text));
  assert.equal(notices.length, 1);
  await core.checkStalls();
  assert.equal(core.snapshot().feed.filter((item) => item.kind === 'notice' && /可能卡住了/.test(item.text)).length, 1);
});

test('machine completion checks pass the task and block a done state when they fail', async (t) => {
  const { core, root, adapter } = await makeCore(new FakeAdapter(), { maxParallel: 1 });
  t.after(() => core.dispose());
  await fs.mkdir(path.join(root, 'work'), { recursive: true });
  await fs.writeFile(path.join(root, 'work', 'report.md'), '# 标题\n\nHELLO 内容', 'utf8');

  await core.submit({
    text: '写报告', prepared: { checks: [{ kind: 'contains', file: 'report.md', all: ['HELLO', '标题'] }] },
  });
  await waitFor(() => adapter.calls.length === 1, 'first task');
  adapter.complete('T-1', 'done');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'checks passed');
  assert.equal(core.snapshot().tasks[0].checkResults[0].passed, true);

  await core.submit({
    text: '写第二份报告', prepared: { checks: [{ kind: 'file_exists', file: 'missing.md' }] },
  });
  await waitFor(() => adapter.calls.length === 2, 'second task');
  adapter.complete('T-2', 'done');
  await waitFor(() => core.snapshot().tasks.find((task) => task.id === 'T-2')?.status === 'failed', 'checks blocked');
  const second = core.snapshot().tasks.find((task) => task.id === 'T-2');
  assert.match(second.error, /完成检查未通过/);
  assert.equal(second.checkResults[0].passed, false);
});

test('files received from QQ are stored on the task and named in the request feed', async (t) => {
  const { core, adapter } = await makeCore();
  t.after(() => core.dispose());
  const files = [{ id: 'f1', path: 'C:/tmp/report.pdf', name: 'report.pdf', kind: 'file', bytes: 10 }];
  await core.submit({ text: '看这份文件', files });
  await waitFor(() => adapter.calls.length === 1, 'dispatch');
  const task = core.snapshot().tasks[0];
  assert.equal(task.files.length, 1);
  assert.equal(task.files[0].name, 'report.pdf');
  assert.ok(core.snapshot().feed.some((item) => item.kind === 'request' && /附带文件 1 个：report\.pdf/.test(item.text)));
});

test('spaces group tasks and keep a context brief that later tasks inherit', async (t) => {
  const { core, root, adapter } = await makeCore(new FakeAdapter(), { maxParallel: 1 });
  t.after(() => core.dispose());
  await core.submit({
    text: '写季度报告', prepared: { space: '项目 Alpha', spaceGoal: '完成季度汇报' },
  });
  await waitFor(() => adapter.calls.length === 1, 'first task');
  adapter.complete('T-1', '报告写好了，共 3 页');
  await waitFor(() => core.snapshot().tasks[0].status === 'done', 'done');

  const space = core.snapshot().spaces.find((item) => item.name === '项目 Alpha');
  assert.ok(space, 'space created');
  assert.equal(space.goal, '完成季度汇报');
  assert.equal(core.snapshot().tasks[0].spaceId, space.id);
  assert.equal(core.snapshot().tasks[0].space.name, '项目 Alpha');

  const briefPath = path.join(root, 'state', 'spaces', space.id, 'context.md');
  await waitFor(async () => {
    const text = await fs.readFile(briefPath, 'utf8').catch(() => '');
    return /T-1「写季度报告」完成/.test(text);
  }, 'space brief note');
  const brief = await fs.readFile(briefPath, 'utf8');
  assert.match(brief, /# 项目 Alpha/);
  assert.match(brief, /目标：完成季度汇报/);

  await core.submit({ text: '再补一页附录', prepared: { space: '项目 Alpha' } });
  await waitFor(() => adapter.calls.length === 2, 'second task');
  await waitFor(() => core.snapshot().tasks[0].space?.context?.includes('T-1'), 'space context inherited');
});

test('memory keeps a durable line in MEMORY.md and daily notes', async (t) => {
  const { core, root } = await makeCore();
  t.after(() => core.dispose());
  await core.appendMemory('用户偏好中文简洁汇报', { durable: true });
  await core.appendMemory('今天的临时结论');
  const brief = await core.readMemoryBrief(4000);
  assert.match(brief, /长期记忆：/);
  assert.match(brief, /用户偏好中文简洁汇报/);
  assert.match(brief, /今日记录：/);
  assert.match(brief, /今天的临时结论/);
  const memory = await fs.readFile(path.join(root, 'state', 'memory', 'MEMORY.md'), 'utf8');
  assert.match(memory, /用户偏好中文简洁汇报/);
  assert.doesNotMatch(memory, /今天的临时结论/);
});

test('a verify task waits for an independent reviewer before being marked done', async (t) => {
  const adapter = new FakeAdapter();
  const { core } = await makeCore(adapter, { maxParallel: 2 });
  t.after(() => core.dispose());
  await core.submit({ text: '写季度报告', prepared: { verify: true, acceptance: ['有结论'] } });
  await waitFor(() => adapter.calls.length === 1, 'parent run');
  adapter.complete('T-1', '报告已写，含结论');
  await waitFor(() => core.snapshot().tasks.find((task) => task.id === 'T-1')?.status === 'reviewing', 'reviewing');
  const verifier = core.snapshot().tasks.find((task) => task.verifierOf === 'T-1');
  assert.ok(verifier, 'verifier task created');
  assert.equal(core.snapshot().tasks.find((task) => task.id === 'T-1').verifierTaskId, verifier.id);
  await waitFor(() => adapter.calls.includes(verifier.id), 'verifier run');
  adapter.complete(verifier.id, 'VERDICT: PASS\n已读取报告，满足验收要点');
  await waitFor(() => core.snapshot().tasks.find((task) => task.id === 'T-1')?.status === 'done', 'parent done');
  const parent = core.snapshot().tasks.find((task) => task.id === 'T-1');
  assert.equal(parent.reviewVerdict, 'pass');
  assert.match(parent.summary, /报告已写/);
  assert.match(parent.reviewNote, /已读取报告/);
});

test('a failed independent review sends the original task back to failed', async (t) => {
  const adapter = new FakeAdapter();
  const { core } = await makeCore(adapter, { maxParallel: 2 });
  t.after(() => core.dispose());
  await core.submit({ text: '写架构文档', prepared: { verify: true, acceptance: ['有风险章节'] } });
  await waitFor(() => adapter.calls.length === 1, 'parent run');
  adapter.complete('T-1', '文档已写');
  await waitFor(() => core.snapshot().tasks.find((task) => task.id === 'T-1')?.status === 'reviewing', 'reviewing');
  const verifier = core.snapshot().tasks.find((task) => task.verifierOf === 'T-1');
  await waitFor(() => adapter.calls.includes(verifier.id), 'verifier run');
  adapter.complete(verifier.id, 'VERDICT: FAIL\n缺少风险章节');
  await waitFor(() => core.snapshot().tasks.find((task) => task.id === 'T-1')?.status === 'failed', 'parent failed');
  const parent = core.snapshot().tasks.find((task) => task.id === 'T-1');
  assert.equal(parent.reviewVerdict, 'fail');
  assert.match(parent.error, /独立复核未通过/);
  assert.match(parent.error, /缺少风险章节/);
});
