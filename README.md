# Whale

**Whale — DSH 的 AI 任务管家与智能顾问。**<br>
**Whale — AI Task Manager & Advisor for DSH.**

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

DeepSeek Harness（DSH）插件。仓库：<https://github.com/mizhu7777/dsh-whale>。

## 项目定位

Whale 是一个面向 DeepSeek Harness（DSH）的个人 AI 工作管家插件。它借鉴了 MiniMax Code 中 Bunny 和 Advisor 的工作理念，并针对 DSH 原生会话和插件体系进行了独立实现。

Whale 将两种能力整合在一个插件中：

- **Bunny-inspired Task Manager**：通过统一入口接收需求，将任务派发到独立的 DSH 原生会话，并使用持久化队列管理执行过程。
- **Advisor-inspired AI Advisor**：为 DSH 对话提供独立顾问模型，支持主模型按需咨询和定期审阅。

Whale 的目标是让 DSH 用户无需离开现有工作环境，就可以完成任务分发、后台执行、进度跟踪、远程协作和独立模型审阅。

> **独立开发声明**：Whale 不是 MiniMax 官方插件，也不是 MiniMax Code 的官方移植，与 MiniMax 不存在官方授权、合作或代码继承关系。设计灵感来源为 MiniMax Code 的 [Bunny](https://code.minimax.cn/docs/bunny/overview) 与 [Advisor](https://code.minimax.cn/docs/code/agents/advisor)；Bunny 的开源实现也作为任务队列、执行分层与顾问模式的参考。见[详细说明](docs/DETAIL.md)。

当前版本为 `0.2.18`（界面标记为 MVP）。

## 功能总览

### A. Whale Task Manager

- **统一任务入口**：左侧栏 **Whale** 打开主面板和事项列表；绑定后也可从 QQ 私聊提交。页面输入框可在提交时填写执行目录、按 `Ctrl + Enter` 派发。
- **截图随任务附带**：输入框支持直接粘贴或拖入截图/图片（PNG、JPEG、WebP、GIF，单张不超过 10 MB，一次最多 4 张）。图片先上传到本机 `stateDir/uploads/`，派发时作为 DSH 的**图片附件**随执行提示交给执行会话（助手分类时也会看到图片）；执行模型不支持图片输入时会自动降级为把原文件路径写入提示，不会阻断任务。
- **新任务与已有任务识别**：Whale 助手会收到本次消息和已有事项摘要（最多最近 12 个未取消事项的标题、状态、原始需求前 300 字符、最近结果前 600 字符），据此返回三种动作之一：新建任务（dispatch）、续做已有事项（continue）或直接回复（reply）。这是模型语义判断，不是关键词或哈希级的确定性去重。
- **执行简报**：对新任务，助手生成标题、自包含的执行简报和 0–4 条验收要点（也会尝试识别用户明确提到的目录）；验收要点随执行提示交给执行会话，仅作提示，**Whale 不会据此自动判断质量**。助手分类失败时会回退为按原始需求直接派发，并在消息流里给出提示。
- **事项分组与 context.md**：助手可以给任务归属一个「事项」（Space，如“项目 Alpha”）；每个事项有名称、目标和一个 `stateDir/spaces/<id>/context.md` 简报。任务派发时简报会附在提示里，任务完成后自动追加一条「T-x 标题 完成：摘要」记录，后续同事项任务能继承历史结论。QQ 可用 `/spaces` 查看、`/space new 名称 | 目标` 新建、`/space goal S-1 | 新目标` 改目标。
- **长期记忆**：`stateDir/memory/MEMORY.md` 保存用户确认过的偏好与结论，`daily/YYYY/MM/DD.md` 保存当日记录；两者都会按需注入助手分类和任务提示（与本条消息冲突时以本条消息为准）。QQ 可用 `/memory` 查看、`/remember 内容` 记住一条；任务会话里可用只读/追加的 `whale_memory` 工具。不会自动抓取临时进度或猜测。
- **独立复核任务（可选）**：助手可把需要验收的交付标记为 `verify`；原任务执行完后先进入「独立复核中」，由一个新的 DSH 会话实际读取/运行交付物，只回 `VERDICT: PASS` 或 `VERDICT: FAIL`。PASS 才把原任务标为完成并保留复核结论；FAIL 则把原任务标为失败、附上复核理由，可重试。取消原任务会同时取消它的复核任务。
- **机器可跑的完成检查（可选）**：助手在交付物能确定时可附最多 6 条 `checks`（`file_exists` / `contains` / `not_contains` / `heading`，路径相对任务工作目录）。任务结束时运行时**不调用模型**直接执行这些检查；任何一条不通过就把任务标为失败并说明哪条检查、哪个文件、缺什么，而不是标成已完成。没有写 `checks` 的任务行为不变。
- **独立 DSH 原生会话派发**：新任务通过 DSH `sessionController` 创建独立原生会话，标题为 `Whale · <标题>`，出现在 DSH 会话列表；权限审批仍在该原生会话中由 DSH 处理，Whale 不绕过。
- **项目识别（工作区地图）**：助手分类时除了最近 12 个未取消事项，还会拿到每个事项的**工作目录**和**更新时间**，以及当前 DSH 已注册工作区的「标题 + 绝对路径」。因此「接着 1110-agent 那个项目改一下」「继续上次那个商汤的活」能匹配到已有事项或工作区，判为续做或填对执行目录，而不是盲目新建到默认工作区。
- **历史会话只读检索**：任务会话里可以用 `whale_history` 工具（`list` / `search` / `read`）查看**当前工作目录**以前 DSH 会话的文字记录，用户说「接着之前那个项目」时任务可以自己把旧上下文读回来。它只读、不修改会话，且拒绝跨目录读取（别的项目的聊天读不到）。
- **持久化任务队列**：队列和状态保存在 `state.json`。默认最多并行 `2` 项（可按配置调整为 1–8）。支持暂停/继续队列、取消、重试。暂停状态会持久化，重启后仍保持暂停，直到点击「继续队列」。
- **多任务并行**：最多 `maxParallel` 个处于 `starting` / `running` 的 Whale 任务同时执行；其余任务按创建时间排队。未指定执行目录的任务共用默认工作区，磁盘文件共享，见[明确边界](#明确边界)。
- **任务状态和执行进度管理**：状态为 `queued`（排队中）、`starting`（启动中）、`running`（执行中）、`done`（已完成）、`failed`（失败）或 `cancelled`（已取消）。面板展示进行中、待处理和失败计数，卡片显示目录、关联会话 ID 的短前缀以及更新时间。
- **同一事项续做**：当助手判定新消息属于同一工作的补充、纠正或要求返工时，会并入原事项并复用原执行会话（若原任务已有会话）；不会新建第二条事项。原事项仍在执行中时，助手会提示等待，不会中途追加或并发启动第二次。
- **失败处理和重试**：执行会话出错、返回非正常结束或没有可阅读的文本报告时，任务标为失败并显示错误原因；已取消事项也保留记录。失败或已取消的事项可以点「重试」：重新排队、尝试次数加 1，并为这次尝试新建执行会话（不自动重试）。
- **重复请求与排队**：10 分钟内重复提交同一需求（文字与图片都相同）会复用原任务并在消息流提示，不会重复新建；任务进入等待队列时会显示排队位置。
- **临时错误自动重试一次**：429、限流、网络/超时这类临时失败会先自动重试一次（约 30 秒后），仍失败才标记为失败并在 QQ 侧给出可操作提示。
- **停滞提醒**：任务运行约 30 分钟没有任何状态变化时，会发一条「可能卡住了」的提醒，并给出 `/tail` / `/cancel` 用法；不会自动杀掉任务。
- **任务结果汇报（口语化、默认简短）**：任务正常结束时，**执行完成后自动标记为已完成**，并保存执行会话最后返回的文本；面板与 QQ 只加一句「已完成」前缀，其余原样展示。执行提示要求它像同事口头汇报一样用 2–4 段自然语言说明做了什么、结果、文件路径和注意事项，**默认不写标题、表格或长清单**；需要结构化长报告时，请在需求里明确说。执行会话通过 `present`/交付物事件声明的文件会被记录并在结果里列出路径。**完成状态只表示执行会话正常结束并返回了文本，不代表 Whale 已对代码质量、业务正确性或最终交付结果做过独立验证。** 如果模型服务拒绝了请求、而 DSH 把错误文本当成了助手回复（例如「请求参数有误」且本次用量为 0），Whale 会把任务标为**失败**并给出可操作提示，不会当成完成。
- **QQ 远程协作**：在设置里用手机 QQ 扫码创建并绑定 Whale 专用机器人；绑定后仅绑定者本人私聊可以发送指令。支持直接发需求、`/help` 或 `帮助`、`/status` 或 `进度`、`/tasks` 或 `/list`（列出最近事项及目录）、`/continue T-3 补充要求`（**不经过助手模型**，直接把要求并入已有事项并复用原执行会话）、`/tail T-3`（查看任务最近进展）、`/cancel T-3`（取消，`/stop` 同义）、`/retry T-3`（重新排队）、`/pause` 与 `/resume`（暂停/继续队列）。**任务里请求权限时**，Whale 会把工具名和原因发到 QQ，回复 `/allow 编号` 或 `/deny 编号`；**任务问你一个问题（单选）时**，回复 `/answer 编号 选项号`。3 分钟未回复、或问题为多选/无选项时自动回落到 DSH 原生审批/回答，不会静默拒绝。任务结果/失败会主动回传；失败只回可操作提示，不回传原始内部错误。也可以**直接发图片**（PNG/JPEG/GIF/WebP，单张 ≤10 MB，最多 4 张）、**文件或语音**（单个 ≤20 MB，最多 4 个，可带一句文字说明）：图片下载到 `stateDir/uploads/` 并作为图片附件派发；文件与语音存到 `stateDir/uploads/files/`，路径写进任务提示交给执行会话读取（语音文件需任务自行转写；QQ 语音可能不在部分平台下发）。下载失败会自动重试一次。QQ 发来的任务与网页任务进入同一队列、同一事项列表。出站消息会把 Markdown 转成纯文本、按段落切分、失败重试一次并限速发送。
- **文件回传送达同一个 QQ 私聊**：任务可调用 `whale_send_file`，把生成的截图、图片或文件通过**Whale 自己绑定的机器人**发到绑定者私聊。它与 DSH「QQ 机器人」插件里绑定的机器人是两个不同 AppID 的机器人；Whale 不会借用另一个机器人的发送通道。

> 说明：续做保留原任务 ID。原任务已有 `sessionId` 时，后续要求会发回该 DSH 执行会话；若原会话已被删除或无法恢复，继续操作会失败并显示原因，不会静默改用另一会话。原任务还没有会话时（例如在创建会话前就失败），补充需求会合并进原任务并重新排队。已取消事项不能经续做合并，可在卡片点「重试」或用新消息重新提交。同一事项一次只运行一个执行过程。

### B. Whale Advisor

- **按会话启用**：在 DSH 对话的模型选择菜单中打开 **Whale 顾问**，可选「关闭」「主模型按需调用」「定期审阅」。默认关闭，默认审阅间隔为 5 个主模型步骤（可设 1–1000）。
- **独立顾问模型配置**：在 Whale 顾问设置里单独选择顾问模型和推理强度。顾问模型可以与主模型不同，也可以相同；未被选定的会话不会使用顾问。顾问模型不存在或不可用时，设置时会提示，不会静默改用别的模型。
- **主模型按需调用**：模式为「主模型按需调用」时，`whale_consult_advisor` 工具只在这些会话里提供给模型（其他会话的工具列表里看不到它），并注入一段系统提示告知模型「顾问已在本会话开启」以及何时调用：动手前、认为完成时、卡住时、考虑换方向前。主模型可附带最多 2000 字符的「希望重点审查的问题」。工具把最近对话摘录交给所选顾问模型，并将建议作为工具结果返回给主模型。若当前会话未启用该模式或未选可用模型，工具会返回明确的状态提示。
- **定期审阅**：模式为「定期审阅」时，在每个主模型步骤开始前计数，每 `everySteps` 步触发一次（一次模型步骤，包括工具调用后的步骤；同一回复中调用多个工具仍算一步）。它自动把建议附在本步骤的输入里交给主模型。子代理/委派会话不触发定期审阅。
- **审阅内容**：顾问根据**截取的当前会话文本**分析主模型是否偏离用户目标、遗漏要求、做了未经证实的断言、忽略风险，或存在更简洁的做法；返回简洁中文的问题与依据、建议的下一步。如果未发现问题，约定返回 `NO_CONCERNS`，此时不会把空建议注入步骤。它也会看到本轮刚提交、还没写入会话日志的用户输入。
- **意见反馈而非执行**：顾问的模型请求不带工具列表，也不调用工具、不读写用户文件、不执行命令。建议是否被采纳由主模型下一步行为或用户决定；Whale 不会把建议自动应用到文件。你可以随时在模型菜单把顾问改回「关闭」或更换顾问模型。
- **成本与失败**：按需调用和定期审阅都会调用额外的模型请求，增加用量和等待时间。定期审阅失败时记录警告日志并继续当前步骤，不会注入建议或中断主模型。
- **超时与失败文案**：单次顾问调用最长 5 分钟，超时/上下文溢出/调用失败会返回明确提示（按需调用作为工具状态，定期审阅记录为失败），不会让主模型误以为“顾问没有意见”。建议最长保留 2000 字，超出会截断并注明。顾问回复被 token 上限截断时保留已经写出的建议；只有完全没写出内容才记为失败。
- **交付审阅（可选，默认关）**：这是独立开关，只在「定期审阅」模式出现并生效。开启后每轮对话结束时再请顾问审阅一次最终回复；只有顾问挑出问题才会在这轮结束后补一条带 `[Whale 顾问 · 交付审阅]` 标记的消息，没有意见不显示，也不会拦住交付（DSH 的 `agent/turn-stopping` 不能拦截交付）。开关状态独立保存，切回定期审阅时恢复上次选择。
- **新会话默认与最近状态**：可在顾问面板把当前设置设为新会话默认；开启默认后，**每次点「保存顾问设置」都会把当前这套设置同步到默认层**，所以先勾选、后改间隔/模型再保存也会生效。开启默认但没选顾问模型时，会采用 DSH 默认模型，避免“默认开着却静默不审阅”。面板显示最近一次审阅的时间、结果（有建议/无建议/失败）和来源（普通/交付审阅）。

#### 顾问会看到哪些数据，数据发往哪里

“只读顾问”表示它**不操作文件和工具**，**不等于数据不离开本机**。当顾问被调用时，Whale 会通过 DSH 的 `llm.stream` 向**你为顾问选择的模型服务提供商**发送请求：

- 系统提示词（顾问角色与审阅要求），以及一条用户消息：可选的审阅问题（最多 2000 字符）+ 当前对话摘录。
- 对话摘录由 `compactTranscript` 从当前会话事件中选取文本生成，总长限制为约 **14,000 字符**；超出时只保留**最近**的部分：
  - 用户输入中来源为 `user` / `user-rpc` 的文本（排除 DSH 注入的运行时上下文、时间、模型选择等信息，以及 Whale 顾问自己插入的建议消息）；
  - 主模型的文本回复（只取 `text` 内容，不包含推理/思考块）；
  - 工具调用的**名称**，以及参数字符串的**前 500 字符**；
  - 工具结果中的**文本块**，每个结果取**前 700 字符**（整段摘录仍受 14,000 字符上限约束）。
- 图片、音频等非文本内容不会被上述摘录函数直接发送；但文件内容如果已经作为工具结果的文本出现，则可能包含在摘录内。顾问不会主动扫描整个文件系统或读取未进入对话的原始文件。

Whale 自身没有另外的遥测或上传通道；这笔数据仅经过 DSH 已配置的模型调用发往所选提供商。请根据主模型及顾问模型服务商的数据政策选择顾问模型。QQ 相关消息则通过腾讯 QQ 机器人连接器传输。

更多数据文件与保留策略见[数据保留与隐私](#数据保留与隐私)。

## 核心工作流程

```mermaid
flowchart TD
    U["用户提交需求<br/>Whale 面板 / QQ 私聊"] --> A["Whale 助手（一次模型调用）<br/>参考已有事项摘要"]
    A -->|reply| R["直接回复<br/>不创建事项"]
    A -->|continue| C["并入已有事项<br/>保留原任务与原会话"]
    A -->|dispatch / 分类失败回退| Q["创建事项并入队<br/>queued"]
    C --> G{"队列未暂停且未达并行上限？"}
    Q --> G
    G -->|否| W["等待继续队列或并行空位"]
    W --> G
    G -->|是| S["派发执行<br/>新任务：独立 DSH 原生会话<br/>续做：向原执行会话发新要求"]
    S --> E["执行中<br/>DSH 原生权限审批仍由用户处理"]
    E --> D{"执行会话结果"}
    D -->|正常结束且返回文本报告| F["自动标记为已完成<br/>保存并显示报告"]
    D -->|失败、中止或无报告| X["标记为失败/已取消<br/>可手动重试"]
    F --> N["若已绑定 QQ：推送结果到私聊"]
    X --> N
```

顾问工作流程图：

```mermaid
flowchart TD
    M["主模型执行步骤"] --> S{"当前会话顾问模式"}
    S -->|关闭| N["不咨询"]
    S -->|主模型按需调用| T["主模型调用 whale_consult_advisor<br/>可选 0–2000 字符的审阅问题"]
    S -->|定期审阅| K{"每 N 个主模型步骤？<br/>N 可设 1–1000，默认 5"}
    K -->|否| N
    K -->|是| C
    T --> C["整理当前会话摘录<br/>最近约 14,000 字符文本"]
    C --> L["通过 DSH llm.stream 调用所选顾问模型"]
    L --> A["独立模型返回建议文本"]
    A --> Z["建议交给主模型/用户参考<br/>不直接修改文件"]
```

## 安装与启用

- **DSH 版本**：`package.json` 声明 `engines.dsh: ^0.3.0-rc.2`（DSH 0.3 系列，至少 rc.2）。
- **Node.js**：`package.json` 没有单独声明 `engines.node`，跟随 DSH 自带运行时。本项目开发验证环境为 Node.js `v24.22.3`、npm `11.19.1`。
- **安装方式**：本仓库当前通过 GitHub 源码安装，未发布 npm 包，也不需要构建步骤；保留 `@deepseek-ai/*` 由 DSH 宿主提供，不重复打包运行时。

在 DSH 的插件管理界面安装本仓库的 GitHub 地址，或使用 DSH CLI（推荐把 Git 提交固定到完整 40 位 SHA，便于复现和升级）：

```powershell
# 把 <profile> 换成你的 DSH profile（例如 web 或 desktop），
# 把 <完整 commit> 换成 `git rev-parse HEAD` 的 40 位提交号
dsh plugin --profile <profile> add github:mizhu7777/dsh-whale#<完整 commit>
```

安装后在 DSH 的插件列表确认 Whale 已启用；如果没出现，重载插件或重启 DSH。左侧栏出现 **Whale** 入口即可使用。升级时把提交号换成新的完整 commit，或按 DSH 插件管理器的更新方式处理。

> 平台说明：当前实际运行验证环境是 Windows。代码使用 Node 的 `path`/`os` 做路径处理，但默认工作区是 Windows 路径；在 macOS/Linux 上请显式配置 `defaultWorkspace`（以及需要时的 `stateDir`）为绝对路径。macOS/Linux 未单独实测。

## 配置与设置

### 1. 设置界面（立即保存到本机）

打开 Whale 面板右上角「设置」：

- **Whale 助手模型 / 推理强度**：Whale 助手理解需求、回答简单问题、生成任务简报所用模型；默认跟随 DSH 默认模型。推理强度可选值来自当前 DSH 模型目录（`模型默认` / 模型提供的选项，例如 Low、Medium、High 等），选「模型默认」时不额外传 `reasoningEffort`。保存后下一条消息生效。
- **任务模型 / 推理强度**：新派发任务的独立执行会话所用模型和推理强度；默认跟随 DSH 默认模型。只作用于 Whale 创建的执行会话，不改写你的 DSH 全局默认模型。保存后对之后新建的任务生效；已有任务保留创建时的设置。
- **QQ 远程协作**：见下文「QQ 机器人绑定」。
- **工作区**：设置页只读显示默认工作目录；它由下面的 profile 配置决定。

模型选择列表来自 DSH 自己的模型目录。模型或推理强度不可用时，设置页/API 会提示，而不是悄悄替换成另一个模型。

### 2. profile 配置项（重启或重载生效）

在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中定位/覆盖 id 为 `whale` 的行。DSH 的 patch 对已有行是**整块替换 `config`**；请按需写全所有字段。例如：

```yaml
- id: whale
  config:
    defaultWorkspace: 'D:/DSH/2026/Whale'
    maxParallel: 2
    # stateDir: 'C:/Users/your-name/.dsh/whale'   # 可选，省略则使用 $DSH_HOME/whale
```

| 配置项 | 默认值 | 含义 |
| --- | --- | --- |
| `stateDir` | `$DSH_HOME/whale`（`DSH_HOME` 未设置时为 `~/.dsh/whale`；Windows 通常为 `%USERPROFILE%\.dsh\whale`） | Whale 状态目录，保存 `state.json`、`advisor.json`、`qq-credentials.json`。代码对它做 `path.resolve`，建议使用绝对路径，不使用 `~`。 |
| `defaultWorkspace` | `D:\DSH\2026\Whale`（Windows 字面量） | 默认执行目录。任务未填「执行目录」时使用它；Whale 启动时会确保它存在。建议配置为绝对路径；改后会覆盖已有 state 中的默认工作区并落盘，**已有任务的执行目录保持不变**。macOS/Linux 必须显式设置合适的绝对路径。 |
| `maxParallel` | `2` | 同时处于 `starting` / `running` 的任务上限。仅接受整数；非整数回退为 2，范围限制为 1–8。修改后重载 Whale 或重启 DSH 生效。 |

`stateDir` 默认值来自代码：`process.env.DSH_HOME || path.join(os.homedir(), '.dsh')`，再拼接 `whale`。在 Windows 上，未设置 `DSH_HOME` 时默认状态目录为 `C:\Users\<用户名>\.dsh\whale`；macOS 为 `/Users/<用户名>/.dsh/whale`；Linux 为 `/home/<用户名>/.dsh/whale`。`defaultWorkspace` 是 Windows 专用的源码默认值；macOS/Linux 下若不配置，`path.resolve` 会把该字符串当相对路径处理，因此请不要依赖默认值。

> 在设置页面里目前只能改助手/任务模型、推理强度和 QQ 绑定；`stateDir`、`defaultWorkspace`、`maxParallel` 只能在 profile 配置中修改，并由重载/重启生效。

### 3. QQ 机器人绑定

1. Whale → 「设置」→「QQ 远程协作」→ 点击「用 QQ 扫码绑定」。
2. 用手机 QQ 扫描显示的二维码，并按提示创建/绑定 Whale 专用机器人；绑定成功显示「已绑定」及连接状态。
3. 绑定后，只有**创建者本人**在 QQ **私聊（c2c）** 发来的消息会被处理；群聊和其他人的私聊会被忽略。入站支持文字和图片（PNG/JPEG/GIF/WebP，单张 ≤10 MB，最多 4 张）；其他类型的附件暂不处理。出站的任务结果与文件用 Whale 自己的机器人发送。
4. 常用命令：`/tasks`（或 `/list`）列出最近事项和目录；`/continue T-3 再补一个字段` 把要求并入 `T-3` 并复用原会话——它不经过助手模型，助手不可用时也能用；`/status` 查看未结束事项。
5. 在 QQ 私聊里直接发送需求即可交给 Whale；`/help` 或 `帮助` 查看用法。
6. 任务完成或失败会推送到绑定者的 QQ 私聊；QQ 凭据只保存在本机 `qq-credentials.json`，`/whale/api/qq-state` 不返回 AppSecret。
7. 点击「解绑 QQ」会停止机器人并删除本机 `qq-credentials.json`；需要重新扫码绑定。

QQ 凭据保存在本机文件里包含机器人 AppID / AppSecret 和绑定者 OpenID，请勿把该文件提交到 git 或分享给他人（它已在 `.gitignore` 中）。QQ 连接/扫码由腾讯官方连接器 SDK 完成；当前实现依赖 DSH 已安装的 QQ SDK 包。

> **两个 QQ 机器人不要混用**：Whale 设置页显示的 AppID 是扫码绑定出来的 Whale 专用机器人；DSH「QQ 机器人」插件设置页显示的是另一个 AppID。它们是两个独立的 QQ 联系人，各自有独立私聊。Whale 任务用 `whale_send_file` 发送文件时走的是 Whale 专用机器人；如果你在另一个机器人的私聊里收到任务文件，说明任务误用了其他插件（如 `qqbot_send_file`）的发送工具。

### 4. 主模型与顾问模型

- **主模型** 是当前 DSH 会话自己的模型选择，由 DSH 管理，Whale 不替代也不强制更改。
- **助手模型 / 任务模型** 是 Whale 设置里的两项，只分别用于 Whale 的意图分类和新建执行会话。
- **顾问模型** 在 DSH 对话的模型菜单 → 「Whale 顾问」里为当前会话单独设置；可与主模型相同或不同。顾问模型和推理强度保存在 `advisor.json` 的按会话配置里，不在 Whale 主设置页。

## 故障排查与数据保留

### 常见问题

- **任务一直显示「排队中」**：先看 Whale 面板右上角是否显示「队列已暂停」。暂停状态会持久化（`state.json` 的 `paused`），即使重启 DSH 也不会自动恢复，点击「继续队列」即可。如果未暂停，检查是否已达到 `maxParallel`（默认 2）或有运行中的任务占用槽位。
- **DSH 重启或 Whale 插件重载后，原任务变为失败**：处于 `starting` / `running` 的任务在 Whale 插件重载或 DSH 重启后会被标为 `failed`，错误信息说明 Whale 已停止跟踪，旧 DSH 会话可能仍保留在 DSH 列表中。请在任务卡片点「重试」；不会自动接着跑，也不会自动重试。排队中的任务保留，队列未暂停时会重新调度。插件卸载/重载时，Whale 会尝试取消正在运行的任务会话。
- **任务失败怎么办**：查看卡片上的错误信息。失败或取消的任务可点「重试」；重试使尝试次数加 1 并重新排队（重新创建会话）。如果任务失败前已经正常完成，则显示为「已完成」。
- **粘贴的截图没有生效**：只接受 PNG、JPEG、WebP、GIF，单张不超过 10 MB、一次最多 4 张；超出限制会在输入框上方提示。粘贴后缩略图应出现在输入框上方，点右上角 × 可移除。若提示「执行模型不接受图片输入」，任务会改用文件路径继续执行，图片仍保存在 `stateDir/uploads/`，可在执行会话里告诉模型按该路径读取。
- **QQ 发图没有反应**：只处理绑定者本人的 c2c 图片消息，支持 PNG/JPEG/GIF/WebP、单张 ≤10 MB、最多 4 张；下载失败（网络/链接过期、格式不支持、超限）时机器人会回复「图片没接收到…」，请重发。入站的其他附件类型（文件、语音、视频）暂不处理。
- **QQ 连接失败或一直没有回复**：在 Whale 设置里查看 QQ 机器人状态和错误信息；确认手机 QQ 绑定仍在、机器人 AppID 正常、网络/代理可以连接 QQ；二维码过期时点「重新生成二维码」/重新绑定。可以「解绑 QQ」后重新扫码；只有绑定者本人的私聊会生效。凭据有误时只能通过再次扫码修复，不要把凭据发到聊天里。
- **顾问没有建议或没有效果**：先在对话的模型选择菜单确认「Whale 顾问」不是关闭状态，并已选择可用的顾问模型和推理强度；再检查该模型提供商是否可调用。定期审阅失败会只记录警告并继续当前步骤，不会自动降级到其他模型；按需调用时如果未启用会返回提示文本。若曾选的模型已不在目录中，重新选择可用模型。关闭顾问可在同一面板切回「关闭」。
- **调整并发数量**：在 profile 的 `whale` 配置行修改 `maxParallel`（1–8，默认 2），然后重载插件或重启 DSH。如果多个任务会写同一工作目录，建议先设为 1 或为每个项目单独填写「执行目录」。
- **状态文件损坏**：加载失败时会把原文件改名为 `state.json.corrupt-<时间戳>` 保留备份，并重建空状态；需要时可从备份人工恢复。

### 数据保留与隐私

状态数据默认位于 `$DSH_HOME/whale/`（或 `stateDir`）：

| 文件 | 内容 | 保留/清理 |
| --- | --- | --- |
| `state.json` | 队列、全部任务记录（原始需求、执行简报、报告、状态、关联会话 ID、执行目录）、最近消息流（最多 120 条 `feed`）、助手/任务模型设置、是否暂停 | 持久保存。Whale 不自动清理历史任务；卸载插件也不会删除此文件。 |
| `spaces/` | 每个事项的 `context.md` 简报（名称、目标、任务完成记录） | 持久保存；卸载插件也不会删除。 |
| `memory/` | `MEMORY.md` 长期记忆与 `daily/` 按日记录 | 持久保存；卸载插件也不会删除；可手动编辑或删除。 |
| `advisor.json` | 按会话的顾问模式、模型、`everySteps` | 持久保存；不会随卸载自动删除。 |
| `qq-credentials.json` | QQ 机器人 AppID、AppSecret、绑定者 OpenID | 绑定成功时创建；点「解绑 QQ」会删除。包含密钥，请勿提交或分享。 |
| `uploads/` | 从 Whale 面板粘贴/拖入、或从 QQ 收到的图片；`uploads/files/` 存 QQ 发来的文件与语音 | 随任务保留，不自动清理；卸载插件也不会删除。 |

- 任务在 DSH 新会话中执行；每个任务有自己的会话上下文，但**未指定目录时它们共享 `defaultWorkspace` 中的磁盘文件**，可能看到/修改彼此的文件。需要隔离时请为项目填写单独的执行目录。
- Whale 不删除任务在执行目录中生成的文件。**卸载插件不会删除** `stateDir` 或任务产物；如要彻底清理，请先移除/停用插件，确认没有运行中任务，再手动删除对应目录（备份 `state.json` 后再操作）。
- Whale 助手调用模型时通过 DSH `llm.stream` 发送：本次用户消息、来源（网页/QQ 私聊）、默认工作区路径、可选的本次执行目录、最近至多 12 个未取消事项的摘要（见「新任务与已有任务识别」）；并返回 dispatch / continue / reply 决策。该调用发往 `assistantModel`（未设则 DSH 默认模型）的提供商。
- 从面板粘贴或从 QQ 发来的图片会同时发往两个地方：助手模型（用于理解需求）和执行会话的任务模型（随任务提示作为图片附件）。它们经由 DSH 的附件机制和模型请求发出，受对应模型提供商的数据政策约束；图片原文件另存于本机 `stateDir/uploads/`。
- 顾问调用的数据范围见[顾问会看到哪些数据，数据发往哪里](#顾问会看到哪些数据数据发往哪里)。QQ 消息经过腾讯 QQ 机器人连接器。Whale 自身除本地 `/whale/api`、DSH 模型调用和 QQ SDK 外没有其他遥测或上传渠道。
- 模型选择与推理强度可见于 `state.json` / `advisor.json`，不是独立的安全边界；不要把含用户任务内容和凭据的状态文件公开。

## 明确边界

- 当前为 `0.2.10` MVP：一次提交只产生**一个**事项，不会把一句话自动拆成多个独立任务或子任务；后续补充可通过助手判定并入原事项。
- **执行完成后自动标记为已完成**仅表示执行会话正常结束并返回了可读的文本报告。Whale 不做代码质量、业务正确性或最终交付结果的独立验收，也不对交付物做额外评分；需要人工审核。模型服务拒绝请求并被 DSH 当成助手文本时（如「请求参数有误」、用量 0），任务会标为失败，可重试。
- 不接管、不监督任意已有的 DSH 会话；只创建并管理自己的 Whale 执行会话。不跨 DSH 实例/远程机器编排；`QQ` 是面向绑定者的远程指挥渠道，不是多实例管理器。
- 权限审批不自动批准、不绕过；遇到 DSH 审批请到对应的 `Whale · …` 原生会话处理。
- 失败不自动重试、超时无自动回收；Whale 重载/DSH 重启时正在执行的任务标为失败，需要手动重试，排队任务在队列未暂停时恢复调度。
- 不自动合并代码，不记录模型 API 密钥。Whale 的设置只保存模型路由/推理强度；模型凭据由 DSH 自身管理。
- 默认工作区为 Windows 路径 `D:\DSH\2026\Whale`；其他平台必须显式配置。
- `whale_history` 只能读取与调用会话**完全相同的 cwd** 的历史会话；跨项目读取会被拒绝，这是刻意的工作区隔离。它只返回文字消息，不含工具调用细节和推理块。
- 图片入口只有两个：Whale 面板粘贴/拖入，或绑定者本人从 QQ 私聊发来；QQ 入站的文件与语音会落盘为路径，不转成图片。执行模型不支持图片输入时图片会降级为文件路径。当前未提供交付物索引、独立质量验收代理、跨机器同步或自动代码合并。

## 与其他 DSH Agent 管理插件的区别

以下为与 [Fishball](https://github.com/Arrosam/dsh-fishball) 的设计侧重点对照。Fishball 的信息来自其仓库当前 README（2026-12-18 读取；仓库版本 `dsh-fishball-bundle@1.3.1` 对应 DSH 0.3 系列），仅用于帮助选择，不代表对所有实现细节的审计；Fishball 仍在持续迭代，请以其仓库最新文档为准。

| 维度 | Whale | Fishball |
| --- | --- | --- |
| 核心定位 | 以任务派发为中心的任务管家，加上可选顾问 | 常驻个人助手：接管并监督其他 DSH 会话，减少用户被审批/问答打断 |
| 任务入口 | Whale 面板对话框；绑定后支持 QQ 私聊 | Fishball 对话、会话菜单的 Hand over、MCP 等 |
| 执行/会话方式 | 每个新任务创建一个独立的 DSH 原生会话，标题 `Whale · …`；续做复用 Whale 自己的执行会话 | 在私有子 DSH 中运行 Fishball，通过 connector/MCP 管理主 DSH 的会话；可接管已移交的现有会话 |
| 是否接管已有会话 | 不接管任意已有 DSH 会话，只管理 Whale 创建的任务 | 支持 Hand over / Take back 任意 DSH 会话 |
| 常驻监督 | 无；只在队列调度时创建/跟踪任务，等待执行完成 | 专门助手会话常驻监督受管会话；Watchdog 用独立模型按目标检查，并可在授权范围内批准权限请求 |
| 任务队列/看板 | 持久化队列（暂停/继续/取消/重试、默认 2 并发、状态跟踪） | Task Board + Projects 任务板，配合常驻助手和 Watchdog；README 强调看板与监督，不是同一种队列模型 |
| 权限请求处理 | 不代处理，用户在原生执行会话按 DSH 审批 | 权限请求/问题/计划审阅集中到 Fishball，例行事项可在授权范围内处理 |
| 远程/手机 | 扫码绑定专用 QQ 机器人；仅绑定者本人私聊可提交任务、查看进度、接收结果 | 通过 MCP + OAuth 2.1 连接其他 agent/脚本/DSH；手机可扫码配对；可连接多个 DSH 实例及远程服务器 |
| 顾问能力 | 面向 DSH 会话按会话启用的独立 Advisor：按需或每 N 步定期审阅，只给建议 | fishball-consultant 为 Fishball 自身决策提供只给建议的第二意见；定位不同于通用对话顾问 |
| 跨 DSH 管理 | 否；运行在当前 DSH 的插件实例内 | 是；可管理本机多个 DSH 或远程服务器的 DSH |

两者没有绝对的优劣：Fishball 侧重“常驻接管、监督与统一处理打扰”，并覆盖多 DSH/远程；Whale 侧重“独立任务派发 + 持久队列 + QQ 指挥 + 通用顾问”。请按需求选择。

## Screenshots

以下均为作者实际运行 DSH + Whale 时的界面截图（2026-12-18）。部分非 Whale 工作区名称、QQ AppID 和 QQ 对话里的截图缩略图已打码/脱敏，其余界面内容未改动。截图保留了当时界面的历史提示文案（如“等待你验收”“自动通过验收”）；当前代码的实际逻辑与状态语义以本文[明确边界](#明确边界)为准：**执行会话正常结束后自动标记为已完成，不代表做过独立质量验收**。四张 QQ 手机截图已合并为一张 2×2 总览；`screenshots.json` 按相同顺序声明了这些图片。

### Whale 主界面与设置

![Whale 面板：任务对话与模型、推理强度、QQ 绑定和默认工作区设置](screenshots/01-whale-settings.png)

Whale 中实际运行的任务对话（左侧）与「设置」面板（右侧）：可分别设置 Whale 助手模型、任务模型及其推理强度，查看 QQ 机器人绑定状态和默认工作区。

### Whale 顾问

![在 DSH 对话的模型菜单中选择 Whale 顾问并按需调用模式设置顾问模型和推理强度](screenshots/02-advisor-panel.png)

在 DSH 对话的模型选择菜单中打开 Whale 顾问：此处实际选择了「主模型按需调用」，顾问模型为 MiniMax-M4，顾问推理强度为 Max，底部显示所选模型所属提供商。截图展示的是顾问配置入口，不是一次审阅建议的返回结果。

### QQ 远程协作

![四张真实手机 QQ 私聊截图合并的 2×2 总览，展示连接测试、提交任务、进度查询和结果回传](screenshots/03-qq-remote.png)

四张真实手机 QQ 私聊截图合并为一张：左上为连接测试与通过 QQ 提交任务；右上为进度询问和任务派发（内嵌的 DSH 界面缩略图已隐去）；左下为定时任务查询；右下为任务完成后的结果回传。

### DSH 插件详情页

![DSH 插件详情页：Whale 插件信息、使用说明与数据处理说明的上半部分](screenshots/04-plugin-details.png)

![DSH 插件详情页：Whale 顾问与顾问数据传输范围说明](screenshots/05-plugin-details-advisor.png)

上面两张为 DSH 插件详情页中 Whale 说明的上、下两段：插件名称与版本、使用说明，以及 Whale 顾问的数据传输范围。

## 开发与验证

```powershell
npm run check
npm test
```

- `core.js` 是不依赖 DSH 的队列状态机，可用假执行器单元测试。`index.js` 使用 DSH 的 `sessionController` 创建/命名/提示/继续/取消原生会话。
- `client.js` 通过 `main`、`sidebar.panellist`、`conversation.input.model.options`、`conversation.input.model.pane` 槽位注册界面，并只调用同源 `/whale/api/*`。
- 服务端模块：`assistant.js`（助手分类）、`advisor.js`（顾问）、`qq.js`（QQ 桥接）、`settings.js`（模型与顾问设置校验）。
- 本地验证（2026-12-23）：`npm run check` 通过；`npm test` 97/97 通过。测试覆盖独立复核（PASS/FAIL）、队列/恢复、重复请求合并、排队位置、临时错误自动重试、停滞提醒、机器完成检查（通过/阻断）、助手决策与图片附件（含图片被拒时退回纯文本分类、瞬时失败重试一次、截断的合法 JSON 仍可用、截断的半截 JSON 不会误执行）、上传→派发的图片链路、QQ 图片入站与 `/tasks` `/continue` `/pause` `/cancel` `/retry` `/tail` 命令、工作区与目录上下文、`whale_history` 的目录隔离、顾问摘录/长度上限/截断建议/失败文案/默认设置与默认模型补齐、交付审阅开关（默认关、开启后每轮最多一条、旧配置按关处理、按需模式不自动审阅）、保存顾问设置时同步新会话默认、按需模式的工具门控与系统提示、模型服务拒绝被识别为失败（含 `badreq` 标记与零用量两条信号）、QQ 出站纯文本转换与切分、QQ 审批与提问桥接、事项分组与 context.md、记忆注入、QQ 绑定/文件发送与凭据边界、图标与界面文本回归。测试不替代真实环境中的模型、QQ 或图片视觉输入端到端验证。

## English overview

Whale is an independent DeepSeek Harness (DSH) plugin that combines a task manager with an AI advisor. It takes requests from a sidebar panel or a bound QQ bot, classifies follow-ups into the same task, dispatches new work to independent native DSH sessions, and manages a persistent queue with pause/resume, cancel and retry. Completing a task marks it **done** when its execution session ends normally with a text report; this is **not** an independent quality check.

Pasted or dropped screenshots, and images the bound owner sends from QQ (PNG/JPEG/WebP/GIF, up to 4 images of 10 MB each), travel with the task as real image attachments to the execution session, so vision-capable task models can see them; a model without image input receives the stored file path instead. Tasks can deliver generated files to the bound owner's QQ private chat through `whale_send_file`, which uses Whale's own dedicated bot — a different bot and AppID from the profile-level DSH QQ bot plugin.

The assistant also sees each recent task's working directory and the registered DSH workspace list, so "continue in that project from last time" resolves to the right item or folder. Task sessions get a read-only `whale_history` tool (`list` / `search` / `read`) over prior DSH sessions of the same working directory only. Over QQ, `/tasks` lists recent items with their directories and `/continue T-3 …` merges a follow-up into an existing item through the same session without involving the assistant model.

An optional per-conversation advisor model can review the work in two modes: on-demand (`whale_consult_advisor`, called by the main model) or periodic (every N main-model steps, default 5). It returns advice as text only and has no tools or file-write access. Enabling it sends a transcript excerpt (up to roughly 14,000 characters of text, including clipped tool call arguments/results, excluding reasoning and images) to the selected advisor model provider through DSH.

Whale is not an official MiniMax plugin or a port of MiniMax Code; the design is inspired by Bunny and Advisor. See the sections above for installation, configuration, privacy, boundaries and a design comparison with Fishball.

## License

[MIT](LICENSE)
