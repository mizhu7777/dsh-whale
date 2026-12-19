import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { QQRemote } from '../qq.js';

function fakeConnectors(events = {}) {
  const sent = [];
  const media = [];
  class FakeQQBot {
    constructor() { this.handlers = new Map(); }
    on(name, fn) { this.handlers.set(name, fn); }
    async start() { events.started = true; }
    stop() { events.stopped = true; }
    async sendText(target, text) { sent.push({ target, text }); }
    async sendImage(target, source, opts) {
      media.push({ kind: 'image', target, source, opts });
      return { message: { id: 'M-image' } };
    }
    async sendFile(target, source, opts) {
      media.push({ kind: 'file', target, source, opts });
      return { message: { id: 'M-file' } };
    }
  }
  return {
    sent, media,
    connectors: {
      QQBot: FakeQQBot,
      startQrConnect: () => () => {},
      qrcode: { toString: async () => '<svg></svg>' },
    },
  };
}

const quiet = { info() {}, warn() {}, error() {} };

async function makeRemote(t, connectors) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-qq-'));
  t.after(async () => { await new Promise((r) => setTimeout(r, 20)); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  const calls = [];
  const remote = new QQRemote({
    stateDir: dir,
    connectors,
    logger: quiet,
    onMessage: async (msg) => { calls.push(msg); return { reply: 'ok' }; },
  });
  await remote.load();
  return { remote, dir, calls };
}

async function makeCommandRemote(t, connectors, onMessage) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-qq-cmd-'));
  t.after(async () => { await new Promise((r) => setTimeout(r, 20)); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
  const remote = new QQRemote({ stateDir: dir, connectors, logger: quiet, onMessage });
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();
  return { remote, dir };
}

test('a non-owner private message cannot command Whale', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  await remote.startBot();
  await remote.handleInbound({}, { messageId: 'm1', senderId: 'STRANGER', content: '删掉所有文件', replyTarget: { scope: 'c2c', targetId: 'STRANGER' } });
  await remote.handleInbound({}, { messageId: 'm2', senderId: 'OWNER', content: 'hi', kind: 'group', replyTarget: { scope: 'group', targetId: 'G1' } });
  assert.equal(calls.length, 0);
});

test('the bound owner can command Whale from a private chat', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  // startBot() needs credentials, exactly as a real bound instance has them.
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();
  await remote.handleInbound({}, { messageId: 'm3', senderId: 'OWNER', content: '整理周报', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, '整理周报');
  assert.equal(sent.at(-1).text, 'ok');
});

test('the owner receives the dispatch acknowledgement and reply from the assistant result shape', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const { remote } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();
  remote.onMessage = async ({ text }) => (text === '任务'
    ? { action: 'dispatch', message: '已交给 Whale 执行：T-1', taskId: 'T-1' }
    : { action: 'reply', message: '你好，我是 Whale。' });
  await remote.handleInbound({}, { messageId: 'm10', senderId: 'OWNER', content: '任务', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  await remote.handleInbound({}, { messageId: 'm11', senderId: 'OWNER', content: '你好', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  assert.deepEqual(sent.map((item) => item.text), ['已交给 Whale 执行：T-1', '你好，我是 Whale。']);
});

test('a duplicate QQ message is processed once', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  const msg = { messageId: 'same', senderId: 'OWNER', content: '任务', replyTarget: { scope: 'c2c', targetId: 'OWNER' } };
  await remote.handleInbound({}, msg);
  await remote.handleInbound({}, msg);
  assert.equal(calls.length, 1);
});

test('credentials are stored only locally and state never returns the secret', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, dir } = await makeRemote(t, connectors);
  const generation = ++remote.qrGeneration;
  await remote.onCredentials({ appId: 'A1', appSecret: 'SECRET', userOpenid: 'OWNER' }, generation);
  assert.equal(remote.state().phase, 'bound');
  assert.equal(JSON.stringify(remote.state()).includes('SECRET'), false);
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'qq-credentials.json'), 'utf8'));
  assert.equal(saved.appId, 'A1');
  await remote.disconnect();
  await assert.rejects(() => fs.readFile(path.join(dir, 'qq-credentials.json'), 'utf8'), /ENOENT/);
});

test('a credential scoped to a stale QR generation is ignored', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote } = await makeRemote(t, connectors);
  await remote.onCredentials({ appId: 'A2', appSecret: 'S', userOpenid: 'OWNER' }, 999);
  assert.equal(remote.state().phase, 'idle');
  assert.equal(remote.state().appId, null);
});

test('a QR success that finishes after disconnect or a newer QR generation cannot bind the bot', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, dir } = await makeRemote(t, connectors);
  const generation = ++remote.qrGeneration;
  const pending = remote.onCredentials({ appId: 'A1', appSecret: 'SECRET', userOpenid: 'OWNER' }, generation);
  // onCredentials is now awaiting the credential write; supersede its ticket.
  remote.finishQR();
  await pending;
  assert.equal(remote.phase, 'idle');
  assert.equal(remote.appId, null);
  assert.equal(remote.ownerOpenid, null);
  await assert.rejects(() => fs.readFile(path.join(dir, 'qq-credentials.json'), 'utf8'), /ENOENT/);
});

test('a failed SDK load is cleared, then the hoisted fallback loads through a file URL', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whale-qq-fallback-'));
  const previousProfile = process.env.DSH_PROFILE_DIR;
  t.after(async () => {
    if (previousProfile === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = previousProfile;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  // Run a copy without node_modules up its tree so the direct SDK import fails.
  const modDir = path.join(root, 'isolated');
  await fs.mkdir(modDir, { recursive: true });
  await fs.writeFile(path.join(modDir, 'package.json'), JSON.stringify({ type: 'module' }));
  await fs.writeFile(path.join(modDir, 'qq.js'), await fs.readFile(new URL('../qq.js', import.meta.url), 'utf8'));
  const { QQRemote: IsolatedRemote } = await import(pathToFileURL(path.join(modDir, 'qq.js')).href);
  const profile = path.join(root, 'profile');
  await fs.mkdir(profile, { recursive: true });
  await fs.writeFile(path.join(profile, 'package.json'), JSON.stringify({ name: 'fake-profile', private: true }));
  process.env.DSH_PROFILE_DIR = profile;
  const remote = new IsolatedRemote({ stateDir: path.join(root, 'state'), logger: quiet });
  await assert.rejects(() => remote.getConnectors());
  assert.equal(remote.connectors, undefined, 'a rejected loader must not stay cached');

  const writePackage = async (name, body) => {
    const dir = path.join(profile, 'node_modules', name);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', exports: './index.js' }));
    await fs.writeFile(path.join(dir, 'index.js'), body);
  };
  await writePackage('@tencent-connect/qqbot-nodejs', 'export class QQBot { on() {} async start() {} stop() {} async sendText() {} }');
  await writePackage('@tencent-connect/qqbot-connector', 'export function startQrConnect() { return () => {} }');
  await writePackage('qrcode', 'export default { toString: async () => "<svg></svg>" }');
  const loaded = await remote.getConnectors();
  assert.equal(typeof loaded.QQBot, 'function');
  assert.equal(typeof loaded.startQrConnect, 'function');
  assert.equal(typeof loaded.qrcode.toString, 'function');
  await remote.dispose();
});

test('locally generated files go to the bound owner through the Whale bot, images inline', async (t) => {
  const { connectors, media } = fakeConnectors();
  const { remote, dir } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();

  const imagePath = path.join(dir, '截图.png');
  await fs.writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const filePath = path.join(dir, 'report.md');
  await fs.writeFile(filePath, '# report');

  const image = await remote.sendLocalFile(imagePath, '看一下');
  const file = await remote.sendLocalFile(filePath);
  assert.equal(media.length, 2);
  assert.equal(media[0].kind, 'image');
  assert.deepEqual(media[0].target, { scope: 'c2c', targetId: 'OWNER' });
  assert.equal(media[0].opts.content, '看一下');
  assert.equal(media[1].kind, 'file');
  assert.deepEqual(media[1].target, { scope: 'c2c', targetId: 'OWNER' });
  assert.equal(media[1].opts.fileName, 'report.md');
  assert.equal(image.messageId, 'M-image');
  assert.equal(file.messageId, 'M-file');
});

test('an image the owner sends from QQ is downloaded and handed to the assistant', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(png, { status: 200 });
  t.after(() => { globalThis.fetch = originalFetch; });

  await remote.handleInbound({}, {
    messageId: 'm-image', senderId: 'OWNER', content: '', kind: 'c2c',
    replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    attachments: [{ content_type: 'image', url: 'https://example.test/a.png', filename: 'shot.png' }],
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].images.length, 1);
  assert.equal(calls[0].images[0].mediaType, 'image/png');
  assert.equal(calls[0].images[0].name, 'shot.png');
  assert.match(calls[0].images[0].path, /uploads/);
  assert.match(calls[0].text, /没有文字说明/);
  assert.deepEqual(await fs.readFile(calls[0].images[0].path), png);
});

test('QQ /tasks lists items with their working directory', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return [{ id: 'T-3', status: 'done', title: '整理周报', workdir: 'D:\\work\\proj' }];
  });
  await remote.handleInbound({}, { messageId: 'm-tasks', senderId: 'OWNER', content: '/tasks', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  assert.equal(calls[0].action, 'list');
  assert.match(sent.at(-1).text, /T-3 已完成 整理周报/);
  assert.match(sent.at(-1).text, /D:\\work\\proj/);
});

test('QQ /continue merges into the named task without the assistant', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return { message: '已按 /continue 并入 T-3，完成后把结果发你。' };
  });
  await remote.handleInbound({}, { messageId: 'm-cont', senderId: 'OWNER', content: '/continue T-3 再补一个字段', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  assert.equal(calls[0].action, 'continue');
  assert.equal(calls[0].taskId, 'T-3');
  assert.equal(calls[0].text, '再补一个字段');
  assert.match(sent.at(-1).text, /并入 T-3/);

  await remote.handleInbound({}, { messageId: 'm-cont-bad', senderId: 'OWNER', content: '/continue', replyTarget: { scope: 'c2c', targetId: 'OWNER' } });
  assert.equal(calls.length, 1);
  assert.match(sent.at(-1).text, /用法：\/continue T-3/);
});
test('outbound text is flattened from markdown and split without breaking sentences', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const { remote } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();

  await remote.send({ scope: 'c2c', targetId: 'OWNER' },
    '# 标题\n\n**重点** 内容\n\n| 名称 | 值 |\n| --- | --- |\n| a | 1 |');
  assert.equal(sent[0].text.includes('#'), false);
  assert.equal(sent[0].text.includes('**'), false);
  assert.equal(sent[0].text.includes('|'), false);
  assert.match(sent[0].text, /重点 内容/);
  assert.match(sent[0].text, /a · 1/);

  const before = sent.length;
  await remote.send({ scope: 'c2c', targetId: 'OWNER' }, '这是一句完整的测试句。'.repeat(300));
  const parts = sent.slice(before);
  assert.ok(parts.length >= 2, 'long text is split');
  for (const part of parts) assert.ok(part.text.length <= 1500, 'each part stays under the QQ length bound');
});

test('QQ task commands dispatch pause, cancel, retry, and tail actions', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return { message: `ok:${msg.action}` };
  });
  for (const [index, text] of ['/pause', '/resume', '/cancel T-3', '/retry T-3', '/tail T-3'].entries()) {
    await remote.handleInbound({}, {
      messageId: `cmd-${index}`, senderId: 'OWNER', content: text,
      replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    });
  }
  assert.deepEqual(calls.map((item) => item.action), ['pause', 'resume', 'cancel', 'retry', 'tail']);
  assert.equal(calls[2].taskId, 'T-3');
  assert.match(sent.at(-1).text, /ok:tail/);
});

test('QQ routes allow/deny and answer commands to the interaction bridge', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return { message: `ok:${msg.action}` };
  });
  const inputs = ['/allow AB12', '/deny AB12', '/answer AB12 2'];
  for (const [index, text] of inputs.entries()) {
    await remote.handleInbound({}, {
      messageId: `interact-${index}`, senderId: 'OWNER', content: text,
      replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    });
  }
  assert.deepEqual(calls.map((item) => item.action), ['approval', 'approval', 'answer']);
  assert.deepEqual(calls[0], { action: 'approval', id: 'AB12', allow: true });
  assert.deepEqual(calls[1], { action: 'approval', id: 'AB12', allow: false });
  assert.deepEqual(calls[2], { action: 'answer', id: 'AB12', text: '2' });
  assert.match(sent.at(-1).text, /ok:answer/);
});

test('QQ space commands list, create, and update grouped items', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return { message: `ok:${msg.action}` };
  });
  const inputs = ['/spaces', '/space new 项目 Alpha | 季度汇报', '/space goal S-1 | 新目标'];
  for (const [index, text] of inputs.entries()) {
    await remote.handleInbound({}, {
      messageId: `space-${index}`, senderId: 'OWNER', content: text,
      replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    });
  }
  assert.deepEqual(calls.map((item) => item.action), ['spaces', 'space-new', 'space-goal']);
  assert.equal(calls[1].name, '项目 Alpha');
  assert.equal(calls[1].goal, '季度汇报');
  assert.equal(calls[2].spaceId, 'S-1');
  assert.equal(calls[2].text, '新目标');
  assert.match(sent.at(-1).text, /ok:space-goal/);
});

test('QQ memory commands read and append durable memory', async (t) => {
  const { connectors, sent } = fakeConnectors();
  const calls = [];
  const { remote } = await makeCommandRemote(t, connectors, async (msg) => {
    calls.push(msg);
    return { message: `ok:${msg.action}` };
  });
  for (const [index, text] of ['/memory', '/remember 用户喜欢中文简洁汇报'].entries()) {
    await remote.handleInbound({}, {
      messageId: `memory-${index}`, senderId: 'OWNER', content: text,
      replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    });
  }
  assert.deepEqual(calls.map((item) => item.action), ['memory', 'remember']);
  assert.equal(calls[1].text, '用户喜欢中文简洁汇报');
  assert.match(sent.at(-1).text, /ok:remember/);
});
test('a transient image download failure is retried once', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  let attempts = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('network glitch');
    return new Response(png, { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await remote.handleInbound({}, {
    messageId: 'm-retry', senderId: 'OWNER', content: '看图',
    replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    attachments: [{ content_type: 'image', url: 'https://example.test/a.png', filename: 'a.png' }],
  });
  assert.equal(attempts, 2);
  assert.equal(calls[0].images.length, 1);
});

test('QQ file and voice attachments are stored and handed over as paths', async (t) => {
  const { connectors } = fakeConnectors();
  const { remote, calls } = await makeRemote(t, connectors);
  remote.phase = 'bound';
  remote.ownerOpenid = 'OWNER';
  remote.appId = 'A1';
  remote.appSecret = 'S';
  await remote.startBot();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(Buffer.from('hello file'), { status: 200 });
  t.after(() => { globalThis.fetch = originalFetch; });

  await remote.handleInbound({}, {
    messageId: 'm-file', senderId: 'OWNER', content: '',
    replyTarget: { scope: 'c2c', targetId: 'OWNER' },
    attachments: [
      { content_type: 'application/pdf', url: 'https://example.test/a.pdf', filename: 'report.pdf' },
      { content_type: 'voice', url: 'https://example.test/b.silk', filename: 'voice.silk' },
    ],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].files.length, 2);
  assert.equal(calls[0].files[0].kind, 'file');
  assert.equal(calls[0].files[0].name, 'report.pdf');
  assert.match(calls[0].files[0].path, /uploads[\\/]files/);
  assert.equal(calls[0].files[1].kind, 'voice');
  assert.match(calls[0].text, /文件\/语音/);
  assert.deepEqual(await fs.readFile(calls[0].files[0].path), Buffer.from('hello file'));
});
