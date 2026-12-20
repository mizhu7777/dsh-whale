import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { apply, createQQMessageHandler, readOutcome, registerQQInteractionBridge } from '../index.js';

const quiet = { info() {}, warn() {}, error() {} };

test('a provider rejection reported as assistant text is a failure, not a completed task', () => {
  const events = [
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'text', text: '（请求参数有误，请检查后重试。）' }],
          source: { replayState: { response: { responseId: 'badreq-1797700156879017538' } } },
        },
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ];
  const outcome = readOutcome(events);
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.error, /请求参数有误/);
  assert.match(outcome.error, /没有真正执行/);
});

test('a normal completed turn keeps its summary and deliverables', () => {
  const events = [
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已完成检查' }] } } },
    { type: 'deliverables/presented', data: { files: [{ path: 'D:/work/a.md', description: '报告' }] } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ];
  const outcome = readOutcome(events);
  assert.equal(outcome.outcome, 'completed');
  assert.equal(outcome.summary, '已完成检查');
  assert.deepEqual(outcome.deliverables, [{ path: 'D:/work/a.md', description: '报告' }]);
});

test('a zero-token error reply is still treated as a failure without the internal id marker', () => {
  const events = [
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: '请求无效：参数不合法' }] },
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ];
  const outcome = readOutcome(events);
  assert.equal(outcome.outcome, 'failed');
  assert.match(outcome.error, /参数不合法/);
});

test('a zero-usage reply without an error pattern still counts as completed', () => {
  const events = [
    {
      type: 'assistant/message',
      data: {
        message: { content: [{ type: 'text', text: '已完成检查' }] },
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ];
  const outcome = readOutcome(events);
  assert.equal(outcome.outcome, 'completed');
  assert.equal(outcome.summary, '已完成检查');
});

test('an older provider refusal in the same session does not fail a later successful turn', () => {
  const events = [
    {
      type: 'assistant/message',
      data: {
        message: {
          content: [{ type: 'text', text: '（请求参数有误，请检查后重试。）' }],
          source: { replayState: { response: { responseId: 'badreq-1' } } },
        },
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '找到了，已完成' }] } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ];
  const outcome = readOutcome(events);
  assert.equal(outcome.outcome, 'completed');
  assert.equal(outcome.summary, '找到了，已完成');
});

/** Minimal Host context: records tool registrations and the HTTP handler. */
function fakeHost({ prompts, sessionQuery, workspaces = [] }) {
  const disposers = [];
  const record = { tools: [], handlers: [], events: [], prompts };
  const agent = {
    model: { select() {} },
    async whenIdle() {},
    session: {
      snapshotEvents() {
        return [
          { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已完成检查' }] } } },
          { type: 'turn/end', data: { reason: { kind: 'completed' } } },
        ];
      },
    },
  };
  const ctx = {
    logger: quiet,
    get(name) {
      if (name === 'tools') {
        return {
          register(definition) {
            record.tools.push(definition);
            return () => { record.tools = record.tools.filter((item) => item !== definition); };
          },
        };
      }
      if (name === 'modelController') {
        return {
          async catalog() {
            return {
              default: { provider: 'p', model: 'm' },
              routableProviders: ['p'],
              groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }],
              failures: [],
            };
          },
        };
      }
      if (name === 'workspaceRegistry') {
        return {
          list() { return workspaces; },
          async create(cwd) { return { id: 'ws-1', path: cwd }; },
        };
      }
      if (name === 'sessionQuery') return sessionQuery;
      return undefined;
    },
    on(event, handler) { record.events.push({ event, handler }); },
    effect(fn) {
      const result = fn();
      if (typeof result === 'function') disposers.push(result);
    },
    sessionController: {
      async create() { return { sessionId: 'session-1' }; },
      async resolveAgent() { return { agent }; },
      async prompt(request) { record.prompts.push(request); },
      async rename() {},
      cancel() {},
    },
    webServer: {
      register(route) { record.handlers.push(route); return () => {}; },
    },
    llm: {
      listProviders() { return []; },
      async *stream() {
        yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'reply', message: '好的' }) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  return { ctx, record, dispose: () => { for (const dispose of disposers.reverse()) dispose(); } };
}

function request(method, url, body) {
  const stream = body === undefined ? Readable.from([]) : Readable.from([Buffer.from(JSON.stringify(body))]);
  stream.method = method;
  stream.url = url;
  stream.headers = body === undefined ? {} : { 'content-type': 'application/json' };
  return stream;
}

function response() {
  const res = {
    headersSent: false,
    status: 0,
    body: '',
    writeHead(status) { this.status = status; this.headersSent = true; },
    end(body) { this.body = String(body ?? ''); },
  };
  return res;
}

async function waitFor(predicate, label = 'condition') {
  const started = Date.now();
  while (Date.now() - started < 3000) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('a pasted screenshot uploads, stores on disk, and reaches the dispatched session as an image part', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-integration-'));
  const prompts = [];
  const host = fakeHost({ prompts });
  t.after(async () => {
    host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  apply(host.ctx, { stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work') });
  const route = host.record.handlers[0];
  assert.equal(route?.path, '/whale/api');
  const peer = { principal: { kind: 'owner' } };

  const bytes = Buffer.from('fake-png-bytes');
  const upload = response();
  await route.handler(request('POST', '/whale/api/upload-image', {
    mediaType: 'image/png', name: 'shot.png', data: bytes.toString('base64'),
  }), upload, peer);
  assert.equal(upload.status, 200, upload.body);
  const uploaded = JSON.parse(upload.body);
  assert.match(uploaded.id, /^[0-9a-f-]{36}\.png$/);
  assert.equal(uploaded.bytes, bytes.length);
  const stored = await fs.readFile(path.join(root, 'state', 'uploads', uploaded.id));
  assert.deepEqual(stored, bytes);

  const reply = response();
  await route.handler(request('POST', '/whale/api/submit', {
    text: '看看这张截图的界面', images: [{ id: uploaded.id, name: 'shot.png' }],
  }), reply, peer);
  // The fake assistant answers with a reply, so this submission does not dispatch.
  assert.equal(reply.status, 200, reply.body);

  // A dispatch is what carries images into an execution session; drive that
  // path through the assistant's own decision shape instead.
  host.ctx.llm.stream = async function* stream() {
    yield {
      type: 'text-delta', index: 0,
      text: JSON.stringify({ action: 'dispatch', title: '看截图', brief: '按截图修复', acceptance: ['正常'] }),
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  const dispatched = response();
  await route.handler(request('POST', '/whale/api/submit', {
    text: '按这张截图修复界面', images: [{ id: uploaded.id, name: 'shot.png' }],
  }), dispatched, peer);
  assert.equal(dispatched.status, 200, dispatched.body);
  await waitFor(() => prompts.length === 1, 'execution prompt');

  const content = prompts[0].content;
  assert.equal(content[0].type, 'text');
  assert.match(content[0].text, /Whale 派发的独立任务/);
  assert.match(content[0].text, /2–4 段自然语言/);
  assert.match(content[0].text, /不要写标题层级、不要用表格、不要罗列长清单/);
  assert.doesNotMatch(content[0].text, /交付报告/);
  assert.equal(content[1].type, 'image');
  assert.equal(content[1].mediaType, 'image/png');
  assert.equal(content[1].data, bytes.toString('base64'));
  assert.equal(content[1].name, 'shot.png');

  const state = JSON.parse(await fs.readFile(path.join(root, 'state', 'state.json'), 'utf8'));
  const tasks = Object.values(state.tasks);
  const task = tasks.find((item) => item.title === '看截图');
  assert.ok(task, 'dispatch created a task');
  assert.equal(task.images[0].mediaType, 'image/png');
  assert.equal(task.images[0].name, 'shot.png');
});

test('whale_send_file is registered and refuses files outside the Whale/task roots', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-integration-tool-'));
  const host = fakeHost({ prompts: [] });
  t.after(async () => {
    host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  apply(host.ctx, { stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work') });
  const tool = host.record.tools.find((item) => item.name === 'whale_send_file');
  assert.ok(tool, 'whale_send_file registered');
  assert.deepEqual(tool.parameters.required, ['file_path']);

  const outside = path.join(root, 'outside.txt');
  await fs.writeFile(outside, 'secret');
  await assert.rejects(() => tool.execute({ file_path: outside }), /只允许发送/);
});

test('whale_history lists, searches, and reads same-directory sessions only', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-history-'));
  const cwd = 'D:\\work\\alpha';
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { id: 's-old', cwd, createdAt: 2000 } },
        { header: { id: 's-new', cwd, createdAt: 3000 } },
        { header: { id: 's-foreign', cwd: 'D:\\work\\beta', createdAt: 4000 } },
        { header: { id: 's-caller', cwd, createdAt: 5000 } },
      ];
    },
    async readTitleSnapshots(ids) {
      return ids.map((id) => ({
        sessionId: id, status: 'fulfilled',
        value: { title: { title: id === 's-new' ? '新会话' : '旧会话' } },
      }));
    },
    async searchSessions(request) {
      assert.equal(request.sessionFilters[0].kind, 'cwd');
      assert.deepEqual(request.sessionFilters[0].values, [cwd]);
      return {
        items: [{
          header: { id: 's-new', cwd, createdAt: 3000 },
          bestMatch: { snippet: '改接口的超时问题' },
        }],
      };
    },
    async readSession(id) {
      if (id === 's-foreign') {
        return {
          session: { id: 's-foreign', cwd: 'D:\\work\\beta', createdAt: 4000 },
          events: [{ type: 'user/message', time: 4000, data: { content: [{ type: 'text', text: '别的项目' }] } }],
        };
      }
      if (id !== 's-new') throw new Error('missing');
      return {
        session: { id: 's-new', cwd, createdAt: 3000 },
        events: [
          { type: 'user/message', time: 3000, data: { content: [{ type: 'text', text: '帮我改接口' }] } },
          { type: 'assistant/message', time: 4000, data: { message: { content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: '改好了' }] } } },
        ],
      };
    },
  };
  const host = fakeHost({ prompts: [], sessionQuery });
  t.after(async () => {
    host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  apply(host.ctx, { stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work') });
  const tool = host.record.tools.find((item) => item.name === 'whale_history');
  assert.ok(tool, 'whale_history registered');
  const exec = { agent: { session: { header: { cwd, id: 's-caller' } } } };

  const listed = await tool.execute({ action: 'list' }, exec);
  assert.match(listed.text, /s-new/);
  assert.match(listed.text, /新会话/);
  assert.doesNotMatch(listed.text, /s-foreign/);
  assert.doesNotMatch(listed.text, /s-caller/);

  const searched = await tool.execute({ action: 'search', query: '超时' }, exec);
  assert.match(searched.text, /改接口的超时问题/);
  assert.match(searched.text, /s-new/);

  const read = await tool.execute({ action: 'read', session_id: 's-new' }, exec);
  assert.match(read.text, /用户：帮我改接口/);
  assert.match(read.text, /助手：改好了/);
  assert.doesNotMatch(read.text, /hidden/);

  await assert.rejects(() => tool.execute({ action: 'read', session_id: 's-foreign' }, exec), /只能读取当前工作目录/);
});

test('QQ command handler lists tasks and continues the named task without the assistant', async () => {
  const calls = [];
  const core = {
    state: { tasks: { 'T-3': { id: 'T-3', title: '改接口', workdir: 'D:\\work\\alpha', status: 'done' } } },
    snapshot: () => ({ tasks: [{ id: 'T-3', status: 'done', title: '改接口', workdir: 'D:\\work\\alpha' }] }),
    async continueTask(id, input) { calls.push(['continue', id, input.text]); },
    appendFeed(role, text, taskId, kind) { calls.push(['feed', role, taskId, kind]); },
    async save() { calls.push(['save']); },
  };
  const assistant = { async handleMessage() { throw new Error('assistant must not be called for commands'); } };
  const handle = createQQMessageHandler(core, assistant);
  assert.deepEqual(await handle({ action: 'list' }), [
    { id: 'T-3', status: 'done', title: '改接口', workdir: 'D:\\work\\alpha' },
  ]);
  const result = await handle({ action: 'continue', taskId: 'T-3', text: '再加一个字段' });
  assert.match(result.message, /已按 \/continue 并入 T-3/);
  assert.equal(calls[0][0], 'continue');
  assert.equal(calls[0][2], '再加一个字段');
  assert.ok(calls.some((item) => item[0] === 'feed' && item[3] === 'accepted'));
  assert.ok(calls.some((item) => item[0] === 'save'));
});

test('QQ approval bridge asks the owner and returns the decision', async () => {
  const host = fakeHost({ prompts: [] });
  const core = { state: { tasks: {
    'T-1': { id: 'T-1', title: '写文件', sessionId: 's1', status: 'running' },
  } } };
  const notified = [];
  const qq = { phase: 'bound', async notify(text) { notified.push(text); } };
  const bridge = registerQQInteractionBridge(host.ctx, core, qq);
  const handler = host.record.events.find((entry) => entry.event === 'tools/pre-execute').handler;

  let resolved;
  const pending = handler(
    { agent: { id: 's1' }, name: 'write' },
    async () => ({ kind: 'ask', reason: '写工作区外文件' }),
  ).then((value) => { resolved = value; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const id = /\/allow ([0-9A-F]+)/.exec(notified[0])[1];
  assert.match(notified[0], /任务 T-1「写文件」请求权限：write/);
  assert.equal(bridge.respondApproval(id, true), true);
  await pending;
  assert.deepEqual(resolved, { kind: 'allow' });

  let denied;
  const pendingDeny = handler(
    { agent: { id: 's1' }, name: 'write' },
    async () => ({ kind: 'ask', reason: '再次请求' }),
  ).then((value) => { denied = value; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const denyId = /\/allow ([0-9A-F]+)/.exec(notified[1])[1];
  bridge.respondApproval(denyId, false);
  await pendingDeny;
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /QQ/);
});

test('QQ question bridge forwards a single-choice answer', async () => {
  const host = fakeHost({ prompts: [] });
  const core = { state: { tasks: {
    'T-2': { id: 'T-2', title: '选方案', sessionId: 's2', status: 'running' },
  } } };
  const notified = [];
  const qq = { phase: 'bound', async notify(text) { notified.push(text); } };
  const bridge = registerQQInteractionBridge(host.ctx, core, qq);
  const handler = host.record.events.find((entry) => entry.event === 'user-questions/request').handler;
  const request = {
    agent: { id: 's2' },
    questions: [{
      id: 'q1', question: '用哪个方案？',
      options: [{ label: '方案 A' }, { label: '方案 B' }],
    }],
  };
  let resolved;
  const pending = handler(request, async () => ({ answers: [] })).then((value) => { resolved = value; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const id = /\/answer ([0-9A-F]+)/.exec(notified[0])[1];
  assert.match(notified[0], /1\. 方案 A/);
  assert.equal(bridge.respondAnswer(id, '2'), true);
  await pending;
  assert.deepEqual(resolved, { answers: [{ id: 'q1', selected: ['方案 B'] }] });
});

test('durable memory is injected into a dispatched task prompt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-memory-'));
  const prompts = [];
  const host = fakeHost({ prompts });
  t.after(async () => {
    host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  apply(host.ctx, { stateDir: path.join(root, 'state'), defaultWorkspace: path.join(root, 'work') });
  const memoryTool = host.record.tools.find((item) => item.name === 'whale_memory');
  assert.ok(memoryTool, 'whale_memory registered');
  await memoryTool.execute({ action: 'append', text: '用户喜欢中文简洁汇报', durable: true });

  host.ctx.llm.stream = async function* stream() {
    yield {
      type: 'text-delta', index: 0,
      text: JSON.stringify({ action: 'dispatch', title: '写报告', brief: '写一份报告', acceptance: [] }),
    };
    yield { type: 'finish', reason: { kind: 'stop' } };
  };
  const route = host.record.handlers[0];
  const peer = { principal: { kind: 'owner' } };
  const res = response();
  await route.handler(request('POST', '/whale/api/submit', { text: '写一份报告' }), res, peer);
  assert.equal(res.status, 200, res.body);
  await waitFor(() => prompts.length === 1, 'execution prompt');
  assert.match(prompts[0].content[0].text, /长期记忆/);
  assert.match(prompts[0].content[0].text, /用户喜欢中文简洁汇报/);
});
