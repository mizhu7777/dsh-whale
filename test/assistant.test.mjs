import assert from 'node:assert/strict';
import test from 'node:test';
import { WhaleAssistant } from '../assistant.js';

// A fake Host context whose llm.stream yields pre-programmed text.
function fakeContext(reply, requests) {
  return {
    llm: {
      async *stream(request) {
        if (requests) requests.push(request);
        yield { type: 'text-delta', index: 0, text: reply };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
}

function fakeCore() {
  return {
    state: { defaultWorkspace: 'D:\\DSH\\2026\\Whale', tasks: {} },
    snapshot() { return { tasks: [], settings: { assistantModel: null, taskModel: null } }; },
    appendFeed() {},
    async save() {},
    async submit({ text, prepared }) {
      return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }], text, prepared };
    },
  };
}

const catalog = { default: { provider: 'p', model: 'm' }, groups: [] };

test('a reply decision answers without dispatching a task', async () => {
  const assistant = new WhaleAssistant({
    ctx: fakeContext('{"action":"reply","message":"你好，我是 Whale。"}'),
    core: fakeCore(), getCatalog: async () => catalog, logger: { warn() {} },
  });
  let submitted = false;
  assistant.core.submit = async () => { submitted = true; return { submittedId: 'T-1', tasks: [], feed: [] }; };
  const result = await assistant.handleMessage({ text: '你好' });
  assert.equal(result.action, 'reply');
  assert.equal(result.message, '你好，我是 Whale。');
  assert.equal(submitted, false);
});

test('a dispatch decision creates one task with a brief and acceptance points', async () => {
  let captured;
  const core = fakeCore();
  core.submit = async (input) => {
    captured = input;
    core.state.tasks['T-1'] = { id: 'T-1', title: '整理周报', status: 'queued' };
    return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
  };
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({
      action: 'dispatch', title: '整理周报',
      brief: '汇总本周工作并生成 Markdown', acceptance: ['包含三项工作'],
    })),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '帮我写周报' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.prepared.title, '整理周报');
  assert.equal(captured.prepared.brief, '汇总本周工作并生成 Markdown');
  assert.deepEqual(captured.prepared.acceptance, ['包含三项工作']);
  assert.match(result.message, /T-1/);
});

test('an unparseable assistant answer falls back to dispatching the original request', async () => {
  let captured;
  const core = fakeCore();
  core.submit = async (input) => { captured = input; return { submittedId: 'T-2', tasks: [], feed: [{ at: Date.now() }] }; };
  const assistant = new WhaleAssistant({
    ctx: fakeContext('抱歉，我不太确定。'),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '原始需求' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.text, '原始需求');
  assert.match(captured.prepared.warning, /助手分类失败/);
});

test('empty input is rejected before any model call', async () => {
  const assistant = new WhaleAssistant({
    ctx: fakeContext('{}'), core: fakeCore(), getCatalog: async () => catalog, logger: { warn() {} },
  });
  await assert.rejects(() => assistant.handleMessage({ text: '   ' }), /请先写下/);
});

test('a continue decision sends a same-work follow-up to the existing task instead of creating a second one', async () => {
  const core = fakeCore();
  core.state.tasks['T-2'] = {
    id: 'T-2', title: '修复升级失败的 opencode 安装', status: 'done',
    prompt: '帮我看下升级 opencode 失败打不开了', summary: 'opencode v2.6.0 已恢复', updatedAt: 200,
  };
  let continued;
  core.continueTask = async (id, input) => { continued = { id, input }; return { continuedId: id, tasks: [], feed: [] }; };
  let submitted = false;
  core.submit = async () => { submitted = true; return {}; };
  const requests = [];
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({ action: 'continue', taskId: 'T-2', brief: '明确是 opencode CLI' }), requests),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '明确下，我的是opencode cli' });
  assert.equal(result.action, 'continue');
  assert.equal(result.taskId, 'T-2');
  assert.equal(submitted, false);
  assert.deepEqual(continued, { id: 'T-2', input: { text: '明确下，我的是opencode cli', prepared: { brief: '明确是 opencode CLI' } } });
  const prompt = requests[0].messages[0].content[0].text;
  assert.match(prompt, /T-2/);
  assert.match(prompt, /修复升级失败的 opencode 安装/);
  assert.match(prompt, /opencode v2\.6\.0 已恢复/);
  assert.match(requests[0].system, /"action":"continue"/);
});

test('a same-work message for a still-running task answers without creating or continuing another run', async () => {
  const core = fakeCore();
  core.state.tasks['T-2'] = { id: 'T-2', title: '修复 opencode', status: 'running', prompt: '原需求', updatedAt: 200 };
  let continued = false;
  let submitted = false;
  core.continueTask = async () => { continued = true; return {}; };
  core.submit = async () => { submitted = true; return {}; };
  const assistant = new WhaleAssistant({
    ctx: fakeContext('{"action":"continue","taskId":"T-2"}'),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '我是 opencode CLI' });
  assert.equal(result.action, 'reply');
  assert.match(result.message, /执行中/);
  assert.match(result.message, /没有新建任务/);
  assert.equal(continued, false);
  assert.equal(submitted, false);
});
