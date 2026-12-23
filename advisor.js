/**
 * Per-session advisor settings and two execution paths:
 * - on-demand: the main model can call the read-only `whale_consult_advisor` tool.
 * - periodic: before a model step, every N steps, an advisor model reviews
 *   recent visible messages and its advice is attached to that step.
 * Advisor output is advice only. It has no tool list and never changes files.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ADVISOR_MODES, defaultAdvisor, normalizeAdvisor, normalizeRoute } from './settings.js';

const ADVISOR_SYSTEM = [
  '你是 Whale 的顾问（reviewer），只向主模型提供建议，不直接操作文件或执行命令。',
  '请检查主模型当前工作：是否偏离用户目标、遗漏要求、做了未经证实的断言、忽略风险，或存在明显更简洁的做法。',
  '只依据给出的对话证据；不确定的明确说不确定，不要编造。',
  '用简洁中文给出：1）发现的具体问题与依据；2）建议的下一步。无明显问题时仅回复 NO_CONCERNS。',
].join('\n');

/**
 * Workflow guidance for tool ("on-demand") mode. It is rendered only for
 * on-demand sessions; without it the main model sees a tool with no cue that
 * it is enabled or when to call it (and in practice never calls it).
 * Mirrors the way MiniMax Code's advisor injects its <advisor> system section.
 */
const ON_DEMAND_GUIDANCE = [
  '<advisor>',
  'Whale 顾问的按需调用已在本会话开启。调用 whale_consult_advisor 会把当前对话的文本摘录交给独立的顾问模型审阅并返回建议；顾问只读对话，不执行工具、不改文件。若想让它重点确认某个问题，把问题写在 question 参数里。',
  '',
  '在开始实质工作前调用：动手写文件或改代码之前、把某个理解当作结论之前、在假设上继续之前。若需要先定位文件、读代码摸清情况，先做完这些，再调用顾问。',
  '',
  '也在这些时机调用：',
  '- 认为任务完成时：先把交付物落盘，并亲自核对结果。',
  '- 卡住时：错误反复出现、思路不收敛。',
  '- 考虑改变做法之前。',
  '',
  '如果下一步完全由刚读到的工具输出决定，可以跳过。',
  '认真权衡建议：与你的证据冲突时保留自己的判断并在回复中说明分歧；顾问的建议不能替代用户的明确要求。',
  '</advisor>',
].join('\n');

const ADVISOR_TOOL_NAME = 'whale_consult_advisor';

const ADVICE_MAX_CHARS = 2000;
const CONSULT_TIMEOUT_MS = 5 * 60_000;
const FINAL_REVIEW_TIMEOUT_MS = 90_000;
// Advice is capped at 2000 characters, and Chinese runs close to one token per
// character before reasoning is counted, so the ceiling must comfortably exceed
// the advice cap instead of truncating a full-length review.
const CONSULT_MAX_TOKENS = 8000;

/** Advisor consultation failures the main model can act on, in the user's language. */
function failureText(error, timeoutMs) {
  const code = error?.code ?? '';
  if (code === 'ADVISOR_TIMEOUT') return `顾问在 ${Math.round(timeoutMs / 60000)} 分钟内没有答复，本轮请按自己的判断继续。`;
  const message = String(error?.message ?? error);
  if (/context|too long|overflow|token/i.test(message)) return '顾问上下文超出模型窗口，本轮没有返回建议，请自行判断。';
  return `顾问调用失败（${message.slice(0, 160)}），本轮请自行判断。`;
}

function plainText(message) {
  if (!message || !Array.isArray(message.content)) return '';
  return message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
}

export function compactTranscript(events, maxChars = 14000) {
  const lines = [];
  for (const event of events ?? []) {
    if (event.type === 'tool/call') {
      const name = event.data?.name ?? 'tool';
      const args = String(event.data?.arguments ?? '').slice(0, 500);
      lines.push(`工具调用 ${name}：${args}`);
      continue;
    }
    if (event.type === 'tool/result') {
      const text = plainText(event.data?.message);
      if (text) lines.push(`工具结果：${text.slice(0, 700)}`);
      continue;
    }
    if (event.type !== 'user/message' && event.type !== 'assistant/message') continue;
    // assistant/message stores the model message under data.message; the
    // user/message event carries its message fields directly on data.
    const message = event.type === 'assistant/message' ? event.data?.message : event.data;
    const source = event.type === 'user/message' ? (message?.source?.kind ?? 'user') : 'assistant';
    if (event.type === 'user/message' && source !== 'user' && source !== 'user-rpc') {
      // Review messages injected by an advisor should not feed another review.
      continue;
    }
    const text = plainText(message);
    if (!text) continue;
    if (text.startsWith('[Whale 顾问')) continue;
    lines.push(`${event.type === 'user/message' ? '用户/输入' : '主模型'}：${text}`);
  }
  let compact = lines.join('\n\n');
  if (compact.length > maxChars) compact = `…（较早内容已省略）…\n${compact.slice(compact.length - maxChars)}`;
  return compact;
}

export class Advisor {
  constructor({ ctx, stateDir, getCatalog, logger = console }) {
    this.ctx = ctx;
    this.stateDir = stateDir;
    this.file = path.join(stateDir, 'advisor.json');
    this.getCatalog = getCatalog;
    this.logger = logger;
    this.settings = { sessions: {}, defaults: null };
    this.periodicSteps = new Map();
    this.reviewing = new Set();
    this.lastReviews = new Map();
    this.finalReviewedTurns = new Set();
    this.persistChain = Promise.resolve();
    this.toolMasks = new Map();
  }

  async init() {
    await fsp.mkdir(this.stateDir, { recursive: true });
    try {
      const loaded = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      if (loaded && typeof loaded === 'object' && loaded.sessions && typeof loaded.sessions === 'object') {
        this.settings = {
          sessions: loaded.sessions,
          defaults: loaded.defaults && typeof loaded.defaults === 'object' ? loaded.defaults : null,
        };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger.warn?.('[whale] advisor settings could not be read:', error?.message ?? error);
    }
    // "Default on" is useless without a model: resolve the DSH default route
    // once instead of silently skipping every review of a new conversation.
    if (this.settings.defaults?.enabled === true && this.settings.defaults.mode !== 'off' && !this.settings.defaults.model) {
      try {
        const catalog = await this.getCatalog();
        const route = normalizeRoute(catalog.default, catalog);
        if (route) {
          this.settings.defaults.model = route;
          await this.persist();
        }
      } catch (error) {
        this.logger.warn?.('[whale] advisor default model could not be resolved:', error?.message ?? error);
      }
    }
    this.registerTool();
    this.installGuidance();
    this.ctx.on('agent/pre-step', ({ agent, step, signal }, next) => this.beforeStep({ agent, step, signal }, next), { global: true });
    this.ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => { void this.finalReview(agent, turn, signal); }, { global: true });
    // The advisor tool is only offered in on-demand sessions, the way MiniMax
    // Code's advisor catalog only offers its tool when a turn bound it.
    this.ctx.effect(() => () => {
      for (const dispose of this.toolMasks.values()) dispose();
      this.toolMasks.clear();
    }, 'whale: advisor tool masks');
    this.ctx.on('agent/created', () => { this.syncToolVisibility(); return undefined; }, { global: true });
    this.ctx.on('agent/disposed', ({ agent }) => {
      const dispose = this.toolMasks.get(agent);
      if (dispose) {
        this.toolMasks.delete(agent);
        dispose();
      }
    }, { global: true });
    this.syncToolVisibility();
  }

  /** A session whose advisor tool should be visible (on-demand, not a subagent). */
  wantsOnDemandTool(agent) {
    const header = agent?.session?.header;
    if (header?.origin === 'subagent' || (header?.delegationDepth ?? 0) > 0) return false;
    const cfg = this.get(agent.id);
    return cfg.mode === 'on-demand' && Boolean(cfg.model);
  }

  /**
   * Restrict the inherited advisor tool for every live session that did not
   * enable on-demand mode. Sessions that do enable it keep (or regain) the
   * tool. Called on init, on agent creation, and after settings change.
   */
  syncToolVisibility() {
    const agents = this.ctx.get?.('agents');
    if (!agents?.list) return;
    const live = new Set(agents.list());
    for (const [agent, dispose] of [...this.toolMasks]) {
      if (!live.has(agent) || this.wantsOnDemandTool(agent)) {
        this.toolMasks.delete(agent);
        dispose();
      }
    }
    for (const agent of live) {
      if (this.toolMasks.has(agent) || this.wantsOnDemandTool(agent)) continue;
      if (typeof agent.ctx?.tools?.restrict !== 'function') continue;
      try {
        this.toolMasks.set(agent, agent.ctx.tools.restrict({ deny: [ADVISOR_TOOL_NAME] }));
      } catch (error) {
        this.logger.warn?.('[whale] advisor tool could not be hidden for a session:', error?.message ?? error);
      }
    }
  }

  /**
   * Session-scoped usage guidance: only on-demand sessions see the text, and
   * the tool itself is hidden there by syncToolVisibility(). Follows the
   * pattern of MiniMax Code's <advisor> section contributed per turn.
   */
  installGuidance() {
    const prompt = this.ctx.get?.('systemPrompt');
    if (!prompt?.section) return;
    this.ctx.effect(() => prompt.section({
      name: 'whale:advisor-on-demand',
      order: 450,
      interpolate: false,
      text: (context) => {
        const session = context?.session;
        if (!session?.id) return '';
        if (session.header?.origin === 'subagent' || (session.header?.delegationDepth ?? 0) > 0) return '';
        const cfg = this.get(session.id);
        return cfg.mode === 'on-demand' && cfg.model ? ON_DEMAND_GUIDANCE : '';
      },
    }), 'whale: advisor on-demand guidance');
  }

  async persist() {
    const temp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(this.settings, null, 2), 'utf8');
    await fsp.rename(temp, this.file);
  }

  get(sessionId) {
    const raw = this.settings.sessions[sessionId];
    const base = raw ? { ...defaultAdvisor(), ...raw } : this.defaultConfig();
    const last = this.lastReviews.get(sessionId);
    return last ? { ...base, lastReview: last } : base;
  }

  /** New conversations inherit these defaults when the user turned them on. */
  defaultConfig() {
    const defaults = this.settings.defaults;
    if (!defaults || defaults.enabled !== true) return defaultAdvisor();
    return {
      ...defaultAdvisor(),
      mode: defaults.mode ?? 'on-demand',
      everySteps: defaults.everySteps ?? 5,
      model: defaults.model ?? null,
      finalReview: defaults.finalReview === true,
    };
  }

  getDefaults() {
    const defaults = this.settings.defaults;
    if (!defaults) return { enabled: false, mode: 'on-demand', everySteps: 5, model: null, finalReview: false };
    return { ...defaults, finalReview: defaults.finalReview === true };
  }

  async setDefaults(patch = {}) {
    const run = this.persistChain.then(async () => {
      const previous = this.settings.defaults;
      const catalog = await this.getCatalog();
      const next = normalizeAdvisor(
        { ...this.getDefaults(), ...patch, enabled: patch.enabled ?? this.getDefaults().enabled },
        this.defaultConfig(),
        catalog,
      );
      if (next.mode !== 'off' && !next.model) {
        const fallback = normalizeRoute(catalog.default, catalog);
        if (!fallback) {
          const error = new Error('没有可用的顾问模型，请先在面板里选择一个。');
          error.status = 400;
          throw error;
        }
        next.model = fallback;
      }
      this.settings.defaults = {
        enabled: patch.enabled === undefined ? this.getDefaults().enabled : Boolean(patch.enabled),
        mode: next.mode,
        everySteps: next.everySteps,
        model: next.model,
        finalReview: next.finalReview,
      };
      try { await this.persist(); } catch (error) { this.settings.defaults = previous; throw error; }
      this.syncToolVisibility();
      return this.getDefaults();
    });
    this.persistChain = run.catch(() => {});
    return run;
  }

  recordReview(sessionId, outcome, detail = {}) {
    this.lastReviews.set(sessionId, { at: Date.now(), outcome, ...detail });
  }

  async set(sessionId, patch) {
    // Serialize read-modify-write so two settings changes cannot race the
    // same file or leave memory ahead of disk after a failed write.
    const run = this.persistChain.then(async () => {
      const previousRaw = this.settings.sessions[sessionId];
      const previous = this.get(sessionId);
      const catalog = await this.getCatalog();
      const next = normalizeAdvisor(patch, previous, catalog);
      this.settings.sessions[sessionId] = next;
      try {
        await this.persist();
      } catch (error) {
        if (previousRaw === undefined) delete this.settings.sessions[sessionId];
        else this.settings.sessions[sessionId] = previousRaw;
        throw error;
      }
      this.syncToolVisibility();
      return next;
    });
    this.persistChain = run.catch(() => {});
    return run;
  }

  buildAdvice(result) {
    const trimmed = String(result ?? '').trim();
    if (!trimmed || /^NO_CONCERNS[.!。]?$/i.test(trimmed)) return '';
    if (trimmed.length <= ADVICE_MAX_CHARS) return trimmed;
    return `${trimmed.slice(0, ADVICE_MAX_CHARS)}\n\n（建议已截断，仅保留前 ${ADVICE_MAX_CHARS} 字。）`;
  }

  async consult(session, route, question, signal, pending = [], timeoutMs = CONSULT_TIMEOUT_MS) {
    if (!route) throw new Error('未选择可用的顾问模型。');
    const events = session.snapshotEvents ? session.snapshotEvents() : [];
    // During agent/pre-step the claimed messages (and the runtime context the
    // loop is about to append) are not in snapshotEvents yet. Include them so
    // the periodic review sees the input that is starting this step.
    const pendingEvents = pending.map((message) => ({ type: 'user/message', data: message }));
    const transcript = compactTranscript([...events, ...pendingEvents]);
    if (!transcript) return '';
    const prompt = `${question ? `主模型希望你重点审查：\n${String(question).slice(0, 2000)}\n\n` : ''}当前对话记录：\n${transcript}`;
    let reply = '';
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      for await (const chunk of this.ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      system: ADVISOR_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: CONSULT_MAX_TOKENS,
      signal: combined,
    })) {
        if (chunk.type === 'text-delta') reply += chunk.text;
        if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
            throw new Error(chunk.reason.failure?.message || `顾问请求${chunk.reason.kind === 'aborted' ? '被中止' : '失败'}`);
          }
          // Hitting the token ceiling is a truncated answer, not a failed call:
          // keep whatever advice the advisor managed to write.
          if (chunk.reason.kind === 'max-tokens') {
            if (!reply.trim()) throw new Error(`顾问在 ${CONSULT_MAX_TOKENS} token 预算内没有给出答复`);
            break;
          }
          if (chunk.reason.kind !== 'stop') throw new Error(`顾问响应未正常结束（${chunk.reason.kind}）`);
        }
      }
    } catch (error) {
      if (timeout.aborted && !(signal?.aborted)) {
        const timeoutError = new Error(`顾问在 ${Math.round(timeoutMs / 60000)} 分钟内没有答复`);
        timeoutError.code = 'ADVISOR_TIMEOUT';
        throw timeoutError;
      }
      throw error;
    }
    return reply.replace(/^<advisor-review>|<\/advisor-review>$/g, '').trim();
  }

  registerTool() {
    const tools = this.ctx.get('tools');
    if (!tools?.register) return;
    const advisor = this;
    this.ctx.effect(() => tools.register({
      name: ADVISOR_TOOL_NAME,
      description: '请独立的 Whale 顾问审阅当前对话并给出只读建议。顾问只读对话内容，不执行工具、不改文件。可以把希望它重点确认的具体问题（最多 2000 字）写在 question 里。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '可选：希望顾问重点审查的具体问题或风险（最多 2000 字）。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          advice: { type: 'string' }, status: { type: 'string' },
        } },
        render: (_args, value) => [{ type: 'text', text: value.advice || value.status }],
      },
      presentCall: (args) => ({
        card: 'generic', kind: 'other', title: 'Consult advisor', rawInput: args.question ?? '',
        content: [{ type: 'text', text: args.question ?? '请顾问审阅当前工作。' }],
      }),
      async execute(args, exec) {
        const agent = exec.agent;
        if (!agent) throw new Error('缺少调用会话。');
        const cfg = advisor.get(agent.id);
        if (cfg.mode !== 'on-demand') return { status: '当前会话未启用 Whale 顾问按需调用。请在对话模型菜单里开启。', advice: '' };
        if (!cfg.model) return { status: 'Whale 顾问未选择可用模型。请在对话模型菜单里选择。', advice: '' };
        if (advisor.reviewing.has(agent.id)) return { status: '顾问正在审阅当前会话，请稍候。', advice: '' };
        advisor.reviewing.add(agent.id);
        try {
          const raw = await advisor.consult(agent.session, cfg.model, typeof args.question === 'string' ? args.question : '', exec.signal);
          const advice = advisor.buildAdvice(raw);
          if (!advice) {
            advisor.recordReview(agent.id, 'no-concerns');
            return { status: '顾问没有发现需要补充的问题。', advice: '' };
          }
          advisor.recordReview(agent.id, 'advice', { chars: advice.length });
          return { status: 'ok', advice };
        } catch (error) {
          advisor.recordReview(agent.id, 'failed', { error: String(error?.message ?? error).slice(0, 200) });
          return { status: failureText(error, CONSULT_TIMEOUT_MS), advice: '' };
        } finally {
          advisor.reviewing.delete(agent.id);
        }
      },
    }), 'whale: advisor consult tool');
  }

  async beforeStep({ agent, step, signal }, next) {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;
    const session = agent.session;
    if (session.header?.origin === 'subagent' || session.header?.delegationDepth > 0) return decision;
    const cfg = this.get(agent.id);
    if (cfg.mode !== 'periodic' || !cfg.model) return decision;
    if (this.reviewing.has(agent.id)) return decision;
    // Only count actual main-model steps. Messages attached to this step do not
    // re-enter the hook again before the main model reads them.
    const count = (this.periodicSteps.get(agent.id) ?? 0) + 1;
    this.periodicSteps.set(agent.id, count);
    if (count % cfg.everySteps !== 0) return decision;
    if (signal?.aborted) return decision;
    this.reviewing.add(agent.id);
    try {
      const raw = await this.consult(session, cfg.model, '', signal, decision.messages);
      const advice = this.buildAdvice(raw);
      if (!advice) { this.recordReview(agent.id, 'no-concerns'); return decision; }
      this.recordReview(agent.id, 'advice', { chars: advice.length });
      // Source remains user-role, tagged clearly so people do not mistake it
      // for their own message; it is advice only and carries no authority.
      const msg = Object.freeze({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: `[Whale 顾问 · 定期审阅（不是你本人发的消息，仅为建议）]\n${advice}` }],
        source: { kind: 'user' },
      });
      if (signal.aborted) return decision;
      return { ...decision, messages: [...decision.messages, msg] };
    } catch (error) {
      if (!signal?.aborted) this.logger.warn?.('[whale] periodic advisor review failed:', error?.message ?? error);
      if (!signal?.aborted) this.recordReview(agent.id, 'failed', { error: String(error?.message ?? error).slice(0, 200) });
      return decision;
    } finally {
      this.reviewing.delete(agent.id);
    }
  }

  /**
   * Delivery-time review. DSH's `agent/turn-stopping` cannot veto delivery, so
   * the advice is appended to the conversation right after the turn closes:
   * visible to the user and present in history for the next model request.
   */
  async finalReview(agent, turn, signal) {
    const session = agent?.session;
    if (!session) return;
    if (session.header?.origin === 'subagent' || session.header?.delegationDepth > 0) return;
    const cfg = this.get(agent.id);
    if (cfg.mode !== 'periodic' || !cfg.model || cfg.finalReview !== true) return;
    const key = `${agent.id}:${turn}`;
    if (this.finalReviewedTurns.has(key) || this.reviewing.has(agent.id)) return;
    this.finalReviewedTurns.add(key);
    if (this.finalReviewedTurns.size > 200) this.finalReviewedTurns.delete(this.finalReviewedTurns.values().next().value);
    this.reviewing.add(agent.id);
    try {
      const raw = await this.consult(
        session, cfg.model,
        '这是交付前审阅：检查主模型即将交付的最终回复是否满足用户要求、是否有未验证的断言、遗漏或明显风险。',
        undefined, [], FINAL_REVIEW_TIMEOUT_MS,
      );
      const advice = this.buildAdvice(raw);
      if (!advice) { this.recordReview(agent.id, 'no-concerns', { final: true }); return; }
      this.recordReview(agent.id, 'advice', { final: true, chars: advice.length });
      if (signal?.aborted) return;
      session.append('user/message', {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: `[Whale 顾问 · 交付审阅（不是你本人发的消息，仅为建议）]\n${advice}` }],
        source: { kind: 'user' },
      }, { surfaceOp: 'append' });
    } catch (error) {
      this.recordReview(agent.id, 'failed', { final: true, error: String(error?.message ?? error).slice(0, 200) });
      this.logger.warn?.('[whale] final advisor review failed:', error?.message ?? error);
    } finally {
      this.reviewing.delete(agent.id);
    }
  }
}

export { ADVISOR_MODES };
