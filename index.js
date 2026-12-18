/**
 * Whale — DSH host half.
 *
 * The host owns the durable queue and uses DSH's own SessionController to
 * create ordinary, visible Agent sessions. No model runtime is reimplemented.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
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

function taskPrompt(task) {
  return [
    '你在执行 Whale 派发的独立任务。这是属于这个任务自己的 DSH 会话。',
    '',
    '任务目标：',
    task.prompt.trim(),
    '',
    `工作目录：${task.workdir}`,
    task.brief ? `\n执行简报（由 Whale 助手整理）：\n${task.brief}` : '',
    task.acceptance?.length ? `\n验收要点：\n${task.acceptance.map((item) => `- ${item}`).join('\n')}` : '',
    '',
    '执行约定：',
    '- 直接完成目标，不要只给计划。需要工具时使用工具，把工作放在上述工作目录及其允许访问的范围内。',
    '- 遇到权限或审批限制时不要绕过，暂停并说明需要什么；缺少关键信息或无法安全继续时，请停止并清楚报告阻塞点。',
    '- 完成后给出简洁交付报告：完成了什么、交付物或修改文件的路径、实际运行过的检查及结果、仍存在的问题。',
    '- 只汇报实际做过并核对过的结果；未验证的内容请明确标注。',
  ].join('\n');
}

function followUpPrompt(task, followUp) {
  return [
    '这是已有 Whale 任务的后续补充或修改要求；请继续使用当前同一个执行会话和已有上下文，不要把它当成全新任务。',
    '',
    `原任务：${task.title}`,
    `工作目录：${task.workdir}`,
    followUp.brief ? `\nWhale 助手整理的补充要求：\n${followUp.brief}` : '',
    '\n本次新增要求：',
    followUp.text.trim(),
    '',
    '请在已有结果的基础上完成本次要求，并给出更新后的简洁交付报告：完成了什么、修改或交付文件的路径、实际运行过的检查及结果、仍存在的问题。',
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

function readOutcome(events) {
  let summary = '';
  let lastEnd;
  for (const event of events) {
    if (event.type === 'assistant/message') {
      const text = assistantText(event.data?.message);
      if (text) summary = text;
    } else if (event.type === 'turn/end') {
      lastEnd = event.data?.reason;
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
  return { outcome: 'completed', summary };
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

async function readJson(req) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    const error = new Error('Content-Type must be application/json');
    error.status = 415;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) {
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

function createDriver(ctx) {
  const log = (...args) => ctx.logger?.warn?.(...args);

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
      const requestId = `whale-${randomUUID()}`;
      const signal = new AbortController().signal;
      await ctx.sessionController.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: taskPrompt(task) }],
      }, signal);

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
      const requestId = `whale-${randomUUID()}`;
      const signal = new AbortController().signal;
      await ctx.sessionController.prompt({
        requestId,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: followUpPrompt(task, followUp) }],
      }, signal);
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
      const input = await readJson(req);
      let result;
      switch (action) {
        case 'submit': result = await runtime.assistant.handleMessage({
          text: typeof input.text === 'string' ? input.text : '',
          workdir: typeof input.workdir === 'string' ? input.workdir : '',
          source: 'web',
        }); break;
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
          return json(res, 200, { sessionId, ...cfg, catalog: publicCatalog(catalog) });
        }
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

export function apply(ctx, config = {}) {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const stateDir = config.stateDir ? path.resolve(config.stateDir) : path.join(dshHome, 'whale');
  const defaultWorkspace = config.defaultWorkspace
    ? path.resolve(config.defaultWorkspace)
    : DEFAULT_WORKSPACE;
  const core = new WhaleCore({
    stateDir,
    defaultWorkspace,
    adapter: createDriver(ctx),
    maxParallel: config.maxParallel,
    logger: ctx.logger ?? console,
  });
  core.init();
  if (core.snapshot().defaultWorkspace !== defaultWorkspace) {
    core.state.defaultWorkspace = defaultWorkspace;
    void core.save();
  }
  const getCatalog = () => readCatalog(ctx);
  const assistant = new WhaleAssistant({ ctx, core, getCatalog, logger: ctx.logger ?? console });
  const advisor = new Advisor({ ctx, stateDir, getCatalog, logger: ctx.logger ?? console });
  const qq = new QQRemote({
    stateDir,
    logger: ctx.logger ?? console,
    onMessage: async (message) => {
      if (message.action === 'status') {
        return core.snapshot().tasks.filter((task) => ['queued', 'starting', 'running', 'awaiting_acceptance'].includes(task.status));
      }
      return assistant.handleMessage({ text: message.text, source: 'qq' });
    },
  });
  const runtime = {
    assistant, advisor, qq,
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
    if (item.role === 'whale' && item.taskId && (item.kind === 'result' || item.kind === 'error')) {
      void qq.notify(item.text).catch(() => {});
    }
  }), 'whale: QQ notifications');
  ctx.effect(() => () => { void qq.dispose(); }, 'whale: QQ lifecycle');
  void advisor.init().catch((error) => ctx.logger?.warn?.('[whale] advisor init failed:', error));
  void qq.load().catch((error) => ctx.logger?.warn?.('[whale] QQ init failed:', error));
  ctx.effect(() => () => core.dispose(), 'whale: queue lifecycle');
  ctx.effect(
    () => ctx.webServer.register({
      kind: 'prefix', path: '/whale/api', auth: 'required', handler: createApiHandler(ctx, core, runtime),
    }),
    'whale: HTTP API',
  );
  ctx.logger?.info?.(`[whale] ready; state=${stateDir}; maxParallel=${core.maxParallel}`);
}
