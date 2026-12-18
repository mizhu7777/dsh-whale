# Whale

DeepSeek Harness 的个人任务管家插件。仓库：<https://github.com/mizhu7777/dsh-whale>。

**一个入口说清目标 → Whale 助手理解并整理简报 → 独立 DSH 会话后台执行 → 带着报告回来，完成后自动通过。**

## 功能

- 左侧 **Whale** 入口，主对话框提交需求。
- 侧栏图标是跟随 DSH 主题文字色的单色鲸鱼（与同列其它插件一致）；Whale 面板内的品牌图保留蓝青渐变。
- Whale 助手先判断：新工作派发到独立会话，同一工作的补充/返工续做原事项原会话，简单问答直接回复（可在设置里指定助手模型及推理强度）。
- 每个任务在独立 DSH 原生会话执行，标题 `Whale · …`，可在 DSH 会话列表中查看与处理审批（可在设置里指定任务模型及推理强度）。
- 持久队列，默认最多 2 项并行；支持暂停/继续队列、取消、重试。执行正常结束即自动通过验收，失败或取消后可重试。
- **QQ 远程协作**：扫码绑定 Whale 专用机器人后，可在手机 QQ 私聊里指挥并接收结果。
- **Whale 顾问**：在任一对话的模型选择菜单里按会话启用，支持「主模型按需调用」与「定期审阅」，顾问只给建议、不动文件。

## 安装

Whale 是 DSH bundle，要求 DSH `^0.3.0-rc.2`。在 DSH 插件管理里安装本仓库，或使用 DSH CLI（把提交固定为完整 SHA，升级时也更可控）：

```powershell
dsh plugin --profile <profile> add github:mizhu7777/dsh-whale#<完整 commit>
```

安装后在插件列表启用 Whale。默认工作区是 `D:\DSH\2026\Whale`；可在 profile 的 `whale` 配置行用 `defaultWorkspace` 改成自己的目录（其它操作系统建议显式设置）。

## 使用

安装并启用后，左侧栏出现 **Whale**：

1. 输入任务，必要时填写执行目录（留空使用 `D:\DSH\2026\Whale`）。
2. 点击「交给 Whale」或按 `Ctrl + Enter`。
3. 右侧「我的事项」跟踪状态；执行完成后自动标记「已完成」，失败或取消后可重试。对同一事项继续提要求会并入原事项，不会新建第二条。
4. 右上角「设置」配置助手模型、任务模型及其推理强度，以及 QQ 扫码绑定。

## 明确边界

- 一次提交是一个独立事项；助手会参考已有事项的标题、原始需求和最近结果，把同一工作的补充、纠正或返工续做回原任务；不会自动把一个目标拆成多个子任务。任务执行中（running/starting）暂不接受中途追加，请等它完成后再补充。
- 自动通过只表示执行会话正常结束并返回了文本报告；Whale 不做质量验收，也不绕过 DSH 的权限审批。
- 不自动合并代码、不绕过审批、不记录模型密钥。
- 状态保存在本机 `$DSH_HOME/whale/`。Whale 重载/重启时运行中任务标为失败，需手动重试，不会自动续跑。
- 默认并行度为 2；未指定执行目录的任务共用默认工作区，会话上下文彼此独立，但磁盘文件共享，多个任务可能写同一批文件时建议设为 `maxParallel: 1`，或给不同项目填写各自目录。

## 开发与验证

```powershell
npm run check
npm test
```

`core.js` 是不依赖 DSH 的队列状态机，可用假执行器单元测试。`index.js` 使用 DSH 的 `sessionController` 创建/命名/提示/取消原生会话；`client.js` 通过 `main`、`sidebar.panellist`、`conversation.input.model.options` 等槽位注册界面，并只调用同源 `/whale/api/*`。

服务端模块：`assistant.js`（助手分类）、`advisor.js`（顾问）、`qq.js`（QQ 桥接）、`settings.js`（模型与顾问设置校验）。

配置可在 profile 的插件行 `whale` 上设置 `stateDir`、`defaultWorkspace`、`maxParallel`。MIT License。

设计与 Bunny 的关系见 [详细说明](docs/DETAIL.md)。本项目是独立实现，不是 MiniMax Code 的官方移植；Bunny 的开源实现与官方文档仅作为任务队列、独立执行、验收分层与顾问模式的设计参考。
