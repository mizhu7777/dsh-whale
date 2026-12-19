/**
 * Whale's lightweight front-office model. It is a one-shot DSH LLM call,
 * never a second agent runtime: it classifies one user request into either a
 * direct reply or one independent task brief for the existing queue.
 */
import fs from 'node:fs';

const SYSTEM = [
  '你是 Whale，一位中文 AI 任务管家。你只接收用户一条消息并做决策，不能直接调用工具。',
  '返回严格 JSON（不要 markdown 代码块、不要额外说明），格式只能是以下之一：',
  '1. 续做已有事项：{"action":"continue","taskId":"已有事项的 id","brief":"可选：给执行会话的补充简报"}',
  '2. 新建并派发独立任务：{"action":"dispatch","title":"简短标题","brief":"自包含的执行要求","acceptance":["可检查的验收点"],"checks":[{"kind":"file_exists","file":"相对工作目录的文件"}],"verify":true,"workdir":"可选项目目录","space":"可选：事项名称","spaceGoal":"仅新建事项时可选：目标"}',
  '3. 简单问答/澄清/无需执行：{"action":"reply","message":"简洁有用的回复"}',
  '规则：',
  '- 先对照提供的“已有事项”（编号、状态、原始需求和最近结果，含工作目录 dir）与“已有 DSH 工作区”。如果本次消息是在补充、纠正、返工、追问同一项工作，或要求继续同一交付物、同一个项目/仓库里以前做过的事，必须用 continue 指向原事项的 taskId，不要新建任务。即使原事项已完成或已自动通过，也继续用它。',
  '- 仅当本次是新工作（不同目标或不同交付物），或原事项已取消且用户明确要求重新开始时，才用 dispatch 新建。',
  '- 判断“同一件事”看交付物：用户明确要求一个新的、与已有事项不同的交付物（不同文件名、不同目录、不同目标物），即使主题相似（例如都是“写个小文件”），也用 dispatch 新建，不要并入旧事项。',
  '- 用户只说“继续那个项目 / 接着上次那个”时，用「已有事项」的 dir 与「已有 DSH 工作区」匹配出指的是哪一个；能唯一对上一个未取消事项就 continue；对不上就用 reply 问清，不要凭猜测 dispatch。',
  '- 一条用户消息只对应一个动作；只能使用已有事项列表里真实存在的 taskId。',
  '- 相关事项正在执行中（状态 running 或 starting）时，不要新建，也不要用 continue；用 reply 告诉用户该事项仍在进行，请等它完成。',
  '- 相关事项只是在排队中（queued）时，用 continue 把补充并入同一事项。',
  '- 对需要实际工作（研究、写文件、改代码、整理、检查、交付）的请求使用 dispatch；简单问候、只问概念或缺少关键项目的纯澄清才用 reply。',
  '- 一条用户消息最多派发一个任务；不要虚构未提供的资料、路径或结果。',
  '- dispatch 的 brief 要自包含、说明目标与交付，不承诺由你亲自完成；acceptance 给 1–4 条具体验收点。',
  '- checks 是可选的机器检查，只在交付物能确定时写：kind 用 file_exists / contains / not_contains / heading，file 是相对任务工作目录的路径；contains/heading 用 all 列必含文本，not_contains 用 any 列禁止文本；最多 6 条；不确定就不要写。',
  '- space 是可选的“事项”名称：如果这次工作属于已有事项（见“已有事项分组”），填该事项的名字，让它归到同一组；如果是持续性的新工作，可自定一个简短事项名并给 spaceGoal。不要给一次性小任务乱编事项。',
  '- verify 用于“交付物需要独立复核”的任务：会产出或修改文件、代码、文档、页面，或结论会影响后续决策时填 true；纯查询、只回答问题、没有交付物时省略。开启了 verify 的任务会在交付后先交给独立复核会话，PASS 才标完成。',
  '- dispatch 的 workdir：用户明确指定了目录就照填；用户提到一个在「已有 DSH 工作区」或「已有事项」里出现过的项目/仓库时，填该项目的绝对路径；不确定就省略或先问，不要编造路径。',
  '- continue 的 brief 可省略；原执行会话保留之前的对话上下文。',
  '- 不要声称已经完成执行；执行由 Whale 队列安排。',
  '- 你的回复保持简洁：默认 1–3 句自然语言，不写标题、表格或长清单；需要用户补充信息时只问一个具体问题。',
].join('\n');

/** Feed marker for a request that carried pasted images. */
function imageMarker(images) {
  if (!images.length) return '';
  const names = images.map((item) => item.name || '图片').join('、');
  return `\n\n[附带图片 ${images.length} 张：${names}]`;
}

/** Feed marker for a request that carried files or voice attachments. */
function fileMarker(files) {
  if (!files.length) return '';
  const names = files.map((item) => item.name || '文件').join('、');
  return `\n\n[附带文件 ${files.length} 个：${names}]`;
}

const CHECK_KINDS = new Set(['file_exists', 'contains', 'not_contains', 'heading']);

/** Normalize the optional machine-check list an assistant may attach to a dispatch. */
function normalizeChecks(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((check) => check && CHECK_KINDS.has(check.kind) && typeof check.file === 'string' && check.file.trim())
    .slice(0, 6)
    .map((check) => ({
      kind: check.kind,
      file: check.file.trim().slice(0, 300),
      ...(Array.isArray(check.all) ? { all: check.all.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 200)) } : {}),
      ...(Array.isArray(check.any) ? { any: check.any.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 200)) } : {}),
    }));
}

export class WhaleAssistant {
  constructor({ ctx, core, getCatalog, getWorkspaces, logger = console }) {
    this.ctx = ctx;
    this.core = core;
    this.getCatalog = getCatalog;
    this.getWorkspaces = getWorkspaces;
    this.logger = logger;
  }

  /**
   * Admit pasted images as durable attachment references. The LLM layer takes
   * `{ type: 'image', attachment }` blocks only; encoded base64 parts are the
   * Host prompt form and must pass through the attachments service first.
   */
  async imageBlocks(images) {
    const attachments = this.ctx.get?.('attachments');
    if (!attachments?.admitPromptContent) {
      this.logger.warn?.('[whale] assistant images were dropped: the attachments service is unavailable');
      return [];
    }
    const encoded = [];
    for (const image of images) {
      const bytes = await fs.promises.readFile(image.path).catch(() => null);
      if (!bytes) continue;
      encoded.push({
        type: 'image',
        mediaType: image.mediaType,
        data: bytes.toString('base64'),
        ...(image.name ? { name: image.name } : {}),
      });
    }
    if (!encoded.length) return [];
    return attachments.admitPromptContent(encoded);
  }

  async complete(prompt, route, images = []) {
    const content = [{ type: 'text', text: prompt }, ...(await this.imageBlocks(images))];
    const chunks = [];
    let text = '';
    let terminal;
    let firstError;
    for await (const chunk of this.ctx.llm.stream({
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      system: SYSTEM,
      messages: [{ role: 'user', content }],
      maxTokens: 3000,
    })) {
      if (chunk.type === 'text-delta') { text += chunk.text; chunks.push(chunk.text); }
      else if (chunk.type === 'finish') {
        terminal = chunk.reason;
        if (terminal.kind === 'error' || terminal.kind === 'aborted') {
          firstError = new Error(terminal.failure?.message || (terminal.kind === 'aborted' ? '助手请求被中止' : '助手模型调用失败'));
        }
      }
    }
    if (firstError) throw firstError;
    if (!terminal) throw new Error('助手模型响应没有结束标记');
    // A truncated answer still carries whatever text came through; the JSON
    // parser below decides whether it is usable.
    if (terminal.kind === 'max-tokens' && !text.trim()) throw new Error('助手模型没有返回内容');
    if (terminal.kind !== 'stop' && terminal.kind !== 'max-tokens') {
      throw new Error(`助手模型响应未正常结束（${terminal.kind}）`);
    }
    const trimmed = text.trim();
    if (!trimmed) throw new Error('助手模型没有返回内容');
    return trimmed;
  }

  /**
   * One decision with at most two attempts. A transient provider failure or a
   * non-JSON answer costs the whole briefing otherwise: the retry drops the
   * images (they still reach the execution session) and asks for bare JSON.
   */
  async classify(input, route, images) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const retry = attempt > 0;
      if (retry && images.length) {
        images = [];
      }
      const prompt = retry
        ? `${input}\n\n注意：上一次回复不能被解析。请只输出一个 JSON 对象，不要解释、不要 markdown。`
        : input;
      try {
        return this.parse(await this.complete(prompt, route, images));
      } catch (error) {
        lastError = error;
        this.logger.warn?.(`[whale] assistant attempt ${attempt + 1} failed:`, error?.message ?? error);
      }
    }
    throw lastError;
  }

  parse(raw) {
    let value = raw.trim();
    const fenced = value.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) value = fenced[1].trim();
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start >= 0 && end > start) value = value.slice(start, end + 1);
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('执行简报格式无效');
    if (parsed.action === 'reply') {
      if (typeof parsed.message !== 'string' || !parsed.message.trim()) throw new Error('助手的 reply 为空');
      return { action: 'reply', message: parsed.message.trim().slice(0, 12000) };
    }
    if (parsed.action === 'continue') {
      const taskId = typeof parsed.taskId === 'string' ? parsed.taskId.trim() : '';
      if (!taskId) throw new Error('续做事项缺少 taskId');
      const brief = typeof parsed.brief === 'string' ? parsed.brief.trim().slice(0, 10000) : '';
      return { action: 'continue', taskId, ...(brief ? { brief } : {}) };
    }
    if (parsed.action !== 'dispatch') throw new Error('执行简报 action 无效');
    const title = typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 52) : '';
    const brief = typeof parsed.brief === 'string' ? parsed.brief.trim().slice(0, 10000) : '';
    if (!title || !brief) throw new Error('执行简报缺少标题或要求');
    return {
      action: 'dispatch',
      title,
      brief,
      acceptance: Array.isArray(parsed.acceptance)
        ? parsed.acceptance.filter((x) => typeof x === 'string').slice(0, 4).map((x) => x.slice(0, 500))
        : [],
      checks: normalizeChecks(parsed.checks),
      ...(parsed.verify === true ? { verify: true } : {}),
      ...(typeof parsed.space === 'string' && parsed.space.trim() ? { space: parsed.space.trim().slice(0, 60) } : {}),
      ...(typeof parsed.spaceGoal === 'string' && parsed.spaceGoal.trim() ? { spaceGoal: parsed.spaceGoal.trim().slice(0, 1000) } : {}),
      ...(typeof parsed.workdir === 'string' && parsed.workdir.trim() ? { workdir: parsed.workdir.trim().slice(0, 500) } : {}),
    };
  }

  /**
   * Handle one incoming command. UI and QQ both reach this same path, so a
   * QQ task is owned, tracked and displayed in Whale exactly like a web task.
   */
  async handleMessage({ text, workdir, source = 'web', signal, images = [], files = [] }) {
    let original = typeof text === 'string' ? text.trim() : '';
    if (!original) {
      if (!images.length && !files.length) {
        const error = new Error('请先写下要完成的任务。');
        error.status = 400;
        throw error;
      }
      original = images.length
        ? '（用户发来图片，没有附带文字说明。请先看懂图片内容，再决定怎么处理。）'
        : '（用户发来文件，没有附带文字说明。请先阅读文件路径里的内容，再决定怎么处理。）';
    }
    if (original.length > 16000) {
      const error = new Error('任务说明太长，请控制在 16000 个字符以内。');
      error.status = 400;
      throw error;
    }
    const catalog = await this.getCatalog();
    const settings = this.core.snapshot().settings;
    const route = settings.assistantModel || catalog.default;
    const memory = typeof this.core.readMemoryBrief === 'function'
      ? await this.core.readMemoryBrief(1500).catch(() => '')
      : '';
    const workspaces = [];
    if (typeof this.getWorkspaces === 'function') {
      try {
        const listed = await this.getWorkspaces();
        for (const item of Array.isArray(listed) ? listed.slice(0, 40) : []) {
          const title = String(item?.title ?? '').trim().slice(0, 80);
          const dir = String(item?.path ?? '').trim().slice(0, 300);
          if (dir) workspaces.push({ title, dir });
        }
      } catch (error) {
        this.logger.warn?.('[whale] could not list DSH workspaces for the assistant:', error?.message ?? error);
      }
    }
    const context = Object.values(this.core.state.tasks)
      .filter((task) => task.status !== 'cancelled')
      .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
      .slice(0, 12)
      .map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        dir: task.workdir,
        updatedAt: new Date(task.updatedAt ?? task.createdAt ?? Date.now()).toISOString(),
        request: String(task.prompt ?? '').replace(/\s+/g, ' ').slice(0, 300),
        ...(task.summary ? { result: String(task.summary).replace(/\s+/g, ' ').slice(0, 600) } : {}),
      }));
    const spaces = Array.isArray(this.core.snapshot().spaces)
      ? this.core.snapshot().spaces.slice(0, 20).map((space) => ({
        id: space.id, name: space.name, goal: String(space.goal ?? '').slice(0, 200), openTaskCount: space.openTaskCount,
      }))
      : [];
    const input = [
      `来源：${source === 'qq' ? 'QQ 私聊' : 'Whale 网页主对话框'}`,
      `默认工作区：${this.core.state.defaultWorkspace}`,
      workdir ? `用户本次填写的执行目录：${workdir}` : '',
      images.length ? `本次消息附带 ${images.length} 张用户粘贴的图片（${images.map((item) => item.name || '图片').join('、')}），需要看清图片内容再判断意图；任务执行时这些图片也会一并交给执行会话。` : '',
      files.length ? `本次消息附带 ${files.length} 个用户发来的文件（${files.map((item) => `${item.name || '文件'}：${item.path}`).join('；')}），需要时可直接按路径读取。` : '',
      memory ? `长期记忆（用户已确认的偏好与结论，判断意图时优先遵守；与本条消息冲突时以本条消息为准）：\n${memory}` : '',
      workspaces.length ? `已有 DSH 工作区（项目，供匹配用户说到的项目/目录；dir 是绝对路径）：${JSON.stringify(workspaces)}` : '',
      spaces.length ? `已有事项分组（space）：${JSON.stringify(spaces)}` : '',
      context.length ? `已有事项（判断是否续做同一事项时参考）：${JSON.stringify(context)}` : '',
      '用户消息：',
      original,
    ].filter(Boolean).join('\n');

    let decision;
    let warning;
    try {
      decision = await this.classify(input, route, images);
    } catch (error) {
      // The user only gets an actionable notice; the detail stays in the log.
      warning = '助手分类失败，已按原话直接派发。';
      if (images.length) warning += ' 图片仍会交给执行会话。';
      this.logger.warn?.('[whale] assistant classification failed:', error?.message ?? error);
      decision = { action: 'dispatch', title: '', brief: '', acceptance: [] };
    }

    if (decision.action === 'reply') {
      this.core.appendFeed('user', original + imageMarker(images) + fileMarker(files), undefined, 'request');
      this.core.appendFeed('whale', decision.message, undefined, 'result');
      await this.core.save();
      return { action: 'reply', message: decision.message };
    }

    if (decision.action === 'continue') {
      const task = this.core.state.tasks[decision.taskId];
      if (!task) {
        const message = `没有找到要续做的事项 ${decision.taskId}，本次未新建任务。`;
        this.core.appendFeed('user', original + imageMarker(images) + fileMarker(files), undefined, 'request');
        this.core.appendFeed('whale', message, undefined, 'notice');
        await this.core.save();
        return { action: 'reply', message };
      }
      if (task.status === 'starting' || task.status === 'running') {
        const message = `这件事已在 ${task.id}「${task.title}」中执行中，本次没有新建任务；请等它完成。`;
        this.core.appendFeed('user', original, task.id, 'followup');
        this.core.appendFeed('whale', message, task.id, 'notice');
        await this.core.save();
        return { action: 'reply', message, taskId: task.id };
      }
      try {
        await this.core.continueTask(task.id, {
          text: original,
          ...(images.length ? { images } : {}),
          ...(files.length ? { files } : {}),
          ...(decision.brief ? { prepared: { brief: decision.brief } } : {}),
        });
      } catch (error) {
        const message = `未能并入已有事项 ${task.id}「${task.title}」：${error?.message ?? error}。本次没有新建任务。`;
        this.core.appendFeed('user', original + imageMarker(images) + fileMarker(files), task.id, 'followup');
        this.core.appendFeed('whale', message, task.id, 'notice');
        await this.core.save();
        return { action: 'reply', message, taskId: task.id };
      }
      const message = `这是已有事项 ${task.id}「${task.title}」的后续要求，已并入同一执行会话，没有新建任务。`;
      this.core.appendFeed('whale', message, task.id, 'accepted');
      await this.core.save();
      return { action: 'continue', message, taskId: task.id };
    }

    const chosenDir = workdir || decision.workdir;
    const snapshot = await this.core.submit({
      text: original,
      workdir: chosenDir,
      ...(images.length ? { images } : {}),
      ...(files.length ? { files } : {}),
      prepared: {
        ...(decision.title ? { title: decision.title } : {}),
        ...(decision.brief ? { brief: decision.brief } : {}),
        ...(decision.acceptance?.length ? { acceptance: decision.acceptance } : {}),
        ...(decision.checks?.length ? { checks: decision.checks } : {}),
        ...(decision.verify ? { verify: true } : {}),
        ...(decision.space ? { space: decision.space, ...(decision.spaceGoal ? { spaceGoal: decision.spaceGoal } : {}) } : {}),
        ...(warning ? { warning } : {}),
      },
    });
    if (snapshot.duplicateId) {
      const dup = this.core.state.tasks[snapshot.duplicateId];
      const message = `这个需求刚才已派发为 ${snapshot.duplicateId}「${dup?.title ?? ''}」，没有重复新建。`;
      return { action: 'reply', message, taskId: snapshot.duplicateId };
    }
    const task = snapshot.submittedId ? this.core.state.tasks[snapshot.submittedId] : undefined;
    const position = snapshot.queuePosition ? `（当前排队第 ${snapshot.queuePosition} 位）` : '';
    const message = task
      ? `已交给 Whale 执行：${task.id}「${task.title}」${position}。完成后把结果发你。${warning ? '（助手分类失败，已按原话派发）' : ''}`
      : '已交给 Whale 执行，完成后把结果发你。';
    this.core.appendFeed('whale', message, task?.id, 'accepted');
    await this.core.save();
    return { action: 'dispatch', message, taskId: task?.id };
  }
}
