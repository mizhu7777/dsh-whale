/**
 * QQ remote commander for Whale. A dedicated Whale bot, separate from the
 * normal dsh-qqbot binding. Credentials are local-only and never returned.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const MAX_QQ_IMAGES = 4;
const MAX_QQ_IMAGE_BYTES = 10 * 1024 * 1024;

/** Recognise a raster image by its magic bytes — QQ's declared content type is not trusted. */
function imageKind(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { mediaType: 'image/png', ext: 'png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mediaType: 'image/jpeg', ext: 'jpg' };
  }
  if (buffer.length >= 6) {
    const head = buffer.subarray(0, 6).toString('latin1');
    if (head === 'GIF87a' || head === 'GIF89a') return { mediaType: 'image/gif', ext: 'gif' };
  }
  if (buffer.length >= 12
    && buffer.subarray(0, 4).toString('latin1') === 'RIFF'
    && buffer.subarray(8, 12).toString('latin1') === 'WEBP') {
    return { mediaType: 'image/webp', ext: 'webp' };
  }
  return undefined;
}

/** QQ image attachments carry a signed URL; `//`-prefixed URLs are protocol-relative. */
function isQQImageAttachment(attachment) {
  const type = String(attachment?.content_type ?? '');
  return typeof attachment?.url === 'string' && (type === 'image' || type.startsWith('image/'));
}

function chunks(text, size = 1500) {
  const value = String(text ?? '');
  const out = [];
  for (let i = 0; i < value.length; i += size) out.push(value.slice(i, i + size));
  return out.length ? out : [''];
}

/** Extensions the QQ SDK sends as an inline image instead of a generic file. */
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

export class QQRemote {
  constructor({ stateDir, onMessage, logger = console, connectors, pollMs = 2000 }) {
    this.stateDir = stateDir;
    this.file = path.join(stateDir, 'qq-credentials.json');
    this.onMessage = onMessage;
    this.logger = logger;
    this.pollMs = pollMs;
    this.connectors = connectors;
    this.phase = 'idle';
    this.error = null;
    this.qrSvg = null;
    this.qrUrl = null;
    this.issuedAt = null;
    this.appId = null;
    this.bot = null;
    this.connection = 'idle';
    this.stopQR = null;
    this.qrGeneration = 0;
    this.ownerOpenid = null;
    this.appSecret = null;
    this.disposed = false;
    this.seen = new Set();
    this.sendQueue = Promise.resolve();
    this.connectorsPromise = connectors ? Promise.resolve(connectors) : null;
  }

  async load() {
    await fs.mkdir(this.stateDir, { recursive: true });
    try {
      const saved = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (saved && typeof saved.appId === 'string' && typeof saved.appSecret === 'string' && typeof saved.ownerOpenid === 'string') {
        this.appId = saved.appId; this.appSecret = saved.appSecret; this.ownerOpenid = saved.ownerOpenid;
        this.phase = 'bound';
        await this.startBot();
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger.warn?.('[whale] QQ credentials could not be read:', error?.message ?? error);
    }
    return this;
  }

  async getConnectors() {
    if (!this.connectors) {
      const loading = (async () => {
        const packaged = (specifier) => import(specifier).catch(async () => {
          const profile = process.env.DSH_PROFILE_DIR;
          if (!profile) throw new Error('找不到 DSH_PROFILE_DIR，无法加载 QQ SDK。');
          // pnpm's hoisted dependency lives beside the profile's installed packages.
          const resolved = await import('node:module').then(({ createRequire }) => createRequire(path.join(profile, 'package.json')));
          return import(pathToFileURL(resolved.resolve(specifier)).href);
        });
        const node = await packaged('@tencent-connect/qqbot-nodejs');
        const connector = await packaged('@tencent-connect/qqbot-connector');
        const qrModule = await packaged('qrcode');
        return { QQBot: node.QQBot, startQrConnect: connector.startQrConnect, qrcode: qrModule.default ?? qrModule };
      })();
      this.connectors = loading;
      try {
        await loading;
      } catch (error) {
        // Do not cache a rejected loader: the settings page offers a retry.
        if (this.connectors === loading) this.connectors = undefined;
        throw error;
      }
    }
    return this.connectors;
  }

  state() {
    return {
      phase: this.phase,
      connection: this.connection,
      appId: this.appId,
      bound: this.phase === 'bound',
      ownerLinked: Boolean(this.ownerOpenid),
      qrSvg: this.qrSvg,
      qrUrl: this.qrUrl,
      issuedAt: this.issuedAt,
      error: this.error,
    };
  }

  finishQR() {
    this.qrGeneration += 1;
    try { this.stopQR?.(); } catch {}
    this.stopQR = null;
  }

  async connect() {
    if (this.disposed) throw new Error('Whale 已关闭。');
    if (this.phase === 'bound') return this.state();
    if (this.phase === 'waiting') return this.state();
    if (!this.connectors) {
      this.phase = 'starting';
      try { this.connectorsPromise = this.getConnectors(); await this.connectorsPromise; }
      catch (error) { this.phase = 'error'; this.error = String(error?.message ?? error); throw new Error(`QQ 扫码组件加载失败：${this.error}`); }
    }
    const c = await this.connectors;
    this.finishQR();
    const generation = ++this.qrGeneration;
    this.phase = 'starting';
    this.error = null;
    this.qrSvg = null;
    this.qrUrl = null;
    const finish = (phase, error) => {
      if (generation !== this.qrGeneration || this.disposed) return;
      this.phase = phase;
      this.error = error ?? null;
    };
    try {
      this.stopQR = c.startQrConnect({
        onQrDisplayed: async (url) => {
          if (generation !== this.qrGeneration) return;
          try {
            const svg = await c.qrcode.toString(url, { type: 'svg', margin: 1, width: 220 });
            if (generation !== this.qrGeneration) return;
            this.qrUrl = url; this.qrSvg = svg; this.issuedAt = Date.now(); this.phase = 'waiting';
          } catch (error) { finish('error', `二维码生成失败：${error?.message ?? error}`); }
        },
        onQrExpired: () => {
          if (generation !== this.qrGeneration) return;
          // The official connector refreshes via a later onQrDisplayed.
          this.qrSvg = null; this.qrUrl = null;
          if (this.phase === 'waiting') { this.phase = 'starting'; this.error = '二维码已过期，正在等待新二维码。'; }
        },
        onSuccess: (credentials) => { void this.onCredentials(credentials?.[0], generation); },
        onFailure: (error) => {
          if (generation !== this.qrGeneration) return;
          this.stopQR = null;
          finish('error', `扫码绑定失败：${error?.message ?? error}`);
        },
      }, { displayQrCodeToConsole: false, source: 'dsh-whale', signal: undefined });
    } catch (error) {
      finish('error', `无法启动 QQ 扫码：${error?.message ?? error}`);
      throw new Error(this.error);
    }
    return this.state();
  }

  async refresh() {
    this.finishQR();
    if (this.phase !== 'bound') {
      this.phase = 'idle'; this.error = null; this.qrSvg = null; this.qrUrl = null;
    }
    return this.connect();
  }

  async onCredentials(credential, generation) {
    if (generation !== this.qrGeneration || this.disposed) return;
    if (!credential?.appId || !credential?.appSecret) return;
    if (!credential.userOpenid) {
      this.phase = 'error';
      this.error = '扫码成功但 QQ 未返回绑定人的 OpenID；为安全起见未启用远程控制，请重新扫码。';
      return;
    }
    this.finishQR();
    const ticket = this.qrGeneration;
    try {
      await fs.writeFile(this.file, JSON.stringify({
        appId: credential.appId, appSecret: credential.appSecret, ownerOpenid: credential.userOpenid,
      }), { encoding: 'utf8', mode: 0o600 });
    } catch (error) {
      if (!this.disposed && ticket === this.qrGeneration) {
        this.phase = 'error'; this.error = `无法在本机保存 QQ 凭据：${error?.message ?? error}`;
      }
      return;
    }
    if (this.disposed || ticket !== this.qrGeneration) {
      // Disconnect or a newer QR flow happened while the file was being saved.
      // Never resurrect credentials or start a bot for a superseded generation.
      if (!this.disposed && this.phase !== 'bound') await fs.unlink(this.file).catch(() => {});
      return;
    }
    this.appId = credential.appId; this.appSecret = credential.appSecret; this.ownerOpenid = credential.userOpenid;
    this.phase = 'bound'; this.error = null; this.qrSvg = null; this.qrUrl = null;
    await this.startBot();
  }

  async startBot() {
    if (this.bot || this.disposed || !this.appId || !this.appSecret) return;
    const { appId, appSecret } = this;
    try {
      const c = await this.getConnectors();
      // Credentials may have been cleared or replaced while loading the SDK.
      if (this.disposed || this.appId !== appId || this.appSecret !== appSecret) return;
      const bot = new c.QQBot({ appId, appSecret, transport: 'websocket', logger: this.logger });
      this.bot = bot;
      bot.on('connection', (state) => { this.connection = state; });
      bot.on('message', async (eventCtx, msg) => {
        try { await this.handleInbound(eventCtx, msg); }
        catch (error) { this.logger.warn?.('[whale] QQ inbound failed:', error?.message ?? error); }
      });
      bot.on('error', (error) => { this.error = `QQ 连接错误：${error?.message ?? error}`; });
      bot.on('disconnected', () => { this.connection = 'disconnected'; });
      void bot.start().catch((error) => {
        if (this.bot === bot) { this.connection = 'disconnected'; this.error = `QQ 机器人启动失败：${error?.message ?? error}`; }
      });
    } catch (error) {
      if (this.appId === appId && this.appSecret === appSecret) {
        this.connection = 'disconnected'; this.error = `QQ 机器人无法启动：${error?.message ?? error}`;
      }
    }
  }

  async stopBot() {
    const bot = this.bot; this.bot = null; this.connection = 'idle';
    if (bot) { try { bot.stop(); } catch (error) { this.logger.warn?.('[whale] QQ stop failed:', error?.message ?? error); } }
  }

  async disconnect() {
    this.finishQR();
    await this.stopBot();
    this.appId = null; this.appSecret = null; this.ownerOpenid = null; this.error = null;
    this.phase = 'idle'; this.qrSvg = null; this.qrUrl = null;
    try { await fs.unlink(this.file); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    return this.state();
  }

  async send(target, text) {
    const bot = this.bot;
    if (!bot) throw new Error('QQ 机器人当前未连接');
    let lastError;
    for (const part of chunks(text)) {
      try { await bot.sendText(target, part); }
      catch (error) {
        lastError = error;
        if (target.msgId) {
          // Reply windows expire. The bound owner can still receive proactive messages.
          try { await bot.sendText({ scope: 'c2c', targetId: this.ownerOpenid }, part); lastError = null; }
          catch (pushError) { lastError = pushError; }
        }
        if (lastError) throw lastError;
      }
    }
  }

  async handleInbound(eventCtx, msg) {
    if (!msg || msg.messageId && this.seen.has(msg.messageId)) return;
    if (this.phase !== 'bound') return;
    const scope = msg.replyTarget?.scope ?? (msg.kind === 'group' ? 'group' : 'c2c');
    const sender = msg.senderId ?? msg.author?.id;
    if (scope !== 'c2c' || !sender || sender !== this.ownerOpenid) {
      this.logger.info?.('[whale] ignored QQ message from a non-owner or group');
      return;
    }
    if (msg.messageId) {
      this.seen.add(msg.messageId);
      if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value);
    }
    const text = String(msg.content ?? '').trim();
    const target = msg.replyTarget;
    const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
    const imageAttachments = attachments.filter(isQQImageAttachment).slice(0, MAX_QQ_IMAGES);
    if (!text && imageAttachments.length === 0) {
      if (attachments.length) await this.send(target, 'Whale 目前只接收文字和图片，其他类型的附件没有处理。');
      return;
    }
    let images = [];
    if (imageAttachments.length) {
      images = await this.collectImages(imageAttachments);
      if (!images.length) {
        await this.send(target, '图片没接收到（下载失败、超过 10 MB 或格式不支持），请重发一次。');
        return;
      }
    }
    if (text === '/help' || text === '帮助') {
      await this.send(target, [
        '直接发需求即可交给 Whale 安排任务，例如：「帮我整理本周工作并输出 Markdown 到工作区」。',
        '也可以发截图/图片（可附一句文字），Whale 会一并派发。',
        '/tasks 查看最近事项（编号、状态、目录）',
        '/continue T-3 补充要求 —— 不经过助手，直接把要求并入已有事项并复用原会话',
        '/status 查看未结束事项',
        '/help 查看本说明',
      ].join('\n'));
      return;
    }
    if (text === '/status' || text === '进度') {
      const tasks = (await this.onMessage({ action: 'status' })) ?? [];
      await this.send(target, tasks.length ? tasks.map((t) => `${t.id} ${this.statusLabel(t.status)} ${t.title}`).join('\n') : '当前没有未结束事项。');
      return;
    }
    if (text === '/tasks' || text === '/list' || text === '事项') {
      const tasks = (await this.onMessage({ action: 'list' })) ?? [];
      await this.send(target, tasks.length
        ? tasks.map((t) => `${t.id} ${this.statusLabel(t.status)} ${t.title}${t.workdir ? `\n   ${t.workdir}` : ''}`).join('\n')
        : '当前没有事项。');
      return;
    }
    const direct = /^\/continue\s+(T-\d+)(?:\s+([\s\S]+))?$/i.exec(text);
    if (direct) {
      const taskId = direct[1];
      const followUp = (direct[2] ?? '').trim()
        || (images.length ? '（用户从 QQ 发来图片，没有额外文字说明；请结合图片内容继续处理。）' : '');
      if (!followUp) {
        await this.send(target, '用法：/continue T-3 要补充的要求。用 /tasks 查看事项编号。');
        return;
      }
      try {
        const result = await this.onMessage({ action: 'continue', taskId, text: followUp, images });
        const reply = result?.message ?? result?.reply;
        if (reply) await this.send(target, reply);
      } catch (error) {
        await this.send(target, `未能并入 ${taskId}：${error?.message ?? error}`).catch(() => {});
      }
      return;
    }
    if (/^\/continue\b/i.test(text)) {
      await this.send(target, '用法：/continue T-3 要补充的要求。用 /tasks 查看事项编号。');
      return;
    }
    const prompt = text || '（用户从 QQ 发来图片，没有文字说明。请先看清图片内容，再决定怎么处理。）';
    try {
      const result = await this.onMessage({ action: 'message', text: prompt, msgId: msg.messageId, images });
      // WhaleAssistant returns { action, message, taskId? } for both replies
      // and dispatch acknowledgements; older callers/tests use `reply`.
      const reply = result?.reply ?? result?.message;
      if (reply) await this.send(target, reply);
    } catch (error) {
      await this.send(target, `Whale 没处理成功：${error?.message ?? error}`).catch(() => {});
    }
  }

  /** Download QQ image attachments into <stateDir>/uploads and describe them for the assistant/task. */
  async collectImages(attachments) {
    const images = [];
    for (const attachment of attachments) {
      const url = String(attachment?.url ?? '');
      if (!url) continue;
      try {
        const response = await fetch(url.startsWith('//') ? `https:${url}` : url, {
          signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）`);
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length === 0) throw new Error('图片为空');
        if (buffer.length > MAX_QQ_IMAGE_BYTES) throw new Error('图片超过 10 MB');
        const kind = imageKind(buffer);
        if (!kind) throw new Error('不是可识别的图片格式（只支持 PNG/JPEG/GIF/WebP）');
        const id = `qq-${Date.now()}-${randomBytes(4).toString('hex')}.${kind.ext}`;
        const dir = path.join(this.stateDir, 'uploads');
        await fs.mkdir(dir, { recursive: true });
        const file = path.join(dir, id);
        await fs.writeFile(file, buffer, { mode: 0o600 });
        const declared = typeof attachment.filename === 'string' ? attachment.filename.trim() : '';
        images.push({
          id,
          path: file,
          mediaType: kind.mediaType,
          bytes: buffer.length,
          name: (declared || `QQ图片.${kind.ext}`).slice(0, 80),
        });
      } catch (error) {
        this.logger.warn?.('[whale] QQ image download failed:', error?.message ?? error);
      }
    }
    return images;
  }

  statusLabel(status) {
    return ({ queued: '排队中', starting: '启动中', running: '执行中', awaiting_acceptance: '等待验收', done: '已完成', failed: '失败', cancelled: '已取消' })[status] ?? status;
  }

  async notify(text) {
    if (this.phase !== 'bound' || !this.ownerOpenid) return;
    try { await this.send({ scope: 'c2c', targetId: this.ownerOpenid }, text); }
    catch (error) { this.logger.warn?.('[whale] QQ result notification failed:', error?.message ?? error); }
  }

  /**
   * Send one local file to the bound owner through the Whale bot — the same
   * bot the owner chats with, never the profile-level qqbot connector.
   */
  async sendLocalFile(filePath, caption = '') {
    const bot = this.bot;
    if (!bot) throw new Error('QQ 机器人当前未连接');
    if (this.phase !== 'bound' || !this.ownerOpenid) throw new Error('尚未绑定 Whale 专用 QQ 机器人');
    const info = await fs.stat(filePath);
    if (!info.isFile()) throw new Error('要发送的路径不是普通文件');
    const target = { scope: 'c2c', targetId: this.ownerOpenid };
    const name = path.basename(filePath);
    const source = { localPath: filePath };
    const result = IMAGE_EXTS.has(path.extname(name).toLowerCase())
      ? await bot.sendImage(target, source, { content: caption })
      : await bot.sendFile(target, source, { fileName: name, content: caption });
    return { fileName: name, bytes: info.size, messageId: result?.message?.id ?? null };
  }

  async dispose() {
    this.disposed = true; this.finishQR();
    await this.stopBot();
  }
}
