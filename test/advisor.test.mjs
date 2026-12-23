import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Advisor, compactTranscript } from '../advisor.js';

const quiet = { info() {}, warn() {}, error() {} };

test('compactTranscript includes main-model text and tool evidence while skipping injected context', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '帮我检查项目' }], source: { kind: 'user' } } },
    {
      type: 'assistant/message',
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '隐藏的推理' },
            { type: 'text', text: '我先检查项目结构' },
          ],
        },
      },
    },
    { type: 'tool/call', data: { name: 'read', arguments: '{"file_path":"a.js"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: '文件内容' }] } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'runtime context' }], source: { kind: 'runtime-context' } } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '[Whale 顾问 · 定期审阅]\n建议' }], source: { kind: 'user' } } },
  ];
  const transcript = compactTranscript(events);
  assert.match(transcript, /用户\/输入：帮我检查项目/);
  assert.match(transcript, /主模型：我先检查项目结构/);
  assert.match(transcript, /工具调用 read：\{"file_path":"a\.js"\}/);
  assert.match(transcript, /工具结果：文件内容/);
  assert.doesNotMatch(transcript, /隐藏的推理/);
  assert.doesNotMatch(transcript, /runtime context/);
  assert.doesNotMatch(transcript, /\[Whale 顾问/);
});

test('periodic advisor reviews the input starting this step, reads assistant messages, and forwards the signal', async () => {
  const requests = [];
  const ctx = {
    llm: {
      async *stream(request) {
        requests.push(request);
        yield { type: 'text-delta', text: '建议：补跑测试。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  const advisor = new Advisor({
    ctx,
    stateDir: 'unused-by-beforeStep',
    getCatalog: async () => ({ default: { provider: 'p', model: 'm' }, groups: [] }),
    logger: quiet,
  });
  advisor.settings.sessions.s1 = { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 1 };
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '旧目标' }], source: { kind: 'user' } } },
    { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '旧回答' }] } } },
  ];
  let snapshot = events;
  const session = { header: { origin: 'user', delegationDepth: 0 }, snapshotEvents: () => snapshot };
  const agent = { id: 's1', session };
  const controller = new AbortController();
  // These two messages are claimed for the new step but not yet appended to
  // the session log when agent/pre-step runs.
  const pending = [
    { role: 'user', id: 'u-new', content: [{ type: 'text', text: '新目标' }], source: { kind: 'user' } },
    { role: 'user', id: 'ctx-new', content: [{ type: 'text', text: 'runtime snapshot' }], source: { kind: 'runtime-context' } },
  ];

  const first = await advisor.beforeStep({ agent, step: 2, signal: controller.signal }, async () => ({ kind: 'enter', messages: pending }));
  assert.equal(requests.length, 1);
  assert.ok(requests[0].signal instanceof AbortSignal, 'consultation forwards an abortable signal');
  assert.equal(requests[0].signal.aborted, false);
  const prompt = requests[0].messages[0].content[0].text;
  assert.match(prompt, /用户\/输入：旧目标/);
  assert.match(prompt, /主模型：旧回答/);
  assert.match(prompt, /用户\/输入：新目标/);
  assert.doesNotMatch(prompt, /runtime snapshot/);
  assert.equal(first.messages.length, 3);
  assert.equal(first.messages[0], pending[0]);
  assert.match(first.messages[2].content[0].text, /^\[Whale 顾问 · 定期审阅/);
  assert.match(first.messages[2].content[0].text, /建议：补跑测试。/);

  // First step of a new session: the snapshot is empty, but the claimed input still reaches the advisor.
  snapshot = [];
  const fresh = await advisor.beforeStep({ agent, step: 1, signal: controller.signal }, async () => ({ kind: 'enter', messages: pending }));
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages[0].content[0].text, /用户\/输入：新目标/);
  assert.equal(fresh.messages.length, 3);

  // An already-cancelled step must not start another advisor request.
  const aborted = new AbortController();
  aborted.abort();
  const cancelled = await advisor.beforeStep({ agent, step: 3, signal: aborted.signal }, async () => ({ kind: 'enter', messages: pending }));
  assert.equal(requests.length, 2);
  assert.equal(cancelled.messages.length, pending.length);
});

test('advisor settings roll back in memory when persistence fails', async () => {
  const catalog = {
    default: { provider: 'p', model: 'm' },
    groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }],
  };
  const advisor = new Advisor({
    ctx: {},
    stateDir: 'unused-by-set',
    getCatalog: async () => catalog,
    logger: quiet,
  });
  advisor.persist = async () => { throw new Error('disk full'); };
  const desired = { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 3 };
  await assert.rejects(() => advisor.set('s1', desired), /disk full/);
  assert.deepEqual(advisor.get('s1'), { mode: 'off', model: null, everySteps: 5, finalReview: false });

  const previous = { mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5, finalReview: false };
  advisor.settings.sessions.s1 = previous;
  await assert.rejects(() => advisor.set('s1', desired), /disk full/);
  assert.deepEqual(advisor.get('s1'), previous);
});
test('advice is capped with an explicit note and NO_CONCERNS yields nothing', () => {
  const advisor = new Advisor({
    ctx: { on() {}, get() {}, effect(fn) { fn(); }, llm: {} },
    stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  assert.equal(advisor.buildAdvice('NO_CONCERNS'), '');
  const capped = advisor.buildAdvice('x'.repeat(3000));
  assert.ok(capped.length < 3000);
  assert.match(capped, /建议已截断/);
});

test('new conversations inherit advisor defaults only when enabled', () => {
  const advisor = new Advisor({
    ctx: { on() {}, get() {}, effect(fn) { fn(); }, llm: {} },
    stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.defaults = { enabled: true, mode: 'on-demand', everySteps: 7, model: { provider: 'p', model: 'm' } };
  const cfg = advisor.get('fresh');
  assert.equal(cfg.mode, 'on-demand');
  assert.equal(cfg.everySteps, 7);
  assert.deepEqual(cfg.model, { provider: 'p', model: 'm' });
  advisor.settings.defaults = { enabled: false };
  assert.equal(advisor.get('fresh').mode, 'off');
});

test('a session config written before the delivery-review switch loads as off', () => {
  const advisor = new Advisor({
    ctx: { on() {}, get() {}, effect(fn) { fn(); }, llm: {} },
    stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.sessions.s1 = { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 5 };
  assert.equal(advisor.get('s1').finalReview, false);
});

test('an on-demand consultation failure returns actionable text and records the outcome', async () => {
  let registered;
  const ctx = {
    get: (name) => (name === 'tools' ? { register(definition) { registered = definition; return () => {}; } } : undefined),
    on() {},
    effect(fn) { fn(); },
    llm: {
      async *stream() {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: '429 用量上限' } } };
      },
    },
  };
  const advisor = new Advisor({
    ctx, stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.sessions.s1 = { mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5 };
  advisor.registerTool();
  const session = {
    snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }],
  };
  const result = await registered.execute({}, { agent: { id: 's1', session } });
  assert.match(result.status, /顾问调用失败/);
  assert.equal(result.advice, '');
  assert.equal(advisor.get('s1').lastReview.outcome, 'failed');
});

const oneMessageSession = {
  snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }],
};

test('a review truncated by the token ceiling keeps the advice it wrote', async () => {
  const ctx = {
    on() {}, get() {}, effect(fn) { fn(); },
    llm: {
      async *stream() {
        yield { type: 'text-delta', text: '建议：补跑测试。' };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
      },
    },
  };
  const advisor = new Advisor({ ctx, stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet });
  const advice = await advisor.consult(oneMessageSession, { provider: 'p', model: 'm' }, '', undefined, [], 1000);
  assert.equal(advice, '建议：补跑测试。');
});

test('a review that spends the whole budget before answering is reported as failed', async () => {
  const ctx = {
    on() {}, get() {}, effect(fn) { fn(); },
    llm: {
      async *stream() {
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
      },
    },
  };
  const advisor = new Advisor({ ctx, stateDir: 'unused', getCatalog: async () => ({ default: null, groups: [] }), logger: quiet });
  await assert.rejects(
    () => advisor.consult(oneMessageSession, { provider: 'p', model: 'm' }, '', undefined, [], 1000),
    /没有给出答复/,
  );
});

test('turning on new-conversation defaults resolves the DSH default advisor model', async () => {
  const catalog = {
    default: { provider: 'p', model: 'm' },
    groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }],
  };
  const advisor = new Advisor({ ctx: {}, stateDir: 'unused', getCatalog: async () => catalog, logger: quiet });
  advisor.persist = async () => {};
  const saved = await advisor.setDefaults({ enabled: true, mode: 'periodic', everySteps: 5, model: null });
  assert.deepEqual(saved.model, { provider: 'p', model: 'm' });
  const cfg = advisor.get('fresh-session');
  assert.equal(cfg.mode, 'periodic');
  assert.deepEqual(cfg.model, { provider: 'p', model: 'm' });
});

test('a stored default-on advisor settings without a model is repaired on load', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-advisor-'));
  try {
    await fsp.writeFile(path.join(dir, 'advisor.json'), JSON.stringify({
      sessions: {},
      defaults: { enabled: true, mode: 'periodic', everySteps: 5, model: null },
    }));
    const catalog = {
      default: { provider: 'p', model: 'm' },
      groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }],
    };
    const advisor = new Advisor({
      ctx: { on() {}, get() {}, effect(fn) { fn(); }, llm: {} },
      stateDir: dir, getCatalog: async () => catalog, logger: quiet,
    });
    await advisor.init();
    assert.deepEqual(advisor.getDefaults().model, { provider: 'p', model: 'm' });
    assert.equal(advisor.getDefaults().finalReview, false);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

const reviewableSession = () => {
  const appended = [];
  return {
    appended,
    header: { origin: 'user', delegationDepth: 0 },
    snapshotEvents: () => [{ type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } }],
    append: (type, data) => appended.push({ type, data }),
  };
};

const advisingContext = (calls) => ({
  on() {}, get() {}, effect(fn) { fn(); },
  llm: {
    async *stream() {
      calls.push(1);
      yield { type: 'text-delta', text: '建议：补跑测试。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  },
});

test('the delivery review stays silent unless the session turns its own switch on', async () => {
  const calls = [];
  const advisor = new Advisor({
    ctx: advisingContext(calls), stateDir: 'unused',
    getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.sessions.s1 = { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 5 };
  const session = reviewableSession();
  await advisor.finalReview({ id: 's1', session }, 1, undefined);
  assert.equal(calls.length, 0);
  assert.equal(session.appended.length, 0);
});

test('the delivery review appends one marked message per turn when switched on', async () => {
  const calls = [];
  const advisor = new Advisor({
    ctx: advisingContext(calls), stateDir: 'unused',
    getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.sessions.s1 = {
    mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 5, finalReview: true,
  };
  const session = reviewableSession();
  const agent = { id: 's1', session };
  await advisor.finalReview(agent, 1, undefined);
  await advisor.finalReview(agent, 1, undefined);
  assert.equal(calls.length, 1);
  assert.equal(session.appended.length, 1);
  assert.equal(session.appended[0].type, 'user/message');
  assert.match(session.appended[0].data.content[0].text, /^\[Whale 顾问 · 交付审阅/);
});

test('on-demand sessions never get an automatic delivery review', async () => {
  const calls = [];
  const advisor = new Advisor({
    ctx: advisingContext(calls), stateDir: 'unused',
    getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  advisor.settings.sessions.s1 = {
    mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5, finalReview: true,
  };
  const session = reviewableSession();
  await advisor.finalReview({ id: 's1', session }, 1, undefined);
  assert.equal(calls.length, 0);
  assert.equal(session.appended.length, 0);
});

/**
 * Boot an Advisor over a real temp config file with a fake Host that exposes
 * only the services the on-demand visibility wiring uses.
 */
async function advisorWithHost({ sessions = {}, agents = [] } = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'whale-advisor-gate-'));
  await fsp.writeFile(path.join(dir, 'advisor.json'), JSON.stringify({ sessions, defaults: null }));
  const sections = [];
  const handlers = new Map();
  const ctx = {
    get(name) {
      if (name === 'systemPrompt') return { section(def) { sections.push(def); return () => {}; } };
      if (name === 'agents') return { list: () => agents };
      return undefined;
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    effect(fn) { return fn(); },
    llm: {},
  };
  const advisor = new Advisor({
    ctx, stateDir: dir, getCatalog: async () => ({ default: null, groups: [] }), logger: quiet,
  });
  await advisor.init();
  return { advisor, sections, handlers, dir };
}

function gateableAgent(id, header = {}) {
  const masks = [];
  return {
    id, session: { header }, masks,
    ctx: {
      tools: {
        restrict(filter) {
          const mask = { filter, disposed: false };
          masks.push(mask);
          return () => { mask.disposed = true; };
        },
      },
    },
  };
}

test('on-demand sessions get advisor usage guidance in the system prompt, others do not', async () => {
  const { sections, dir } = await advisorWithHost({
    sessions: {
      od: { mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5 },
      pd: { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 5 },
      off: { mode: 'off', model: null, everySteps: 5 },
    },
  });
  try {
    const section = sections.find((candidate) => candidate.name === 'whale:advisor-on-demand');
    assert.ok(section, 'guidance section is registered');
    assert.equal(typeof section.text, 'function');
    const od = section.text({ session: { id: 'od', header: {} } });
    assert.match(od, /按需调用已在本会话开启/);
    assert.match(od, /动手写文件/);
    assert.match(od, /认为任务完成时/);
    assert.equal(section.text({ session: { id: 'pd', header: {} } }), '');
    assert.equal(section.text({ session: { id: 'off', header: {} } }), '');
    assert.equal(section.text({ session: { id: 'od', header: { origin: 'subagent' } } }), '');
    assert.equal(section.text({}), '');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('the advisor tool is hidden outside on-demand mode and follows settings changes', async () => {
  const od = gateableAgent('od');
  const pd = gateableAgent('pd');
  const sub = gateableAgent('sub', { origin: 'subagent' });
  const { advisor, dir } = await advisorWithHost({
    sessions: {
      od: { mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5 },
      pd: { mode: 'periodic', model: { provider: 'p', model: 'm' }, everySteps: 5 },
      sub: { mode: 'on-demand', model: { provider: 'p', model: 'm' }, everySteps: 5 },
    },
    agents: [od, pd, sub],
  });
  try {
    assert.equal(od.masks.length, 0, 'on-demand session keeps the tool');
    assert.deepEqual(pd.masks[0].filter, { deny: ['whale_consult_advisor'] });
    assert.deepEqual(sub.masks[0].filter, { deny: ['whale_consult_advisor'] }, 'subagent sessions do not get the tool');
    await advisor.set('pd', { mode: 'on-demand' });
    assert.equal(pd.masks[0].disposed, true, 'switching to on-demand lifts the mask');
    assert.equal(pd.masks.length, 1);
    await advisor.set('pd', { mode: 'periodic' });
    assert.equal(pd.masks.length, 2, 'switching back hides the tool again');
    await advisor.set('od', { mode: 'off' });
    assert.equal(od.masks.length, 1, 'turning on-demand off hides the tool');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
