import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WhaleAssistant } from '../assistant.js';

// A fake Host context whose llm.stream yields pre-programmed text.
function fakeContext(reply, requests, attachments = null) {
  return {
    get(name) {
      return name === 'attachments' ? attachments : undefined;
    },
    llm: {
      async *stream(request) {
        if (requests) requests.push(request);
        yield { type: 'text-delta', index: 0, text: reply };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
}

// Stand-in for the Host attachments service: encoded parts become durable refs.
function fakeAttachments() {
  return {
    async admitPromptContent(parts) {
      return parts.map((part) => (part.type !== 'image' ? part : {
        type: 'image',
        attachment: {
          attachmentId: 'A-1', mediaType: part.mediaType,
          bytes: Buffer.from(part.data, 'base64').length, width: 1, height: 1,
          ...(part.name ? { name: part.name } : {}),
        },
      }));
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
  assert.match(result.message, /完成后把结果发你/);
  assert.doesNotMatch(result.message, /验收/);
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

test('pasted images reach the assistant model and the dispatched task', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-assistant-'));
  try {
    const imagePath = path.join(dir, 'shot.png');
    const bytes = Buffer.from('fake-png-bytes');
    await fs.writeFile(imagePath, bytes);

    const requests = [];
    let captured;
    const core = fakeCore();
    core.state.tasks['T-1'] = { id: 'T-1', title: '看截图', status: 'queued' };
    core.submit = async (input) => {
      captured = input;
      return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
    };
    const assistant = new WhaleAssistant({
      ctx: fakeContext(JSON.stringify({
        action: 'dispatch', title: '看截图', brief: '按截图修复问题', acceptance: ['界面恢复正常'],
      }), requests, fakeAttachments()),
      core, getCatalog: async () => catalog, logger: { warn() {} },
    });

    const images = [{ id: 'a.png', path: imagePath, mediaType: 'image/png', name: 'shot.png', bytes: bytes.length }];
    const result = await assistant.handleMessage({ text: '看看这个界面哪里不对', images });

    const content = requests[0].messages[0].content;
    assert.equal(content[0].type, 'text');
    assert.match(content[0].text, /附带 1 张用户粘贴的图片/);
    assert.equal(content[1].type, 'image');
    assert.equal(content[1].attachment.mediaType, 'image/png');
    assert.equal(content[1].attachment.bytes, bytes.length);
    assert.equal(content[1].attachment.name, 'shot.png');
    assert.equal(content[1].data, undefined);
    assert.equal(captured.images.length, 1);
    assert.equal(captured.images[0].path, imagePath);
    assert.equal(result.action, 'dispatch');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the assistant sees task directories and registered DSH workspaces to resolve project references', async () => {
  const requests = [];
  let captured;
  const core = fakeCore();
  core.state.tasks = {
    'T-3': {
      id: 'T-3', title: '改接口', status: 'done', prompt: '改接口', summary: '改好了',
      workdir: 'D:\\work\\alpha', createdAt: 1700000000000, updatedAt: 1700000005000,
    },
  };
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
  };
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({
      action: 'dispatch', title: '继续 alpha',
      brief: '继续 alpha 项目的接口修改', acceptance: [],
      workdir: 'D:/work/alpha',
    }), requests),
    core, getCatalog: async () => catalog, logger: { warn() {} },
    getWorkspaces: async () => [{ title: 'alpha', path: 'D:/work/alpha' }, { title: 'beta', path: 'D:/work/beta' }],
  });

  const result = await assistant.handleMessage({ text: '接着 alpha 那个项目继续改接口' });
  const prompt = requests[0].messages[0].content[0].text;
  assert.match(prompt, /已有 DSH 工作区/);
  assert.match(prompt, /"title":"alpha"/);
  assert.match(prompt, /"dir":"D:\\\\work\\\\alpha"/);
  assert.match(prompt, /"updatedAt":"2023-11-14T/);
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.workdir, 'D:/work/alpha');
});

test('an image-only message is accepted and dispatched with the image', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-assistant-image-only-'));
  try {
    const imagePath = path.join(dir, 'shot.png');
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await fs.writeFile(imagePath, bytes);

    const requests = [];
    let captured;
    const core = fakeCore();
    core.state.tasks['T-1'] = { id: 'T-1', title: '看图', status: 'queued' };
    core.submit = async (input) => {
      captured = input;
      return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
    };
    const assistant = new WhaleAssistant({
      ctx: fakeContext(
        JSON.stringify({ action: 'dispatch', title: '看图', brief: '看截图处理', acceptance: [] }),
        requests, fakeAttachments(),
      ),
      core, getCatalog: async () => catalog, logger: { warn() {} },
    });

    const result = await assistant.handleMessage({
      text: '',
      images: [{ id: 'a.png', path: imagePath, mediaType: 'image/png', name: 'shot.png', bytes: bytes.length }],
    });
    assert.equal(result.action, 'dispatch');
    assert.equal(captured.images.length, 1);
    assert.match(captured.text, /没有附带文字说明/);
    assert.equal(requests[0].messages[0].content[1].type, 'image');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dispatch machine checks are parsed and forwarded to the task', async () => {
  let captured;
  const core = fakeCore();
  core.state.tasks['T-1'] = { id: 'T-1', title: '写报告', status: 'queued' };
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
  };
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({
      action: 'dispatch', title: '写报告', brief: '输出 report.md',
      acceptance: ['包含小结'],
      checks: [
        { kind: 'file_exists', file: 'report.md' },
        { kind: 'contains', file: 'report.md', all: ['小结'] },
        { kind: 'bogus', file: 'x' },
      ],
    })),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '写一份报告到 report.md' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.prepared.checks.length, 2);
  assert.deepEqual(captured.prepared.checks[0], { kind: 'file_exists', file: 'report.md' });
  assert.deepEqual(captured.prepared.checks[1].all, ['小结']);
});

test('a dispatch may join a named space, which the assistant sees in its context', async () => {
  let captured;
  const requests = [];
  const core = fakeCore();
  core.state.tasks['T-1'] = { id: 'T-1', title: '写报告', status: 'queued' };
  core.snapshot = () => ({
    tasks: [], settings: { assistantModel: null, taskModel: null },
    spaces: [{ id: 'S-1', name: '项目 Alpha', goal: '季度汇报', openTaskCount: 1 }],
  });
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
  };
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({
      action: 'dispatch', title: '写附录', brief: '给 Alpha 报告加附录',
      acceptance: [], space: '项目 Alpha',
    }), requests),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '给 Alpha 报告加一页附录' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.prepared.space, '项目 Alpha');
  assert.match(requests[0].messages[0].content[0].text, /已有事项分组/);
  assert.match(requests[0].messages[0].content[0].text, /项目 Alpha/);
});

test('durable memory reaches the assistant input', async () => {
  const requests = [];
  const core = fakeCore();
  core.readMemoryBrief = async () => '用户偏好中文简洁汇报';
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({ action: 'reply', message: '好的' }), requests),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  await assistant.handleMessage({ text: '你好' });
  const prompt = requests[0].messages[0].content[0].text;
  assert.match(prompt, /长期记忆/);
  assert.match(prompt, /用户偏好中文简洁汇报/);
});

test('a dispatch can request independent verification', async () => {
  let captured;
  const core = fakeCore();
  core.state.tasks['T-1'] = { id: 'T-1', title: '写文档', status: 'queued' };
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
  };
  const assistant = new WhaleAssistant({
    ctx: fakeContext(JSON.stringify({
      action: 'dispatch', title: '写文档', brief: '写一份架构文档', acceptance: ['有风险章节'], verify: true,
    })),
    core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '写一份架构文档' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.prepared.verify, true);
});

test('an image the attachments service refuses falls back to a text-only classification', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-assistant-refused-'));
  try {
    const imagePath = path.join(dir, 'shot.png');
    await fs.writeFile(imagePath, Buffer.from('not-a-raster'));
    const requests = [];
    let captured;
    const core = fakeCore();
    core.state.tasks['T-1'] = { id: 'T-1', title: '看图', status: 'queued' };
    core.submit = async (input) => {
      captured = input;
      return { submittedId: 'T-1', tasks: [], feed: [{ at: Date.now() }] };
    };
    const assistant = new WhaleAssistant({
      ctx: fakeContext(
        JSON.stringify({ action: 'dispatch', title: '看图', brief: '按图处理', acceptance: [] }),
        requests,
        { async admitPromptContent() { throw new Error('image bytes are not a supported raster'); } },
      ),
      core, getCatalog: async () => catalog, logger: { warn() {} },
    });
    const result = await assistant.handleMessage({
      text: '看看这张图',
      images: [{ id: 'a.png', path: imagePath, mediaType: 'image/png', name: 'shot.png', bytes: 11 }],
    });
    // The refused image never reaches the model: only the text-only retry does.
    assert.equal(requests.length, 1);
    assert.equal(requests[0].messages[0].content.length, 1);
    assert.equal(result.action, 'dispatch');
    assert.equal(captured.prepared.title, '看图');
    assert.equal(captured.images.length, 1);
    assert.equal(captured.prepared.warning, undefined);
    assert.doesNotMatch(result.message, /not a supported raster/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a failed classification reports an actionable notice without leaking the internal error', async () => {
  let captured;
  const core = fakeCore();
  core.state.tasks['T-2'] = { id: 'T-2', title: '原始需求', status: 'queued' };
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-2', tasks: [], feed: [{ at: Date.now() }] };
  };
  const ctx = {
    get() { return undefined; },
    llm: {
      async *stream() {
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'ECONNRESET upstream', code: 'ECONNRESET' } } };
      },
    },
  };
  const assistant = new WhaleAssistant({
    ctx, core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '原始需求' });
  assert.equal(result.action, 'dispatch');
  assert.match(result.message, /助手分类失败/);
  assert.doesNotMatch(result.message, /ECONNRESET/);
  assert.doesNotMatch(captured.prepared.warning, /ECONNRESET/);
});

test('a transient assistant failure is retried once before falling back', async () => {
  let calls = 0;
  const ctx = {
    get() { return null; },
    llm: {
      async *stream() {
        calls += 1;
        if (calls === 1) {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: 'ECONNRESET', code: 'ECONNRESET' } } };
          return;
        }
        yield { type: 'text-delta', text: JSON.stringify({ action: 'reply', message: '好的' }) };
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    },
  };
  const assistant = new WhaleAssistant({
    ctx, core: fakeCore(), getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '你好' });
  assert.equal(calls, 2);
  assert.equal(result.action, 'reply');
  assert.equal(result.message, '好的');
});

test('a valid JSON answer that hit the token ceiling is still used', async () => {
  const ctx = {
    get() { return null; },
    llm: {
      async *stream() {
        yield { type: 'text-delta', text: JSON.stringify({ action: 'reply', message: '收到' }) };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
      },
    },
  };
  const assistant = new WhaleAssistant({
    ctx, core: fakeCore(), getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '你好' });
  assert.equal(result.action, 'reply');
  assert.equal(result.message, '收到');
});

test('a truncated answer that is not valid JSON still falls back instead of acting on half a decision', async () => {
  let captured;
  const core = fakeCore();
  core.state.tasks['T-2'] = { id: 'T-2', title: '原始需求', status: 'queued' };
  core.submit = async (input) => {
    captured = input;
    return { submittedId: 'T-2', tasks: [], feed: [{ at: Date.now() }] };
  };
  const ctx = {
    get() { return null; },
    llm: {
      async *stream() {
        yield { type: 'text-delta', text: '{"action":"reply","message":"半截' };
        yield { type: 'finish', reason: { kind: 'max-tokens' } };
      },
    },
  };
  const assistant = new WhaleAssistant({
    ctx, core, getCatalog: async () => catalog, logger: { warn() {} },
  });
  const result = await assistant.handleMessage({ text: '原始需求' });
  assert.equal(result.action, 'dispatch');
  assert.equal(captured.text, '原始需求');
  assert.match(captured.prepared.warning, /助手分类失败/);
});
