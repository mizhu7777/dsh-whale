/**
 * Whale orchestration core (storage + queue), independent from the DSH host.
 * A driver supplies the actual Agent session operations.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const MAX_PROMPT = 16000;
const MAX_SUMMARY = 24000;
const MAX_FEED = 120;
const MAX_TASKS = 200;

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

/** Normalized identity of a request for duplicate detection (text + attached images). */
function promptKey(text, images) {
  const body = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const imageIds = Array.isArray(images) ? images.map((item) => String(item?.id ?? '')).sort().join(',') : '';
  return `${body}|${imageIds}`;
}

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const STALL_AFTER_MS = 30 * 60 * 1000;
const TRANSIENT_RETRY_DELAY_MS = 30 * 1000;
const CHECK_READ_MAX_BYTES = 2 * 1024 * 1024;
const CHECK_KINDS = new Set(['file_exists', 'contains', 'not_contains', 'heading']);

/** Errors worth one automatic retry; quota and request errors are not. */
function isTransientFailure(error) {
  const text = `${error?.message ?? error}`;
  return /429|rate.?limit|too many requests|timed?\s?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|fetch failed|socket hang up|network|Token Plan/i.test(text);
}

/** Resolve a check target only inside the task working directory. */
function checkPath(workdir, file) {
  const target = path.resolve(workdir, String(file ?? ''));
  const rel = path.relative(workdir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return target;
}

/**
 * Machine-runnable completion checks (Bunny's done-checks equivalent). They are
 * deliberately small and local: existence, required/forbidden text, headings.
 */
async function runDoneChecks(workdir, checks) {
  const results = [];
  for (const check of checks ?? []) {
    const target = checkPath(workdir, check.file);
    const result = { check, passed: false, detail: '' };
    try {
      if (!target) throw new Error('路径不在任务工作目录内');
      if (check.kind === 'file_exists') {
        const info = await fsp.stat(target);
        result.passed = info.isFile();
        if (!result.passed) result.detail = '不是文件';
      } else {
        const info = await fsp.stat(target);
        if (!info.isFile()) throw new Error('不是文件');
        if (info.size > CHECK_READ_MAX_BYTES) throw new Error('文件超过 2 MB，跳过文本检查');
        const text = await fsp.readFile(target, 'utf8');
        if (check.kind === 'contains') {
          const missing = (check.all ?? []).filter((needle) => !text.includes(needle));
          result.passed = missing.length === 0;
          if (!result.passed) result.detail = `缺少文本：${missing.join('、')}`;
        } else if (check.kind === 'not_contains') {
          const found = (check.any ?? []).filter((needle) => text.includes(needle));
          result.passed = found.length === 0;
          if (!result.passed) result.detail = `出现了不应出现的内容：${found.join('、')}`;
        } else if (check.kind === 'heading') {
          const headings = text.split(/\r?\n/)
            .map((line) => /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1]?.trim())
            .filter(Boolean);
          const missing = (check.all ?? []).filter((needle) => !headings.some((heading) => heading.includes(needle)));
          result.passed = missing.length === 0;
          if (!result.passed) result.detail = `缺少标题：${missing.join('、')}`;
        } else {
          throw new Error('未知检查类型');
        }
      }
    } catch (error) {
      result.passed = false;
      result.detail = String(error?.message ?? error).slice(0, 200);
    }
    results.push(result);
  }
  return results;
}

/** Human-readable marker appended to a feed item that carried pasted images. */
function imagesSuffix(images) {
  if (!Array.isArray(images) || images.length === 0) return '';
  const names = images.map((item) => String(item?.name ?? '').trim() || '图片').join('、');
  return `\n\n[附带图片 ${images.length} 张：${names}]`;
}

function filesSuffix(files) {
  if (!Array.isArray(files) || files.length === 0) return '';
  const names = files.map((item) => String(item?.name ?? '').trim() || '文件').join('、');
  return `\n\n[附带文件 ${files.length} 个：${names}]`;
}

function defaultSettings() {
  return {
    assistantModel: null,
    taskModel: null,
  };
}

function defaultState(defaultWorkspace, maxParallel) {
  return {
    version: 1,
    paused: false,
    maxParallel,
    defaultWorkspace,
    nextTaskId: 1,
    nextFeedId: 1,
    nextSpaceId: 1,
    spaces: {},
    tasks: {},
    feed: [],
    settings: defaultSettings(),
  };
}

function cleanTitle(text) {
  const first = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '未命名事项';
  const plain = first.replace(/^#+\s*/, '').replace(/\s+/g, ' ');
  return plain.length > 52 ? `${plain.slice(0, 51)}…` : plain;
}

function asResult(value) {
  if (value && typeof value === 'object' && typeof value.outcome === 'string') return value;
  return { outcome: 'completed', summary: typeof value === 'string' ? value : '' };
}

export class WhaleCore {
  constructor({ stateDir, defaultWorkspace, adapter, maxParallel = 2, now = () => Date.now(), retryDelayMs = TRANSIENT_RETRY_DELAY_MS, logger = console }) {
    if (!stateDir || !defaultWorkspace) throw new Error('stateDir and defaultWorkspace are required');
    if (!adapter || typeof adapter.run !== 'function') throw new Error('Whale requires a session driver');
    this.stateDir = path.resolve(stateDir);
    this.stateFile = path.join(this.stateDir, 'state.json');
    this.defaultWorkspace = path.resolve(defaultWorkspace);
    this.adapter = adapter;
    this.maxParallel = Math.max(1, Math.min(8, Number.isInteger(maxParallel) ? maxParallel : 2));
    this.retryDelayMs = Number.isInteger(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : TRANSIENT_RETRY_DELAY_MS;
    this.now = now;
    this.logger = logger;
    this.state = defaultState(this.defaultWorkspace, this.maxParallel);
    this.saveChain = Promise.resolve();
    this.disposed = false;
    this.pumping = false;
    this.listeners = new Set();
  }

  init() {
    fs.mkdirSync(this.stateDir, { recursive: true });
    fs.mkdirSync(this.defaultWorkspace, { recursive: true });
    if (!this.stallTimer) {
      this.stallTimer = setInterval(() => { void this.checkStalls(); }, 60_000);
      this.stallTimer.unref?.();
    }
    if (!fs.existsSync(this.stateFile)) {
      this.state = defaultState(this.defaultWorkspace, this.maxParallel);
      this.writeAtomic(JSON.stringify(this.state, null, 2));
      return this;
    }
    try {
      const loaded = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (!loaded || typeof loaded !== 'object' || loaded.version !== 1
        || !loaded.tasks || typeof loaded.tasks !== 'object' || !Array.isArray(loaded.feed)) {
        throw new Error('unsupported state layout');
      }
      this.state = loaded;
      this.state.settings = {
        ...defaultSettings(),
        ...(loaded.settings && typeof loaded.settings === 'object' && !Array.isArray(loaded.settings) ? loaded.settings : {}),
      };
      this.state.paused = Boolean(this.state.paused);
      this.state.maxParallel = this.maxParallel;
      this.state.defaultWorkspace = this.defaultWorkspace;
      this.state.nextTaskId = Number.isFinite(loaded.nextTaskId) ? loaded.nextTaskId : 1;
      this.state.nextFeedId = Number.isFinite(loaded.nextFeedId) ? loaded.nextFeedId : 1;
      this.state.nextSpaceId = Number.isFinite(loaded.nextSpaceId) ? loaded.nextSpaceId : 1;
      this.state.spaces = loaded.spaces && typeof loaded.spaces === 'object' && !Array.isArray(loaded.spaces)
        ? loaded.spaces : {};
      // Persist the normalized fields (new default workspace/config shape)
      // so the file on disk matches what this running instance uses.
      this.writeAtomic(JSON.stringify(this.state, null, 2));
    } catch (error) {
      const backup = `${this.stateFile}.corrupt-${this.now()}`;
      try { fs.renameSync(this.stateFile, backup); } catch {}
      this.logger.warn?.(`[whale] state was unreadable, kept backup at ${backup}: ${error.message}`);
      this.state = defaultState(this.defaultWorkspace, this.maxParallel);
      this.writeAtomic(JSON.stringify(this.state, null, 2));
    }

    // A previous host/plugin lifetime cannot own our waiters anymore. Never leave
    // recovered tasks looking as though they are still being watched.
    let recovered = false;
    for (const task of Object.values(this.state.tasks)) {
      if (task.status === 'starting' || task.status === 'running') {
        task.status = 'failed';
        task.error = 'Whale 在任务执行期间被重载或重启，已停止跟踪。请重试；旧会话仍可能保留在 DSH 中。';
        task.endedAt = this.now();
        task.updatedAt = task.endedAt;
        delete task.cancelRequested;
        this.appendFeed('whale', `任务「${task.title}」在 Whale 重载/重启时尚未结束，未计为完成。`, task.id, 'notice');
        recovered = true;
      }
    }
    // Completion no longer waits for manual acceptance. Migrate tasks left in
    // the old waiting state exactly once; later reloads see them as done.
    let accepted = false;
    for (const task of Object.values(this.state.tasks)) {
      if (task.status !== 'awaiting_acceptance') continue;
      task.status = 'done';
      task.acceptedAt = task.endedAt ?? this.now();
      task.autoAccepted = true;
      task.updatedAt = this.now();
        this.appendFeed('whale', `已标记为完成：${task.title}`, task.id, 'notice');
      accepted = true;
    }
    if (recovered || accepted) this.writeAtomic(JSON.stringify(this.state, null, 2));
    if (!this.state.paused) queueMicrotask(() => { void this.pump(); });
    return this;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.stallTimer) { clearInterval(this.stallTimer); this.stallTimer = undefined; }
    // Tasks own ordinary DSH sessions outside this plugin's dispose scope.
    // Cancel their turns before a reload marks them failed, otherwise a retry
    // could run a second agent against the same files while the old one is
    // still working. Tasks without a session yet observe `disposed` through
    // the driver's isCancelled hook.
    for (const task of Object.values(this.state.tasks)) {
      if ((task.status !== 'starting' && task.status !== 'running') || !task.sessionId) continue;
      try {
        const pending = this.adapter.cancel?.(task.sessionId);
        if (pending && typeof pending.catch === 'function') {
          pending.catch((error) => this.logger.warn?.(`[whale] cancel on dispose failed for ${task.id}: ${error?.message ?? error}`));
        }
      } catch (error) {
        this.logger.warn?.(`[whale] cancel on dispose failed for ${task.id}: ${error?.message ?? error}`);
      }
    }
  }

  writeAtomic(text) {
    const temp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, this.stateFile);
  }

  async save() {
    if (this.disposed) return;
    const text = JSON.stringify(this.state, null, 2);
    const run = this.saveChain.then(async () => {
      if (this.disposed) return;
      const temp = `${this.stateFile}.${process.pid}.${this.now()}.tmp`;
      await fsp.writeFile(temp, text, 'utf8');
      await fsp.rename(temp, this.stateFile);
    });
    this.saveChain = run.catch(() => {});
    return run;
  }

  /**
   * Persist a terminal task state even when Whale is already disposing.
   * Queued writes are ordered on the same chain, so a reload cannot load a
   * stale record for a task that just finished.
   */
  async saveFinal() {
    const text = JSON.stringify(this.state, null, 2);
    const run = this.saveChain.then(async () => {
      const temp = `${this.stateFile}.${process.pid}.${this.now()}.tmp`;
      await fsp.writeFile(temp, text, 'utf8');
      await fsp.rename(temp, this.stateFile);
    });
    this.saveChain = run.catch(() => {});
    return run;
  }

  snapshot() {
    const tasks = Object.values(this.state.tasks)
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .map((task) => structuredClone(task));
    const spaces = Object.values(this.state.spaces)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
      .map((space) => ({
        ...structuredClone(space),
        openTaskCount: Object.values(this.state.tasks).filter((task) =>
          task.spaceId === space.id && ['queued', 'starting', 'running'].includes(task.status)).length,
      }));
    return {
      version: 1,
      paused: this.state.paused,
      maxParallel: this.state.maxParallel,
      defaultWorkspace: this.state.defaultWorkspace,
      settings: structuredClone(this.state.settings),
      tasks,
      spaces,
      feed: structuredClone(this.state.feed),
    };
  }

  appendFeed(role, text, taskId, kind) {
    const max = role === 'whale' ? MAX_SUMMARY : MAX_PROMPT;
    const shown = String(text ?? '').slice(0, max);
    this.state.feed.push({
      id: `F-${this.state.nextFeedId++}`,
      role,
      text: shown,
      at: this.now(),
      ...(taskId ? { taskId } : {}),
      ...(kind ? { kind } : {}),
    });
    if (this.state.feed.length > MAX_FEED) {
      this.state.feed.splice(0, this.state.feed.length - MAX_FEED);
    }
    const item = this.state.feed[this.state.feed.length - 1];
    for (const listener of this.listeners) {
      try { listener(item); } catch (error) { this.logger.warn?.('[whale] feed listener failed:', error); }
    }
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async submit({ text, workdir, prepared, images = [], files = [], verifierOf, verifierBrief } = {}) {
    if (this.disposed) throw new Error('Whale is shutting down');
    if (typeof text !== 'string' || !text.trim()) throw invalid('请先写下要完成的任务。');
    const prompt = text.trim();
    if (prompt.length > MAX_PROMPT) throw invalid(`任务说明太长，请控制在 ${MAX_PROMPT} 个字符以内。`);
    const dirText = typeof workdir === 'string' ? workdir.trim() : '';
    if (dirText.length > 1000) throw invalid('工作目录路径太长。');
    const workdirAbs = dirText ? path.resolve(this.defaultWorkspace, dirText) : this.defaultWorkspace;
    const space = prepared?.space ? await this.ensureSpace(prepared.space, prepared.spaceGoal ?? '') : undefined;
    const live = Object.values(this.state.tasks).filter((task) => ['queued', 'starting', 'running'].includes(task.status));
    if (live.length >= MAX_TASKS) throw invalid('队列中未完成的事项过多，请先处理已有事项。');

    // A resend inside ten minutes is the same request, not a new task: dispatch
    // twice only when the first attempt failed, was cancelled, or the window passed.
    const key = promptKey(prompt, images);
    const duplicate = verifierOf ? undefined : Object.values(this.state.tasks).find((task) => {
      if (!task || ['failed', 'cancelled'].includes(task.status)) return false;
      const createdAt = task.createdAt ?? 0;
      if (this.now() - createdAt > DUPLICATE_WINDOW_MS) return false;
      const original = String(task.prompt ?? '').split('\n\n后续补充：')[0];
      return promptKey(original, task.images) === key;
    });
    if (duplicate) {
      this.appendFeed('whale', `这个需求刚才已派发为 ${duplicate.id}「${duplicate.title}」，没有重复新建。`, duplicate.id, 'notice');
      await this.save();
      return { ...this.snapshot(), duplicateId: duplicate.id };
    }

    const id = `T-${this.state.nextTaskId++}`;
    const at = this.now();
    const task = {
      id,
      title: cleanTitle(prepared?.title ? String(prepared.title) : prompt),
      prompt,
      workdir: workdirAbs,
      status: 'queued',
      createdAt: at,
      updatedAt: at,
      attempts: 0,
      model: this.state.settings.taskModel ? structuredClone(this.state.settings.taskModel) : null,
    };
    if (prepared?.brief) task.brief = String(prepared.brief).slice(0, 12000);
    if (space) task.spaceId = space.id;
    if (Array.isArray(prepared?.acceptance)) {
      task.acceptance = prepared.acceptance.filter((x) => typeof x === 'string').slice(0, 6).map((x) => x.slice(0, 500));
    }
    if (Array.isArray(prepared?.checks) && prepared.checks.length) {
      task.checks = prepared.checks
        .filter((check) => check && CHECK_KINDS.has(check.kind) && typeof check.file === 'string' && check.file.trim())
        .slice(0, 6)
        .map((check) => ({
          kind: check.kind,
          file: check.file.trim().slice(0, 300),
          ...(Array.isArray(check.all) ? { all: check.all.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 200)) } : {}),
          ...(Array.isArray(check.any) ? { any: check.any.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 200)) } : {}),
        }));
    }
    if (Array.isArray(images) && images.length) task.images = structuredClone(images);
    if (Array.isArray(files) && files.length) task.files = structuredClone(files);
    if (verifierOf) {
      task.verifierOf = verifierOf;
      if (verifierBrief) task.verifierBrief = String(verifierBrief).slice(0, 12000);
    }
    if (prepared?.verify) task.verify = true;
    this.state.tasks[id] = task;
    if (space) {
      task.space = {
        id: space.id, name: space.name, goal: space.goal,
        context: await this.readSpaceContext(space.id, 2000),
      };
    }
    const queued = Object.values(this.state.tasks).filter((item) => item.status === 'queued');
    const waiting = this.state.paused || this.activeCount() >= this.state.maxParallel;
    const queuePosition = waiting ? queued.length : undefined;
    if (!verifierOf) this.appendFeed('user', prompt + imagesSuffix(images) + filesSuffix(files), id, 'request');
    if (prepared?.warning) {
      this.appendFeed('whale', `Whale 助手未能完成执行简报，已按原始需求派发：${String(prepared.warning).slice(0, 500)}`, id, 'notice');
    }
    await this.save();
    void this.pump();
    return { ...this.snapshot(), submittedId: id, ...(queuePosition ? { queuePosition } : {}) };
  }

  async saveSettings({ assistantModel, taskModel } = {}) {
    const previous = this.state.settings;
    this.state.settings = {
      assistantModel: assistantModel === undefined ? previous.assistantModel : assistantModel,
      taskModel: taskModel === undefined ? previous.taskModel : taskModel,
    };
    try {
      await this.save();
    } catch (error) {
      this.state.settings = previous;
      throw error;
    }
    return this.snapshot();
  }

  spaceDir(id) {
    return path.join(this.stateDir, 'spaces', String(id));
  }

  memoryDir() {
    return path.join(this.stateDir, 'memory');
  }

  memoryFile() {
    return path.join(this.memoryDir(), 'MEMORY.md');
  }

  dailyMemoryFile(date = new Date()) {
    const year = String(date.getFullYear());
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return path.join(this.memoryDir(), 'daily', year, month, `${day}.md`);
  }

  /** Confirmed long-term memory plus today's notes, bounded for prompt injection. */
  async readMemoryBrief(maxChars = 2000) {
    const longTerm = await fsp.readFile(this.memoryFile(), 'utf8').catch(() => '');
    const daily = await fsp.readFile(this.dailyMemoryFile(), 'utf8').catch(() => '');
    const parts = [];
    if (longTerm.trim()) parts.push(`长期记忆：\n${longTerm.trim()}`);
    if (daily.trim()) parts.push(`今日记录：\n${daily.trim()}`);
    const text = parts.join('\n\n');
    if (!text) return '';
    return text.length > maxChars ? `…（较早内容已省略）…\n${text.slice(text.length - maxChars)}` : text;
  }

  /** Append one memory line; `durable` also promotes it into MEMORY.md. */
  async appendMemory(text, { durable = false } = {}) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!clean) throw invalid('要记住的内容不能为空。');
    const now = new Date(this.now());
    const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dailyFile = this.dailyMemoryFile(now);
    await fsp.mkdir(path.dirname(dailyFile), { recursive: true });
    const daily = await fsp.readFile(dailyFile, 'utf8').catch(() => '');
    await fsp.writeFile(dailyFile, `${daily.replace(/\s+$/u, '')}${daily ? '\n' : ''}- ${stamp} ${clean}\n`, 'utf8');
    if (durable) {
      await fsp.mkdir(this.memoryDir(), { recursive: true });
      const memory = await fsp.readFile(this.memoryFile(), 'utf8').catch(() => '');
      const date = now.toISOString().slice(0, 10);
      const next = `${memory.replace(/\s+$/u, '')}${memory ? '\n' : ''}- ${date} ${clean}\n`;
      await fsp.writeFile(this.memoryFile(), next.length > 12000 ? next.slice(-11000) : next, 'utf8');
    }
    this.appendFeed('whale', durable ? `已记住（长期）：${clean}` : `已记录：${clean}`, undefined, 'notice');
    await this.save();
    return this.snapshot();
  }

  spaceContextFile(id) {
    return path.join(this.spaceDir(id), 'context.md');
  }

  /** Read one space brief; missing files read as an empty brief. */
  async readSpaceContext(id, maxChars = 4000) {
    const text = await fsp.readFile(this.spaceContextFile(id), 'utf8').catch(() => '');
    return text.slice(0, maxChars);
  }

  async writeSpaceContext(id, text) {
    await fsp.mkdir(this.spaceDir(id), { recursive: true });
    const file = this.spaceContextFile(id);
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(temp, text, 'utf8');
    await fsp.rename(temp, file);
  }

  /** Find a space by name (case-insensitive), creating it with a fresh brief when absent. */
  async ensureSpace(name, goal = '') {
    const cleanName = String(name ?? '').trim().slice(0, 60);
    if (!cleanName) throw invalid('事项名称不能为空。');
    const existing = Object.values(this.state.spaces)
      .find((space) => space.name.toLowerCase() === cleanName.toLowerCase());
    if (existing) return existing;
    const at = this.now();
    const id = `S-${this.state.nextSpaceId++}`;
    const space = {
      id, name: cleanName,
      goal: String(goal ?? '').trim().slice(0, 1000),
      createdAt: at, updatedAt: at,
    };
    this.state.spaces[id] = space;
    await this.writeSpaceContext(id, `# ${cleanName}\n\n${space.goal ? `目标：${space.goal}\n\n` : ''}`);
    return space;
  }

  async createSpace(name, goal = '') {
    const space = await this.ensureSpace(name, goal);
    this.appendFeed('whale', `已创建事项 ${space.id}「${space.name}」。`, undefined, 'notice');
    await this.save();
    return this.snapshot();
  }

  async setSpaceGoal(id, goal) {
    const space = this.state.spaces[String(id ?? '').trim()];
    if (!space) throw invalid('找不到这个事项。');
    space.goal = String(goal ?? '').trim().slice(0, 1000);
    space.updatedAt = this.now();
    const brief = await this.readSpaceContext(space.id);
    const header = `# ${space.name}\n\n${space.goal ? `目标：${space.goal}\n\n` : ''}`;
    const body = brief.replace(/^# .*\n(?:目标：.*\n)?\n?/, '');
    await this.writeSpaceContext(space.id, `${header}${body}`);
    await this.save();
    return this.snapshot();
  }

  /** Append one completion note to the space brief so later tasks inherit its history. */
  async appendSpaceNote(id, text) {
    const space = this.state.spaces[id];
    if (!space) return;
    const brief = await this.readSpaceContext(space.id);
    const note = String(text ?? '').trim();
    if (!note) return;
    const next = `${brief.replace(/\s+$/u, '')}\n${note.startsWith('- ') ? '' : '- '}${note}\n`;
    if (next.length > 12000) {
      await this.writeSpaceContext(space.id, `# ${space.name}\n\n${next.slice(-11000)}`);
    } else {
      await this.writeSpaceContext(space.id, next);
    }
    space.updatedAt = this.now();
  }

  activeCount() {
    return Object.values(this.state.tasks).filter((task) => task.status === 'starting' || task.status === 'running').length;
  }

  /** Tell the user once per window when a running task has shown no state change for 30 minutes. */
  async checkStalls() {
    if (this.disposed) return;
    const now = this.now();
    let changed = false;
    for (const task of Object.values(this.state.tasks)) {
      if (task.status !== 'running' && task.status !== 'starting') continue;
      const since = task.startedAt ?? task.updatedAt ?? task.createdAt ?? now;
      const minutes = Math.round((now - since) / 60_000);
      if (now - since < STALL_AFTER_MS) continue;
      if (now - (task.stallNotifiedAt ?? 0) < STALL_AFTER_MS) continue;
      task.stallNotifiedAt = now;
      task.stalled = true;
      changed = true;
      this.appendFeed('whale', `任务「${task.title}」已运行约 ${minutes} 分钟没有新的状态变化，可能卡住了。用 /tail ${task.id} 看最近进展，或用 /cancel ${task.id} 取消。`, task.id, 'notice');
    }
    if (!changed) return;
    try { await this.saveFinal(); } catch (error) { this.logger.warn?.('[whale] stall save failed:', error?.message ?? error); }
  }

  async pump() {
    if (this.disposed || this.pumping) return;
    this.pumping = true;
    try {
      let changed = false;
      while (!this.disposed && !this.state.paused && this.activeCount() < this.state.maxParallel) {
        const next = Object.values(this.state.tasks)
          .filter((task) => task.status === 'queued' && (task.availableAt ?? 0) <= this.now())
          .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0];
        if (!next) break;
        next.status = 'starting';
        next.updatedAt = this.now();
        changed = true;
        void this.runTask(next.id);
      }
      if (changed) await this.save();
    } catch (error) {
      this.logger.error?.('[whale] pump failed:', error);
    } finally {
      this.pumping = false;
    }
  }

  async runTask(id) {
    const task = this.state.tasks[id];
    if (!task || task.status !== 'starting') return;
    try {
      if (task.cancelRequested) {
        this.markCancelled(task);
        return;
      }
      if (!task.workdir) throw new Error('任务缺少工作目录');
      const followUp = task.sessionId && task.pendingFollowUp ? task.pendingFollowUp : null;
      delete task.pendingFollowUp;
      const hooks = {
        onSession: async (sessionId) => {
          if (!sessionId || typeof sessionId !== 'string') throw new Error('执行器没有返回会话 ID');
          task.sessionId = sessionId;
          if (!task.cancelRequested) {
            task.status = 'running';
            task.startedAt = this.now();
            task.updatedAt = task.startedAt;
          } else {
            task.updatedAt = this.now();
          }
          await this.save();
        },
        isCancelled: () => task.cancelRequested === true || this.disposed,
      };
      let result;
      if (followUp) {
        if (typeof this.adapter.continue !== 'function') throw new Error('执行器不支持继续已有任务');
        result = asResult(await this.adapter.continue(task, followUp, hooks));
      } else {
        await fsp.mkdir(task.workdir, { recursive: true });
        result = asResult(await this.adapter.run(task, hooks));
      }
      const at = this.now();
      if (result.outcome === 'completed') {
        // A cancel click can race with the final turn. The Agent may have
        // finished before cancellation reached it; keep the real result
        // visible instead of claiming it was stopped.
        const summary = String(result.summary ?? '').trim().slice(0, MAX_SUMMARY);
        if (!summary) throw new Error('执行会话已结束，但没有返回可阅读的结果。');
        if (task.verifierOf) {
          await this.finishVerification(task, summary, at);
          return;
        }
        if (task.checks?.length) {
          task.checkResults = await runDoneChecks(task.workdir, task.checks);
          const failed = task.checkResults.filter((item) => !item.passed);
          if (failed.length) {
            task.summary = summary;
            const detail = failed.map((item) => `${item.check.file}（${item.check.kind}）${item.detail || '未通过'}`).join('；');
            throw new Error(`完成检查未通过：${detail}`);
          }
        }
        if (task.verify) {
          await this.enterReview(task, summary, at);
          return;
        }
        const lateCancel = task.cancelRequested === true;
        task.status = 'done';
        task.summary = summary;
        if (Array.isArray(result.deliverables) && result.deliverables.length) {
          task.deliverables = result.deliverables
            .filter((item) => item && typeof item.path === 'string')
            .slice(0, 20)
            .map((item) => ({ path: path.resolve(task.workdir, item.path), description: String(item.description ?? '').slice(0, 200) }));
        }
        task.acceptedAt = at;
        task.autoAccepted = true;
        task.error = undefined;
        task.endedAt = at;
        task.updatedAt = at;
        delete task.cancelRequested;
        delete task.stalled;
        delete task.stallNotifiedAt;
        if (lateCancel) {
          this.appendFeed('whale', `取消请求到达时「${task.title}」已执行完成，结果已保留。`, task.id, 'notice');
        }
        const delivered = task.deliverables?.length
          ? `\n\n交付物：\n${task.deliverables.map((item) => `- ${item.path}`).join('\n')}`
          : '';
        const sessionLine = task.sessionId ? `\n\n会话：${task.sessionId}` : '';
        this.appendFeed('whale', `「${task.title}」已完成。\n\n${summary}${delivered}${sessionLine}`, task.id, 'result');
        if (task.spaceId) {
          const when = new Date(at).toISOString().slice(0, 10);
          await this.appendSpaceNote(task.spaceId, `- ${when} ${task.id}「${task.title}」完成：${summary.replace(/\s+/g, ' ').slice(0, 300)}`).catch((error) => {
            this.logger.warn?.('[whale] could not append space note:', error?.message ?? error);
          });
        }
      } else if (task.cancelRequested || result.outcome === 'aborted') {
        this.markCancelled(task, at);
      } else {
        throw new Error(String(result.error || result.summary || '执行器没有成功完成该任务'));
      }
    } catch (error) {
      const at = this.now();
      if (task.cancelRequested) {
        this.markCancelled(task, at);
      } else if (isTransientFailure(error) && (task.autoRetryCount ?? 0) < 1) {
        // One automatic retry for a transient failure (429/network/timeout).
        // The task returns to the queue after a short delay instead of
        // surfacing a failure the user cannot act on from a phone.
        task.autoRetryCount = (task.autoRetryCount ?? 0) + 1;
        task.status = 'queued';
        task.availableAt = at + this.retryDelayMs;
        task.error = undefined;
        task.updatedAt = at;
        const reason = String(error?.message ?? error).slice(0, 200);
        this.appendFeed('whale', `任务「${task.title}」遇到临时错误（${reason}），已安排在 30 秒后自动重试一次。`, task.id, 'retry');
        this.logger.warn?.(`[whale] task ${task.id} transient failure, retrying once: ${reason}`);
        const timer = setTimeout(() => { if (!this.disposed) void this.pump(); }, this.retryDelayMs + 50);
        timer.unref?.();
      } else {
        task.status = 'failed';
        task.error = String(error?.message ? error.message : error).slice(0, 2000);
        this.appendFeed('whale', `任务「${task.title}」未能完成：${task.error}`, task.id, 'error');
      }
      if (task.status !== 'queued') {
        task.endedAt = at;
        task.updatedAt = at;
        delete task.stalled;
        if (!task.cancelRequested) this.logger.warn?.(`[whale] task ${task.id} failed: ${task.error}`);
      }
    } finally {
      // A reload can land between the final turn and this write; dropping the
      // terminal state here would make the task look unfinished on restart.
      try { await this.saveFinal(); } catch (error) { this.logger.error?.('[whale] final save failed:', error); }
      if (!this.disposed) void this.pump();
    }
  }

  findTask(id) {
    const task = this.state.tasks[id];
    if (!task) throw invalid('找不到这个事项。');
    return task;
  }

  /** Gate a finished task on an independent review session before marking it done. */
  async enterReview(task, summary, at) {
    task.status = 'reviewing';
    task.reviewSummary = summary;
    task.reviewedAt = at;
    task.updatedAt = at;
    delete task.verifierTaskId;
    const deliverables = task.deliverables?.length
      ? `\n交付物：\n${task.deliverables.map((item) => `- ${item.path}`).join('\n')}`
      : '';
    const acceptance = task.acceptance?.length
      ? `\n验收要点：\n${task.acceptance.map((item) => `- ${item}`).join('\n')}`
      : '';
    const brief = [
      `原任务：${task.id}「${task.title}」`,
      `工作目录：${task.workdir}`,
      `原任务摘要：\n${summary.slice(0, 4000)}`,
      deliverables,
      acceptance,
      '',
      '请独立复核：实际读取/运行交付物，核对它是否满足原任务要求与验收要点；不要采信摘要里的自述。',
      '最后只输出复核结论，格式必须是一行 `VERDICT: PASS` 或 `VERDICT: FAIL`，随后可写理由与证据。',
    ].filter(Boolean).join('\n');
    const snapshot = await this.submit({
      text: `独立复核 ${task.id}「${task.title}」`,
      workdir: task.workdir,
      verifierOf: task.id,
      verifierBrief: brief,
      prepared: { title: `复核 ${task.title}` },
    });
    task.verifierTaskId = snapshot.submittedId;
    task.updatedAt = at;
    this.appendFeed('whale', `「${task.title}」交付完成，已交给独立复核会话审阅；通过后才标记完成。`, task.id, 'notice');
    await this.save();
  }

  /** Settle the parent task from an independent reviewer's verdict. */
  async finishVerification(verifier, summary, at) {
    const parent = verifier.verifierOf ? this.state.tasks[verifier.verifierOf] : undefined;
    verifier.status = 'done';
    verifier.summary = summary;
    verifier.endedAt = at;
    verifier.updatedAt = at;
    verifier.autoAccepted = true;
    verifier.acceptedAt = at;
    delete verifier.verifierOf;
    if (!parent) {
      this.appendFeed('whale', `复核会话 ${verifier.id} 完成，但原任务已不存在。`, verifier.id, 'notice');
      return;
    }
    const pass = /VERDICT:\s*PASS/i.test(summary);
    const fail = /VERDICT:\s*FAIL/i.test(summary);
    if (pass) {
      parent.status = 'done';
      parent.summary = parent.reviewSummary ?? summary;
      parent.reviewVerdict = 'pass';
      parent.reviewNote = summary.slice(0, 2000);
      parent.acceptedAt = at;
      parent.autoAccepted = true;
      parent.error = undefined;
      parent.endedAt = at;
      parent.updatedAt = at;
      delete parent.stalled;
      delete parent.stallNotifiedAt;
      const delivered = parent.deliverables?.length
        ? `\n\n交付物：\n${parent.deliverables.map((item) => `- ${item.path}`).join('\n')}`
        : '';
      const sessionLine = parent.sessionId ? `\n\n会话：${parent.sessionId}` : '';
      this.appendFeed('whale', `「${parent.title}」已完成（独立复核通过）。\n\n${parent.summary}${delivered}${sessionLine}`, parent.id, 'result');
      if (parent.spaceId) {
        const when = new Date(at).toISOString().slice(0, 10);
        await this.appendSpaceNote(parent.spaceId, `- ${when} ${parent.id}「${parent.title}」完成（复核通过）：${parent.summary.replace(/\s+/g, ' ').slice(0, 300)}`).catch(() => {});
      }
    } else {
      parent.status = 'failed';
      parent.reviewVerdict = fail ? 'fail' : 'unknown';
      parent.reviewNote = summary.slice(0, 2000);
      parent.error = fail
        ? `独立复核未通过：${summary.replace(/\s+/g, ' ').slice(0, 1000)}`
        : '独立复核没有给出 PASS/FAIL 结论，按未通过处理。';
      parent.endedAt = at;
      parent.updatedAt = at;
      delete parent.stalled;
      delete parent.stallNotifiedAt;
      this.appendFeed('whale', `任务「${parent.title}」未能完成：${parent.error}`, parent.id, 'error');
    }
    delete parent.reviewSummary;
  }

  markCancelled(task, at = this.now(), text = `任务「${task.title}」已取消。`) {
    if (task.status === 'cancelled' && !task.cancelRequested) return;
    task.status = 'cancelled';
    task.error = undefined;
    task.endedAt = at;
    task.updatedAt = at;
    delete task.cancelRequested;
    delete task.pendingFollowUp;
    delete task.stalled;
    delete task.stallNotifiedAt;
    this.appendFeed('whale', text, task.id, 'notice');
  }

  async continueTask(id, { text, prepared, images = [], files = [] } = {}) {
    if (this.disposed) throw new Error('Whale is shutting down');
    const task = this.findTask(id);
    if (task.status === 'cancelled') throw invalid('这个事项已取消，不能继续。');
    if (task.status === 'running' || task.status === 'starting') {
      throw invalid('这个事项正在执行，暂时不能追加要求，请等它完成。');
    }
    if (typeof text !== 'string' || !text.trim()) throw invalid('请先写下要补充的要求。');
    const prompt = text.trim();
    if (prompt.length > MAX_PROMPT) throw invalid(`补充要求太长，请控制在 ${MAX_PROMPT} 个字符以内。`);
    const at = this.now();
    const brief = prepared?.brief ? String(prepared.brief).slice(0, 12000) : '';
    const combinedTaskPrompt = `${task.prompt}\n\n后续补充：\n${prompt}`;
    if (combinedTaskPrompt.length > MAX_PROMPT) throw invalid(`任务说明与补充要求合计太长，请拆分为更短的补充后再试。`);
    task.prompt = combinedTaskPrompt;
    if (brief) task.brief = [task.brief, brief].filter(Boolean).join('\n\n').slice(0, 12000);
    if (task.status === 'queued') {
      if (task.sessionId && task.pendingFollowUp) {
        const combined = `${task.pendingFollowUp.text}\n\n${prompt}`;
        if (combined.length > MAX_PROMPT) throw invalid(`补充要求太长，请控制在 ${MAX_PROMPT} 个字符以内。`);
        task.pendingFollowUp = {
          ...task.pendingFollowUp,
          text: combined,
          ...(brief ? { brief: [task.pendingFollowUp.brief, brief].filter(Boolean).join('\n\n').slice(0, 12000) } : {}),
          ...(images.length ? { images: [...(task.pendingFollowUp.images ?? []), ...images] } : {}),
          ...(files.length ? { files: [...(task.pendingFollowUp.files ?? []), ...files] } : {}),
        };
      }
      task.updatedAt = at;
      this.appendFeed('user', prompt + imagesSuffix(images) + filesSuffix(files), task.id, 'followup');
      await this.save();
      return { ...this.snapshot(), continuedId: task.id };
    }
    if (task.sessionId) {
      task.pendingFollowUp = {
        text: prompt, at,
        ...(brief ? { brief } : {}),
        ...(images.length ? { images } : {}),
        ...(files.length ? { files } : {}),
      };
    }
    task.status = 'queued';
    task.updatedAt = at;
    delete task.error;
    delete task.summary;
    delete task.acceptedAt;
    delete task.endedAt;
    delete task.cancelRequested;
    delete task.stalled;
    delete task.stallNotifiedAt;
    delete task.availableAt;
    delete task.autoRetryCount;
    delete task.checkResults;
    delete task.reviewSummary;
    delete task.reviewVerdict;
    delete task.reviewNote;
    delete task.verifierTaskId;
    this.appendFeed('user', prompt + imagesSuffix(images) + filesSuffix(files), task.id, 'followup');
    await this.save();
    void this.pump();
    return { ...this.snapshot(), continuedId: task.id };
  }

  async pause() {
    this.state.paused = true;
    await this.save();
    return this.snapshot();
  }

  async resume() {
    this.state.paused = false;
    await this.save();
    void this.pump();
    return this.snapshot();
  }

  async cancelTask(id) {
    const task = this.findTask(id);
    if (!['queued', 'starting', 'running', 'awaiting_acceptance', 'reviewing'].includes(task.status)) {
      throw invalid('这个状态的任务不能取消。');
    }
    const at = this.now();
    if (task.status === 'reviewing') {
      const verifier = task.verifierTaskId ? this.state.tasks[task.verifierTaskId] : undefined;
      if (verifier && ['queued', 'starting', 'running'].includes(verifier.status)) {
        verifier.cancelRequested = true;
        if (verifier.status === 'running') {
          try { await this.adapter.cancel(verifier.sessionId); } catch {}
        } else {
          this.markCancelled(verifier, at, `复核任务 ${verifier.id} 已随原任务取消。`);
        }
      }
      task.status = 'cancelled';
      task.error = undefined;
      task.endedAt = at;
      task.updatedAt = at;
      delete task.cancelRequested;
      delete task.reviewSummary;
      delete task.verifierTaskId;
      delete task.pendingFollowUp;
      delete task.stalled;
      delete task.stallNotifiedAt;
      this.appendFeed('whale', `任务「${task.title}」已取消（含其复核任务）。`, task.id, 'notice');
      await this.save();
      return this.snapshot();
    }
    if (task.status === 'running' || task.status === 'starting') {
      task.cancelRequested = true;
      task.updatedAt = at;
      // Let the driver settle after its last `isCancelled` check. Its own
      // cancellation is the one that can interrupt an admitted prompt; this
      // avoids a second idle `cancel` racing before the prompt exists.
      try {
        await this.adapter.cancel(task.sessionId);
      } catch (error) {
        delete task.cancelRequested;
        throw new Error(`取消失败：${error?.message ? error.message : error}`);
      }
    } else {
      this.markCancelled(task, at);
    }
    await this.save();
    return this.snapshot();
  }

  async retryTask(id) {
    const task = this.findTask(id);
    if (!['failed', 'cancelled'].includes(task.status)) throw invalid('只有失败或已取消的任务可以重试。');
    const at = this.now();
    if (Object.values(this.state.tasks).filter((item) => ['queued', 'starting', 'running'].includes(item.status)).length >= MAX_TASKS) {
      throw invalid('队列中未完成的事项过多，请先处理已有事项。');
    }
    task.status = 'queued';
    task.attempts = (task.attempts ?? 0) + 1;
    delete task.sessionId;
    delete task.summary;
    delete task.error;
    delete task.startedAt;
    delete task.endedAt;
    delete task.cancelRequested;
    delete task.pendingFollowUp;
    delete task.stalled;
    delete task.stallNotifiedAt;
    delete task.availableAt;
    delete task.autoRetryCount;
    delete task.checkResults;
    delete task.reviewSummary;
    delete task.reviewVerdict;
    delete task.reviewNote;
    delete task.verifierTaskId;
    task.updatedAt = at;
    this.appendFeed('whale', `已重新排队：${task.title}`, task.id, 'notice');
    await this.save();
    void this.pump();
    return this.snapshot();
  }

  async acceptTask(id) {
    const task = this.findTask(id);
    if (task.status !== 'awaiting_acceptance') throw invalid('只有等待验收的任务可以通过验收。');
    const at = this.now();
    task.status = 'done';
    task.acceptedAt = at;
    task.updatedAt = at;
    this.appendFeed('whale', `已验收通过：${task.title}`, task.id, 'notice');
    await this.save();
    return this.snapshot();
  }
}
