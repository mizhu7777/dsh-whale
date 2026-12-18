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
import { ADVISOR_MODES, defaultAdvisor, normalizeAdvisor } from './settings.js';

const ADVISOR_SYSTEM = [
  '你是 Whale 的顾问（reviewer），只向主模型提供建议，不直接操作文件或执行命令。',
  '请检查主模型当前工作：是否偏离用户目标、遗漏要求、做了未经证实的断言、忽略风险，或存在明显更简洁的做法。',
  '只依据给出的对话证据；不确定的明确说不确定，不要编造。',
  '用简洁中文给出：1）发现的具体问题与依据；2）建议的下一步。无明显问题时仅回复 NO_CONCERNS。',
].join('\n');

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
    this.settings = { sessions: {} };
    this.periodicSteps = new Map();
    this.reviewing = new Set();
    this.persistChain = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.stateDir, { recursive: true });
    try {
      const loaded = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      if (loaded && typeof loaded === 'object' && loaded.sessions && typeof loaded.sessions === 'object') {
        this.settings = { sessions: loaded.sessions };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.logger.warn?.('[whale] advisor settings could not be read:', error?.message ?? error);
    }
    this.registerTool();
    this.ctx.on('agent/pre-step', ({ agent, step, signal }, next) => this.beforeStep({ agent, step, signal }, next), { global: true });
  }

  async persist() {
    const temp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    await fsp.writeFile(temp, JSON.stringify(this.settings, null, 2), 'utf8');
    await fsp.rename(temp, this.file);
  }

  get(sessionId) {
    const raw = this.settings.sessions[sessionId];
    return raw ? { ...defaultAdvisor(), ...raw } : defaultAdvisor();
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
      return next;
    });
    this.persistChain = run.catch(() => {});
    return run;
  }

  buildAdvice(result) {
    const trimmed = String(result ?? '').trim();
    if (!trimmed || /^NO_CONCERNS[.!。]?$/i.test(trimmed)) return '';
    return trimmed.slice(0, 12000);
  }

  async consult(session, route, question, signal, pending = []) {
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
    for await (const chunk of this.ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      system: ADVISOR_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 1200,
      ...(signal ? { signal } : {}),
    })) {
      if (chunk.type === 'text-delta') reply += chunk.text;
      if (chunk.type === 'finish') {
        if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
          throw new Error(chunk.reason.failure?.message || `顾问请求${chunk.reason.kind === 'aborted' ? '被中止' : '失败'}`);
        }
        if (chunk.reason.kind !== 'stop') throw new Error(`顾问响应未正常结束（${chunk.reason.kind}）`);
      }
    }
    return reply.replace(/^<advisor-review>|<\/advisor-review>$/g, '').trim();
  }

  registerTool() {
    const tools = this.ctx.get('tools');
    if (!tools?.register) return;
    const advisor = this;
    this.ctx.effect(() => tools.register({
      name: 'whale_consult_advisor',
      description: '仅在当前会话启用了 Whale 顾问的“按需调用”时使用：请另一个审阅模型查看截至目前的工作并给出建议。顾问只给建议，不能修改文件或运行命令。',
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
          return raw && !/^NO_CONCERNS[.!。]?$/i.test(raw)
            ? { status: 'ok', advice: raw }
            : { status: '顾问没有发现需要补充的问题。', advice: '' };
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
      if (!advice) return decision;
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
      return decision;
    } finally {
      this.reviewing.delete(agent.id);
    }
  }
}

export { ADVISOR_MODES };
