/**
 * Whale — DSH host half.
 *
 * The host owns the durable queue and uses DSH's own SessionController to
 * create ordinary, visible Agent sessions. No model runtime is reimplemented.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { WhaleCore } from './core.js';
import { WhaleAssistant } from './assistant.js';
import { Advisor } from './advisor.js';
import { QQRemote } from './qq.js';
import {
  DEFAULT_WORKSPACE, normalizeRoute, publicCatalog,
} from './settings.js';

export const name = 'whale';
export const inject = ['sessionController', 'webServer', 'llm', 'tools'];

const API_PREFIX = '/whale/api/';

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_SEND_BYTES = 100 * 1024 * 1024;
const IMAGE_MEDIA = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
};
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|webp|gif)$/i;

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/** Whether `file` resolves inside `root` (both absolute). */
function isInside(file, root) {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function taskPrompt(task, memory = '') {
  if (task.verifierOf) {
    return [
      '你是 Whale 的独立复核会话：只审阅另一个任务交付的结果，不替它继续做工作。',
      '',
      String(task.verifierBrief ?? ''),
      '',
      '复核要求：',
      '- 必须实际读取交付物或运行验证，不能只根据原任务的自述下结论；保留你读到的关键证据。',
      '- 如果不满足要求，指出具体差距；如果交付物缺失、无法读取或无法运行，按未通过处理。',
      '- 只输出复核结论：单独一行 `VERDICT: PASS` 或 `VERDICT: FAIL`，下面用几句话写理由与证据。',
      '- 不要修改交付物，不要创建新任务。',
    ].join('\n');
  }
  return [
    '你在执行 Whale 派发的独立任务。这是属于这个任务自己的 DSH 会话。',
    '',
    '任务目标：',
    task.prompt.trim(),
    '',
    `工作目录：${task.workdir}`,
    task.brief ? `\n执行简报（由 Whale 助手整理）：\n${task.brief}` : '',
    task.space
      ? `\n所属事项：${task.space.name}${task.space.goal ? `（目标：${task.space.goal}）` : ''}\n事项简报（历史结论，供参考，不一定全部仍然有效）：\n${String(task.space.context ?? '').trim() || '（还没有历史记录）'}`
      : '',
    task.acceptance?.length ? `\n完成要点（只供你自查，不要逐条复述到回复里）：\n${task.acceptance.map((item) => `- ${item}`).join('\n')}` : '',
    task.images?.length
      ? `\n用户附带的图片已随本条消息作为图片附件提供，原文件保存在：\n${task.images.map((item) => `- ${item.path}`).join('\n')}`
      : '',
    task.files?.length
      ? `\n用户附带的文件已保存在本机，可直接读取（语音文件需要先转写）：\n${task.files.map((item) => `- ${item.path}（${item.kind === 'voice' ? '语音' : '文件'}，${item.bytes} 字节）`).join('\n')}`
      : '',
    memory ? `\n长期记忆（用户已确认的偏好与结论，优先遵守；与本任务要求冲突时以任务要求为准）：\n${memory}` : '',
    '',
    '执行约定：',
    '- 直接完成目标，不要只给计划。需要工具时使用工具，把工作放在上述工作目录及其允许访问的范围内。',
    '- 遇到权限或审批限制时不要绕过，暂停并说明需要什么；缺少关键信息或无法安全继续时，请停止并清楚报告阻塞点。',
    '- 需要把生成的图片、截图或文件直接发给用户时，调用 whale_send_file（经 Whale 专用 QQ 机器人发送到本人）；不要使用其他 QQ/IM 发送工具。',
    '- 需要参考这个工作目录里以前的 DSH 会话记录（例如用户说“接着之前那个项目”）时，可以用 whale_history（只读：list / search / read）；它只能读当前工作目录的会话。',
    '- 完成后用 2–4 段自然语言直接汇报，像同事口头说明：做了什么、结果如何、文件或改动在哪（有就写完整路径）、有什么需要提醒的。',
    '- 不要写标题层级、不要用表格、不要罗列长清单；只有用户明确要求详细报告、或多步骤交付确实需要清单时才展开。',
    '- 确实需要用户决定、或还有一步可以顺手做时，最后问一句即可（例如“要不要我顺手把它发布成一个网址？”）；没有就不问。',
    '- 只汇报实际做过并核对过的结果；未验证的内容请明确标注。',
  ].join('\n');
}

function followUpPrompt(task, followUp, memory = '') {
  return [
    '这是已有 Whale 任务的后续补充或修改要求；请继续使用当前同一个执行会话和已有上下文，不要把它当成全新任务。',
    '',
    `原任务：${task.title}`,
    `工作目录：${task.workdir}`,
    followUp.brief ? `\nWhale 助手整理的补充要求：\n${followUp.brief}` : '',
    followUp.images?.length ? '\n本次补充附带的图片已随这条消息提供。' : '',
    followUp.files?.length ? `\n本次补充附带的文件：\n${followUp.files.map((item) => `- ${item.path}`).join('\n')}` : '',
    memory ? `\n长期记忆（供参考，与本次要求冲突时以本次要求为准）：\n${memory}` : '',
    '\n本次新增要求：',
    followUp.text.trim(),
    '',
    '如需把文件发给用户，用 whale_send_file（Whale 专用 QQ 机器人）。',
    '请在已有结果的基础上完成本次要求，并用 2–4 段自然语言回复：改了什么、结果如何、文件路径、需要注意什么；不要标题、表格和长清单。',
  ].filter(Boolean).join('\n');
}

function assistantText(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/** A provider rejection that DSH surfaced as ordinary assistant text. */
function providerRejection(event) {
  const message = event.data?.message;
  const response = message?.source?.replayState?.response;
  const responseId = typeof response?.responseId === 'string' ? response.responseId : '';
  const text = assistantText(message);
  if (responseId.startsWith('badreq-')) return text || '模型服务拒绝了本次请求';
  const usage = event.data?.usage;
  if (text && usage && Number(usage.totalTokens) === 0 && /参数有误|请求无效|invalid/i.test(text)) return text;
  return '';
}

export function readOutcome(events) {
  let summary = '';
  let lastEnd;
  let rejection = '';
  const deliverables = [];
  for (const event of events) {
    if (event.type === 'assistant/message') {
      const text = assistantText(event.data?.message);
      if (text) {
        // Only the reply that becomes the reported result decides whether the
        // provider refused: an older refusal in the same session (a previous
        // turn) must not fail a later successful turn.
        summary = text;
        rejection = providerRejection(event);
      }
    } else if (event.type === 'turn/end') {
      lastEnd = event.data?.reason;
    } else if (event.type === 'deliverables/presented') {
      for (const file of event.data?.files ?? []) {
        const filePath = typeof file?.path === 'string' ? file.path.trim() : '';
        if (filePath) deliverables.push({ path: filePath, description: String(file.description ?? '').slice(0, 200) });
      }
    }
  }
  if (lastEnd && lastEnd.kind !== 'completed') {
    if (lastEnd.kind === 'aborted') return { outcome: 'aborted' };
    const error = lastEnd.kind === 'error'
      ? (lastEnd.error?.message || lastEnd.error?.code || '模型请求失败')
      : lastEnd.kind === 'max-tokens'
        ? '执行达到单轮输出上限，未正常收尾。'
        : `执行未正常结束（${lastEnd.kind}）。`;
    return { outcome: 'failed', error };
  }
  // DSH can end a turn "completed" while the provider rejected the request and
  // its error text became the assistant reply; such a run did no work at all.
  if (rejection) {
    return {
      outcome: 'failed',
      error: `模型服务拒绝了本次请求（${rejection}），任务没有真正执行。请检查任务模型是否可用，或稍后重试。`,
    };
  }
  return { outcome: 'completed', summary, ...(deliverables.length ? { deliverables: deliverables.slice(0, 20) } : {}) };
}

function json(res, status, value) {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

async function readJson(req, maxBytes = 128 * 1024) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    const error = new Error('Content-Type must be application/json');
    error.status = 415;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request body is too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}

function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function createDriver(ctx, getMemory = async () => '') {
  const log = (...args) => ctx.logger?.warn?.(...args);

  /** Prompt content for one task or follow-up, including its pasted images. */
  async function promptContent(text, images) {
    const content = [{ type: 'text', text }];
    for (const image of images ?? []) {
      const bytes = await fs.promises.readFile(image.path).catch(() => null);
      if (!bytes || bytes.length > MAX_IMAGE_BYTES) continue;
      content.push({
        type: 'image',
        mediaType: image.mediaType,
        data: bytes.toString('base64'),
        ...(image.name ? { name: image.name } : {}),
      });
    }
    return content;
  }

  /** Deliver one prompt; fall back to a path list when the task model has no image input. */
  async function sendPrompt({ sessionId, text, images }) {
    const content = await promptContent(text, images);
    const prompt = (id) => ctx.sessionController.prompt({
      requestId: `whale-${id}`,
      sessionId,
      mode: 'queue',
      content,
    }, new AbortController().signal);
    try {
      await prompt(randomUUID());
      return;
    } catch (error) {
      // Only the "model has no image input" rejection justifies a text retry;
      // other failures must not risk a second prompt.
      if (content.length === 1 || !/image/i.test(String(error?.message ?? error))) throw error;
      log(`[whale] image prompt rejected for ${sessionId}: ${error?.message ?? error}`);
    }
    const paths = (images ?? []).map((image) => `- ${image.path}`).join('\n');
    await ctx.sessionController.prompt({
      requestId: `whale-${randomUUID()}`,
      sessionId,
      mode: 'queue',
      content: [{
        type: 'text',
        text: `${text}\n\n注：执行模型不接受图片输入，附带的图片未随消息送达；原文件保存在：\n${paths}`,
      }],
    }, new AbortController().signal);
  }

  async function ensureWorkspace(cwd) {
    const registry = ctx.get('workspaceRegistry');
    if (!registry) return undefined;
    let workspace = registry.list().find((item) => samePath(item.path, cwd));
    if (workspace) return workspace;
    try {
      workspace = await registry.create(cwd, 'Whale');
      return workspace;
    } catch (error) {
      const existing = registry.list().find((item) => samePath(item.path, cwd));
      if (existing) return existing;
      log(`[whale] could not register workspace for ${cwd}: ${error?.message ?? error}`);
      return undefined;
    }
  }

  return {
    async run(task, hooks) {
      await fs.promises.mkdir(task.workdir, { recursive: true });
      const workspace = await ensureWorkspace(task.workdir);
      const created = workspace
        ? await ctx.sessionController.create({ workspaceId: workspace.id })
        : await ctx.sessionController.create({ cwd: task.workdir });
      const sessionId = created.sessionId;
      await hooks.onSession(sessionId);
      const found = await ctx.sessionController.resolveAgent(sessionId);
      if ('error' in found) throw new Error(found.error.message || '无法解析刚创建的执行会话');
      const agent = found.agent;
      if (task.model?.provider && task.model?.model) {
        // Session-scoped only: sessionController.selectModel would also save
        // this as the user's global default model.
        agent.model.select({
          provider: task.model.provider,
          model: task.model.model,
          ...(task.model.reasoningEffort ? { reasoningEffort: task.model.reasoningEffort } : {}),
        });
      }

      if (hooks.isCancelled()) {
        try { ctx.sessionController.cancel({ sessionId }); } catch {}
        await agent.whenIdle();
        return { outcome: 'aborted' };
      }

      try {
        await ctx.sessionController.rename({ sessionId, title: `Whale · ${task.title}` });
      } catch (error) {
        log(`[whale] could not title session ${sessionId}: ${error?.message ?? error}`);
      }

      if (hooks.isCancelled()) {
        try { ctx.sessionController.cancel({ sessionId }); } catch {}
        await agent.whenIdle();
        return { outcome: 'aborted' };
      }
      await sendPrompt({ sessionId, text: taskPrompt(task, await getMemory()), images: task.images });

      // Cancellation can land between session creation and prompt admission.
      // `cancel` on an idle Agent is a no-op, so inspect the flag again now
      // that the turn has been admitted.
      if (hooks.isCancelled()) {
        try { ctx.sessionController.cancel({ sessionId }); } catch {}
        await agent.whenIdle();
        return { outcome: 'aborted' };
      }

      await agent.whenIdle();
      const events = agent.session?.snapshotEvents() ?? ctx.sessions?.get(sessionId)?.snapshotEvents() ?? [];
      return readOutcome(events);
    },
    async continue(task, followUp, hooks) {
      const sessionId = task.sessionId;
      if (!sessionId) throw new Error('任务缺少可继续的执行会话。');
      const found = await ctx.sessionController.resolveAgent(sessionId);
      if ('error' in found) throw new Error(found.error.message || '无法继续该执行会话');
      const agent = found.agent;
      await hooks.onSession(sessionId);
      if (task.model?.provider && task.model?.model) {
        agent.model.select({
          provider: task.model.provider,
          model: task.model.model,
          ...(task.model.reasoningEffort ? { reasoningEffort: task.model.reasoningEffort } : {}),
        });
      }
      if (hooks.isCancelled()) {
        try { ctx.sessionController.cancel({ sessionId }); } catch {}
        await agent.whenIdle();
        return { outcome: 'aborted' };
      }
      await sendPrompt({ sessionId, text: followUpPrompt(task, followUp, await getMemory()), images: followUp.images });
      if (hooks.isCancelled()) {
        try { ctx.sessionController.cancel({ sessionId }); } catch {}
        await agent.whenIdle();
        return { outcome: 'aborted' };
      }
      await agent.whenIdle();
      const events = agent.session?.snapshotEvents() ?? ctx.sessions?.get(sessionId)?.snapshotEvents() ?? [];
      return readOutcome(events);
    },
    async cancel(sessionId) {
      // The task may still be between `starting` and prompt admission.
      // The driver checks its isCancelled flag again after admission.
      if (!sessionId) return;
      ctx.sessionController.cancel({ sessionId });
    },
  };
}

function createApiHandler(ctx, core, runtime) {
  return async function handle(req, res, peer) {
    // The route is registered with the Host's default required admission.
    // WebServer authenticates before calling us and passes the admitted peer.
    // Requiring an owner peer as well keeps the action surface fenced even if
    // a composing layer ever changes that default.
    if (peer?.principal?.kind !== 'owner') {
      json(res, 403, { error: '只有已认证的本机所有者可以使用 Whale。' });
      return;
    }
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const action = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : '';
      if (action === 'state' && req.method === 'GET') return json(res, 200, core.snapshot());
      if (action === 'qq-state' && req.method === 'GET') return json(res, 200, runtime.qq.state());
      if (action === 'settings' && req.method === 'GET') {
        const catalog = await readCatalog(ctx);
        const settings = core.snapshot().settings;
        return json(res, 200, {
          ...settings,
          catalog: publicCatalog(catalog),
          ...runtime.settingsPayload(settings, catalog),
        });
      }
      if (req.method !== 'POST') return json(res, 405, { error: '请求方法不受支持。' });
      if (action === 'upload-image') {
        // Pasted screenshots travel as base64 so the panel keeps a single JSON
        // transport; the Host stores the bytes and later hands them to tasks.
        const body = await readJson(req, 16 * 1024 * 1024);
        const mediaType = String(body.mediaType ?? '');
        if (!Object.values(IMAGE_MEDIA).includes(mediaType)) return json(res, 400, { error: '只支持 PNG、JPEG、WebP、GIF 图片。' });
        const data = typeof body.data === 'string' ? body.data : '';
        if (!data) return json(res, 400, { error: '图片数据为空。' });
        const bytes = Buffer.from(data, 'base64');
        if (!bytes.length) return json(res, 400, { error: '图片数据无效。' });
        if (bytes.length > MAX_IMAGE_BYTES) return json(res, 400, { error: '单张图片不能超过 10 MB。' });
        const ext = mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice('image/'.length);
        const id = `${randomUUID()}.${ext}`;
        const dir = path.join(runtime.stateDir, 'uploads');
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(path.join(dir, id), bytes, { mode: 0o600 });
        return json(res, 200, {
          id, mediaType, bytes: bytes.length,
          name: String(body.name ?? '').trim().slice(0, 80) || `截图.${ext}`,
        });
      }
      const input = await readJson(req);
      let result;
      switch (action) {
        case 'submit': {
          const images = await resolveUploadedImages(runtime.stateDir, input.images);
          result = await runtime.assistant.handleMessage({
            text: typeof input.text === 'string' ? input.text : '',
            workdir: typeof input.workdir === 'string' ? input.workdir : '',
            source: 'web',
            images,
          });
          break;
        }
        case 'save-settings': {
          const catalog = await readCatalog(ctx);
          const patch = {};
          for (const field of ['assistantModel', 'taskModel']) {
            if (!(field in input)) continue;
            if (input[field] === null) patch[field] = null;
            else {
              const valid = normalizeRoute(input[field], catalog);
              if (!valid) return json(res, 400, { error: `所选 ${field === 'assistantModel' ? '助手模型' : '任务模型'} 当前不可用，请刷新模型列表后重试。` });
              patch[field] = valid;
            }
          }
          result = await core.saveSettings(patch);
          break;
        }
        case 'advisor-get': {
          const sessionId = String(input.sessionId ?? '').trim();
          if (!sessionId) return json(res, 400, { error: '缺少对话 ID。' });
          const cfg = runtime.advisor.get(sessionId);
          const catalog = await readCatalog(ctx);
          cfg.model = normalizeRoute(cfg.model, catalog);
          return json(res, 200, {
            sessionId, ...cfg, defaults: runtime.advisor.getDefaults(), catalog: publicCatalog(catalog),
          });
        }
        case 'advisor-defaults-set': return json(res, 200, await runtime.advisor.setDefaults(input));
        case 'advisor-set': {
          const sessionId = String(input.sessionId ?? '').trim();
          if (!sessionId) return json(res, 400, { error: '缺少对话 ID。' });
          if (input.mode !== undefined && !['off', 'on-demand', 'periodic'].includes(input.mode)) return json(res, 400, { error: '无效的顾问模式。' });
          if (input.everySteps !== undefined && (!Number.isInteger(input.everySteps) || input.everySteps < 1 || input.everySteps > 1000)) {
            return json(res, 400, { error: '定期审阅间隔需为 1–1000 的整数步。' });
          }
          const catalog = await readCatalog(ctx);
          const previous = runtime.advisor.get(sessionId);
          const proposed = { ...previous, ...input };
          if (input.model !== undefined && input.model !== null) {
            if (!normalizeRoute(input.model, catalog)) return json(res, 400, { error: '所选的顾问模型当前不可用，请刷新后重试。' });
          }
          const chosenModel = input.model === undefined ? normalizeRoute(previous.model, catalog) : input.model;
          if (proposed.mode !== 'off' && !chosenModel) return json(res, 400, { error: '请先为顾问选择一个可用的模型。' });
          const next = await runtime.advisor.set(sessionId, input);
          return json(res, 200, { sessionId, ...next });
        }
        case 'qq-connect': return json(res, 200, await runtime.qq.connect());
        case 'qq-refresh': return json(res, 200, await runtime.qq.refresh());
        case 'qq-disconnect': return json(res, 200, await runtime.qq.disconnect());
        case 'pause': result = await core.pause(); break;
        case 'resume': result = await core.resume(); break;
        case 'cancel': result = await core.cancelTask(String(input.id ?? '')); break;
        case 'retry': result = await core.retryTask(String(input.id ?? '')); break;
        case 'accept': result = await core.acceptTask(String(input.id ?? '')); break;
        default: return json(res, 404, { error: '未知的 Whale 操作。' });
      }
      return json(res, 200, result);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      if (status >= 500) ctx.logger?.error?.('[whale] API error:', error);
      return json(res, status, { error: error?.message ? String(error.message) : String(error) });
    }
  };
}

async function readCatalog(ctx) {
  const controller = ctx.get('modelController');
  if (typeof controller?.catalog === 'function') return controller.catalog();
  const groups = [];
  for (const provider of ctx.llm.listProviders()) {
    try {
      groups.push({ id: provider.id, name: provider.name, models: await ctx.llm.listModels(provider.id) });
    } catch {}
  }
  const fallback = ctx.get('agentDefaultModel')?.currentSelection() ?? { provider: '', model: '' };
  return { default: fallback, routableProviders: groups.map((group) => group.id), groups, failures: [] };
}

/** DSH workspaces the user registered, used by the assistant to recognise project names. */
function listWorkspaces(ctx) {
  const registry = ctx.get('workspaceRegistry');
  if (typeof registry?.list !== 'function') return [];
  try {
    return registry.list().slice(0, 40).map((item) => ({
      title: String(item?.title ?? '').trim().slice(0, 80),
      path: String(item?.path ?? '').trim(),
    })).filter((item) => item.path);
  } catch (error) {
    ctx.logger?.warn?.('[whale] could not list workspaces:', error?.message ?? error);
    return [];
  }
}

/** Resolve submitted image ids to stored uploads; the client only ever names its own uploads. */
async function resolveUploadedImages(stateDir, list) {
  const wanted = Array.isArray(list) ? list : [];
  if (wanted.length > MAX_IMAGES) throw badRequest(`一次最多附带 ${MAX_IMAGES} 张图片。`);
  const images = [];
  for (const item of wanted) {
    const id = String(item?.id ?? item ?? '').trim();
    if (!UPLOAD_ID.test(id)) throw badRequest('图片引用无效，请重新粘贴图片。');
    const file = path.join(stateDir, 'uploads', id);
    const info = await fs.promises.stat(file).catch(() => null);
    if (!info?.isFile()) throw badRequest('图片已失效，请重新粘贴。');
    images.push({
      id,
      path: file,
      mediaType: IMAGE_MEDIA[path.extname(id).slice(1).toLowerCase()],
      name: String(item?.name ?? '').trim().slice(0, 80) || id,
      bytes: info.size,
    });
  }
  return images;
}

/** Whether two directory strings name the same folder (empty/missing never matches). */
function sameFolder(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.trim() || !b.trim()) return false;
  return samePath(a, b);
}

/** Visible text of one DSH message content array. */
function messageText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

/** UTC minute label used by the history tool output. */
function isoMinute(ms) {
  const time = new Date(ms);
  return Number.isFinite(time.getTime()) ? `${time.toISOString().slice(0, 16).replace('T', ' ')}Z` : '';
}

/** User and assistant text from a raw DSH event list, in order. */
function historyMessages(events) {
  const out = [];
  for (const event of events ?? []) {
    if (event?.type === 'user/message') {
      const text = messageText(event.data?.content);
      if (text) out.push({ who: '用户', text, time: event.time });
    } else if (event?.type === 'assistant/message') {
      const text = messageText(event.data?.message?.content);
      if (text) out.push({ who: '助手', text, time: event.time });
    }
  }
  return out;
}

/** Batch title lookup; titles are optional decoration, never a reason to fail a read. */
async function readSessionTitles(sessionQuery, ids, signal) {
  const titles = new Map();
  if (!ids.length || typeof sessionQuery?.readTitleSnapshots !== 'function') return titles;
  try {
    const observed = await sessionQuery.readTitleSnapshots(ids, signal);
    for (const item of observed ?? []) {
      if (item?.status === 'fulfilled') titles.set(item.sessionId, item.value?.title?.title ?? '');
    }
  } catch {}
  return titles;
}

const HISTORY_TEXT_LIMIT = 800;

/**
 * Read-only access to DSH session history of the caller's own working
 * directory. Cross-workspace reads are refused on purpose: a task dispatched
 * into a project can look up what was done in that project before, but cannot
 * read another project's chats.
 */
function registerHistoryTool(ctx) {
  const tools = ctx.get('tools');
  if (typeof tools?.register !== 'function') return;
  ctx.effect(() => tools.register({
    name: 'whale_history',
    description: '只读查看当前工作目录里以前的 DSH 会话记录：list 列出最近会话，search 按关键词搜索，read 读取某个会话最近的消息。用户说“接着之前那个项目/上次聊的”或你需要前一次会话的上下文时使用；不会修改任何会话。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'search', 'read'], description: 'list 查看最近会话；search 按关键词检索；read 读取某个会话的最近消息。' },
        query: { type: 'string', description: 'search 必填：要搜索的关键词（文件名、报错、项目名等）。' },
        session_id: { type: 'string', description: 'read 必填：会话 ID（从 list 或 search 结果里取）。' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数上限：list/search 为会话数，read 为消息数。默认 list/search 8，read 10。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args, exec) {
      const sessionQuery = ctx.get('sessionQuery');
      if (typeof sessionQuery?.listSessions !== 'function') throw new Error('当前 DSH 没有可用的 sessionQuery 服务，无法读取历史会话。');
      const cwd = exec?.agent?.session?.header?.cwd;
      if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('当前会话没有工作目录，无法读取历史会话。');
      const callerId = exec?.agent?.session?.header?.id ?? exec?.agent?.session?.id;
      const action = String(args.action ?? '');
      const requested = Number.isInteger(args.limit) ? args.limit : undefined;
      const limit = Math.min(20, Math.max(1, requested ?? (action === 'read' ? 10 : 8)));

      if (action === 'list') {
        const records = await sessionQuery.listSessions(exec.signal);
        const own = (records ?? [])
          .filter((record) => sameFolder(record.header?.cwd, cwd) && record.header?.id !== callerId)
          .sort((left, right) => (right.header.createdAt ?? 0) - (left.header.createdAt ?? 0));
        const picked = own.slice(0, limit);
        if (!picked.length) return { text: `目录 ${cwd} 下没有其它 DSH 会话记录。` };
        const titles = await readSessionTitles(sessionQuery, picked.map((record) => record.header.id), exec.signal);
        const lines = picked.map((record) => `${record.header.id} | 创建 ${isoMinute(record.header.createdAt)} | ${titles.get(record.header.id) || '（无标题）'}`);
        return { text: `目录 ${cwd} 中的 DSH 会话（最近 ${picked.length} 个，共 ${own.length} 个）：\n${lines.join('\n')}\n\n用 action=read 和 session_id 读取某个会话的最近消息。` };
      }

      if (action === 'search') {
        const query = String(args.query ?? '').trim();
        if (!query) throw new Error('search 需要 query（关键词）。');
        const page = await sessionQuery.searchSessions({
          query,
          sessionFilters: [{ kind: 'cwd', values: [cwd] }],
          limit,
        }, { signal: exec.signal });
        const hits = (page?.items ?? []).filter((hit) => hit.header?.id !== callerId).slice(0, limit);
        if (!hits.length) return { text: `目录 ${cwd} 的会话里没有找到包含「${query}」的记录。` };
        const titles = await readSessionTitles(sessionQuery, hits.map((hit) => hit.header.id), exec.signal);
        const lines = hits.map((hit) => {
          const snippet = String(hit.bestMatch?.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
          return `${hit.header.id} | 创建 ${isoMinute(hit.header.createdAt)} | ${titles.get(hit.header.id) || '（无标题）'}\n   ${snippet}`;
        });
        return { text: `在目录 ${cwd} 中搜索「${query}」命中 ${hits.length} 个会话：\n${lines.join('\n')}\n\n用 action=read 和 session_id 读取某个会话的最近消息。` };
      }

      if (action === 'read') {
        const sessionId = String(args.session_id ?? '').trim();
        if (!sessionId) throw new Error('read 需要 session_id。');
        const snapshot = await sessionQuery.readSession(sessionId);
        if (!sameFolder(snapshot?.session?.cwd, cwd)) throw new Error('只能读取当前工作目录（cwd 相同）的历史会话。');
        const messages = historyMessages(snapshot.events);
        if (!messages.length) return { text: `会话 ${sessionId} 没有可见的文字消息。` };
        const shown = messages.slice(-limit).map((item) => {
          const body = item.text.length > HISTORY_TEXT_LIMIT ? `${item.text.slice(0, HISTORY_TEXT_LIMIT)}…（已截断）` : item.text;
          return `[${isoMinute(item.time)}] ${item.who}：${body}`;
        });
        const title = (await readSessionTitles(sessionQuery, [sessionId], exec.signal)).get(sessionId);
        return { text: `会话 ${sessionId}${title ? `「${title}」` : ''}\n目录：${cwd}\n最近 ${shown.length} 条可见消息（共 ${messages.length} 条；只含文字，不含工具细节）：\n${shown.join('\n')}` };
      }

      throw new Error('action 只能是 list、search 或 read。');
    },
  }), 'whale: history tool');
}

/** Read or append Whale's durable memory from a task session. */
function registerMemoryTool(ctx, core) {
  const tools = ctx.get('tools');
  if (typeof tools?.register !== 'function') return;
  ctx.effect(() => tools.register({
    name: 'whale_memory',
    description: '读取或追加 Whale 的长期记忆（用户已确认的偏好、约定与结论）。只在用户明确要求“记住”或需要核对既有约定时使用；不要自动记录临时进度或猜测。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'append'], description: 'read 读取记忆；append 追加一条。' },
        text: { type: 'string', description: 'append 必填：要记住的一条内容（≤500 字）。' },
        durable: { type: 'boolean', description: 'append 时是否同时写入长期 MEMORY.md（默认只写今日记录）。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args) {
      if (args.action === 'read') {
        const brief = await core.readMemoryBrief(4000);
        return { text: brief || '（还没有长期记忆）' };
      }
      if (args.action === 'append') {
        const text = String(args.text ?? '').trim();
        if (!text) throw new Error('append 需要 text。');
        await core.appendMemory(text, { durable: args.durable === true });
        return { text: `已记录：${text.slice(0, 200)}` };
      }
      throw new Error('action 只能是 read 或 append。');
    },
  }), 'whale: memory tool');
}

/** Read the last visible messages of one Whale task session (host-privileged, task-owned only). */
async function readTaskTail(ctx, task, limit = 5) {
  const sessionQuery = ctx.get('sessionQuery');
  if (typeof sessionQuery?.readSession !== 'function') throw new Error('当前 DSH 没有可用的 sessionQuery 服务。');
  if (!task.sessionId) throw new Error('这个任务还没有执行会话。');
  const snapshot = await sessionQuery.readSession(task.sessionId);
  const messages = historyMessages(snapshot.events);
  if (!messages.length) return '（任务会话里还没有可读的文字记录）';
  return messages.slice(-limit).map((item) => {
    const body = item.text.length > 300 ? `${item.text.slice(0, 300)}…` : item.text;
    return `[${isoMinute(item.time)}] ${item.who}：${body}`;
  }).join('\n');
}

/** QQ actions: status/list/continue/pause/resume/cancel/retry/tail are deterministic. */
export function createQQMessageHandler(core, assistant, options = {}) {
  const readTail = options.readTail ?? (async () => { throw new Error('历史会话读取不可用。'); });
  const respondApproval = options.respondApproval;
  const respondAnswer = options.respondAnswer;
  const taskOf = (id) => core.state.tasks[String(id ?? '').trim()];
  return async (message) => {
    if (message.action === 'status') {
      return core.snapshot().tasks.filter((task) => ['queued', 'starting', 'running', 'reviewing', 'awaiting_acceptance'].includes(task.status));
    }
    if (message.action === 'list') {
      return core.snapshot().tasks.slice(0, 20).map((task) => ({
        id: task.id, status: task.status, title: task.title, workdir: task.workdir,
      }));
    }
    if (message.action === 'spaces') {
      return core.snapshot().spaces.slice(0, 20).map((space) => ({
        id: space.id, name: space.name, goal: space.goal, openTaskCount: space.openTaskCount,
      }));
    }
    if (message.action === 'space-new') {
      const name = String(message.name ?? '').trim();
      if (!name) return { message: '事项名称不能为空。' };
      await core.createSpace(name, String(message.goal ?? '').trim());
      const space = core.snapshot().spaces.find((item) => item.name === name);
      return { message: space ? `已创建事项 ${space.id}「${space.name}」。` : '已创建事项。' };
    }
    if (message.action === 'space-goal') {
      const spaceId = String(message.spaceId ?? '').trim();
      try {
        await core.setSpaceGoal(spaceId, String(message.text ?? '').trim());
        return { message: `已更新 ${spaceId} 的目标。` };
      } catch (error) {
        return { message: `${spaceId} 更新失败：${error?.message ?? error}` };
      }
    }
    if (message.action === 'memory') {
      const brief = await core.readMemoryBrief(2000).catch(() => '');
      return { message: brief || '还没有记录。用 /remember 内容 记住一条偏好或结论。' };
    }
    if (message.action === 'remember') {
      const text = String(message.text ?? '').trim();
      if (!text) return { message: '要记住的内容不能为空。' };
      try {
        await core.appendMemory(text, { durable: true });
        return { message: `已记住（长期）：${text.slice(0, 200)}` };
      } catch (error) {
        return { message: `记住失败：${error?.message ?? error}` };
      }
    }
    if (message.action === 'continue') {
      const taskId = String(message.taskId ?? '').trim();
      const text = String(message.text ?? '').trim();
      try {
        await core.continueTask(taskId, {
          text,
          ...(message.images?.length ? { images: message.images } : {}),
          ...(message.files?.length ? { files: message.files } : {}),
        });
        const task = core.state.tasks[taskId];
        const notice = `已按 /continue 并入 ${taskId}「${task?.title ?? ''}」，会在原执行会话里继续处理，完成后把结果发你。`;
        core.appendFeed('whale', notice, taskId, 'accepted');
        await core.save();
        return { message: notice };
      } catch (error) {
        return { message: `未能并入 ${taskId}：${error?.message ?? error}` };
      }
    }
    if (message.action === 'pause') {
      await core.pause();
      return { message: '队列已暂停；正在跑的任务会跑完，新任务先排队。用 /resume 继续。' };
    }
    if (message.action === 'resume') {
      await core.resume();
      return { message: '队列已继续。' };
    }
    if (message.action === 'cancel' || message.action === 'retry' || message.action === 'tail') {
      const task = taskOf(message.taskId);
      if (!task) return { message: `没有找到事项 ${message.taskId}。用 /tasks 查看编号。` };
      try {
        if (message.action === 'cancel') {
          await core.cancelTask(task.id);
          return { message: `已取消 ${task.id}「${task.title}」。` };
        }
        if (message.action === 'retry') {
          await core.retryTask(task.id);
          return { message: `已重新排队 ${task.id}「${task.title}」。` };
        }
        const tail = await readTail(task);
        return { message: `${task.id}「${task.title}」最近进展：\n${tail}` };
      } catch (error) {
        return { message: `${task.id} 操作失败：${error?.message ?? error}` };
      }
    }
    if (message.action === 'approval') {
      if (typeof respondApproval !== 'function') return { message: '当前没有待处理的权限请求。' };
      const handled = respondApproval(String(message.id ?? ''), Boolean(message.allow));
      return { message: handled ? (message.allow ? '已允许该操作。' : '已拒绝该操作。') : '这个权限请求已失效或不存在。' };
    }
    if (message.action === 'answer') {
      if (typeof respondAnswer !== 'function') return { message: '当前没有待回答的问题。' };
      const handled = respondAnswer(String(message.id ?? ''), String(message.text ?? '').trim());
      return { message: handled ? '已提交回答。' : '这个问题已失效或不存在。' };
    }
    return assistant.handleMessage({
      text: message.text, source: 'qq', images: message.images ?? [], files: message.files ?? [],
    });
  };
}

/** Pending QQ approvals/questions that a task is waiting on. */
function createQQInteractionBridge() {
  const pending = new Map();
  const waitFor = (id, timeoutMs) => new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(undefined);
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); pending.delete(id); resolve(value); },
    });
  });
  const respond = (id, value) => {
    const entry = pending.get(id);
    if (!entry) return false;
    entry.resolve(value);
    return true;
  };
  return { waitFor, respond, size: () => pending.size };
}

/**
 * Route Whale-task permission asks and single-choice questions to the bound
 * QQ owner. A timeout, a complex question, or a non-Whale session falls back to
 * the native DSH answerer, so nothing is silently denied.
 */
export function registerQQInteractionBridge(ctx, core, qq) {
  const bridge = createQQInteractionBridge();
  const taskFor = (agentId) => Object.values(core.state.tasks)
    .find((task) => task.sessionId === agentId && (task.status === 'running' || task.status === 'starting'));
  const bound = () => qq?.phase === 'bound';

  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (decision?.kind !== 'ask' || !bound()) return decision;
    const task = taskFor(exec?.agent?.id);
    if (!task) return decision;
    const id = randomBytes(3).toString('hex').toUpperCase();
    const reason = decision.reason ? `（${String(decision.reason).slice(0, 200)}）` : '';
    await qq.notify(`任务 ${task.id}「${task.title}」请求权限：${exec.name || '工具'}${reason}。回复 /allow ${id} 或 /deny ${id}；3 分钟未回复交给 DSH 原生审批。`).catch(() => {});
    const answer = await bridge.waitFor(id, 3 * 60_000);
    if (answer === 'allow') return { kind: 'allow' };
    if (answer === 'deny') return { kind: 'deny', reason: '用户在 QQ 上拒绝' };
    return decision;
  }, { global: true });

  ctx.on('user-questions/request', async (request, next) => {
    const questions = Array.isArray(request?.questions) ? request.questions : [];
    const question = questions.length === 1 ? questions[0] : undefined;
    if (!question || !bound()) return next();
    const task = taskFor(request?.agent?.id);
    if (!task) return next();
    const options = Array.isArray(question.options) ? question.options : [];
    if (question.multiSelect === true || options.length === 0) {
      await qq.notify(`任务 ${task.id}「${task.title}」需要你回答一个问题，请在 DSH 的原生会话里处理。`).catch(() => {});
      return next();
    }
    const id = randomBytes(3).toString('hex').toUpperCase();
    const lines = options.map((option, index) => `${index + 1}. ${option.label}`).join('\n');
    await qq.notify(`任务 ${task.id}「${task.title}」在等你回答：\n${String(question.question).slice(0, 500)}\n${lines}\n回复 /answer ${id} 1-${options.length} 选择；3 分钟未回复交给 DSH。`).catch(() => {});
    const reply = await bridge.waitFor(id, 3 * 60_000);
    if (reply === undefined) return next();
    const picked = Number.parseInt(reply, 10);
    const label = Number.isInteger(picked) && picked >= 1 && picked <= options.length ? options[picked - 1].label : reply;
    return { answers: [{ id: question.id, selected: [label] }] };
  }, { global: true });

  return {
    respondApproval: (id, allow) => bridge.respond(id, allow ? 'allow' : 'deny'),
    respondAnswer: (id, text) => bridge.respond(id, text),
    pendingCount: () => bridge.size(),
  };
}

/**
 * Host tool for delivering files through Whale's own bot. The profile-level
 * qqbot connector is a different bot; tasks must not borrow it.
 */
function registerQQFileTool(ctx, qq, core, stateDir, defaultWorkspace) {
  const tools = ctx.get('tools');
  if (typeof tools?.register !== 'function') return;
  ctx.effect(() => tools.register({
    name: 'whale_send_file',
    description: '把本机文件（图片、截图、文档等）通过 Whale 专用 QQ 机器人发送给已绑定的本人。需要把交付物直接发到用户 QQ 时使用，不需要用户提供 openid。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '要发送的文件的绝对路径。' },
        caption: { type: 'string', description: '可选：随文件附带的简短说明。' },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fileName: { type: 'string' },
          bytes: { type: 'integer' },
          messageId: { type: 'string' },
        },
        required: ['fileName', 'bytes'],
      },
      render: (_args, value) => [{ type: 'text', text: `已通过 Whale QQ 机器人发送 ${value.fileName}（${value.bytes} 字节）` }],
    },
    async execute(args) {
      const raw = typeof args.file_path === 'string' ? args.file_path.trim() : '';
      if (!raw) throw new Error('缺少 file_path。');
      const abs = path.resolve(raw);
      const info = await fs.promises.stat(abs).catch(() => null);
      if (!info?.isFile()) throw new Error(`文件不存在或不是普通文件：${abs}`);
      if (info.size > MAX_SEND_BYTES) throw new Error('文件超过 100 MB，未发送。');
      const roots = [
        defaultWorkspace, stateDir,
        ...Object.values(core.state.tasks).map((task) => task.workdir).filter(Boolean),
      ];
      if (!roots.some((root) => isInside(abs, root))) {
        throw new Error(`只允许发送 Whale 默认工作区、任务工作目录或状态目录内的文件：${abs}`);
      }
      const caption = typeof args.caption === 'string' ? args.caption.trim().slice(0, 200) : '';
      const sent = await qq.sendLocalFile(abs, caption);
      return { ...sent, ...(sent.messageId ? { messageId: sent.messageId } : {}) };
    },
  }), 'whale: QQ file tool');
}

export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const stateDir = config.stateDir ? path.resolve(config.stateDir) : path.join(dshHome, 'whale');
  const defaultWorkspace = config.defaultWorkspace
    ? path.resolve(config.defaultWorkspace)
    : DEFAULT_WORKSPACE;
  let core;
  const memoryReader = async () => (core ? core.readMemoryBrief(1500) : '');
  core = new WhaleCore({
    stateDir,
    defaultWorkspace,
    adapter: createDriver(ctx, memoryReader),
    maxParallel: config.maxParallel,
    logger: ctx.logger ?? console,
  });
  core.init();
  if (core.snapshot().defaultWorkspace !== defaultWorkspace) {
    core.state.defaultWorkspace = defaultWorkspace;
    void core.save();
  }
  const getCatalog = () => readCatalog(ctx);
  const assistant = new WhaleAssistant({
    ctx, core, getCatalog,
    getWorkspaces: () => listWorkspaces(ctx),
    logger: ctx.logger ?? console,
  });
  const advisor = new Advisor({ ctx, stateDir, getCatalog, logger: ctx.logger ?? console });
  const qq = new QQRemote({
    stateDir,
    logger: ctx.logger ?? console,
    onMessage: async (message) => createQQMessageHandler(core, assistant, {
      readTail: (task) => readTaskTail(ctx, task),
      respondApproval: (id, allow) => interactions.respondApproval(id, allow),
      respondAnswer: (id, text) => interactions.respondAnswer(id, text),
    })(message),
  });
  const interactions = registerQQInteractionBridge(ctx, core, qq);
  const runtime = {
    assistant, advisor, qq, stateDir,
    settingsPayload: (settings, catalog) => ({
      advisorSupported: true,
      models: catalog.groups.flatMap((group) => group.models.map((item) => ({
        provider: group.id,
        model: item.id,
        label: `${group.name || group.id} · ${item.name || item.id}`,
      }))),
    }),
  };
  ctx.effect(() => core.subscribe((item) => {
    // Task outcomes are pushed to the owner. Direct assistant replies are
    // returned to a QQ caller by handleInbound itself; a web reply has no QQ
    // recipient. Only task-scoped feed items are therefore notifications.
    if (item.role === 'whale' && item.taskId && ['result', 'error', 'retry'].includes(item.kind)) {
      // Failures never forward raw internal errors to QQ; the panel keeps the details.
      const text = item.kind === 'error'
        ? `「${core.state.tasks[item.taskId]?.title ?? item.taskId}」执行失败。用 /tail ${item.taskId} 看最近进展，或 /retry ${item.taskId} 重试。`
        : item.text;
      void qq.notify(text).catch(() => {});
    }
  }), 'whale: QQ notifications');
  ctx.effect(() => () => { void qq.dispose(); }, 'whale: QQ lifecycle');
  void advisor.init().catch((error) => ctx.logger?.warn?.('[whale] advisor init failed:', error));
  void qq.load().catch((error) => ctx.logger?.warn?.('[whale] QQ init failed:', error));
  registerQQFileTool(ctx, qq, core, stateDir, defaultWorkspace);
  registerHistoryTool(ctx);
  registerMemoryTool(ctx, core);
  ctx.effect(() => () => core.dispose(), 'whale: queue lifecycle');
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix', path: '/whale/api', auth: 'required', handler: createApiHandler(ctx, core, runtime),
    }),
    'whale: HTTP API',
  );
  ctx.logger?.info?.(`[whale] ready; state=${stateDir}; maxParallel=${core.maxParallel}`);
}
