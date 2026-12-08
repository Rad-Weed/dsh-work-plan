# dsh-work-plan

DSH 插件：右侧栏「我们的待办」面板。把 AI 的待办清单按 `Work1 工作块 → Part1 子任务 → Step1 你要执行的步骤`
三层组树，标出"要你亲手做"的步骤，支持打勾写回与逐行备注。

- Host 半：`index.js` — 注入书写约定；三条路由：`/work-plan/toggle`（写回 `todo/write`）、`/work-plan/state`（读勾选与备注）、`/work-plan/note`（存备注）。
- Client 半：`client.js` — 右栏 tab 类型 + 三层树面板 + 自动打开 watcher；所有字号由 `--dsh-content-font-size` 派生。
- 数据来源：官方 `todo_write` 写入的 `todo/write` 会话事件（本插件只追加同一种事件，不新建事件类型）；备注存 `<DSH_HOME>/data/dsh-work-plan/`。

## 安装（profile 目录链接安装）

```
plugin_manager install_bundle target: E:\DSH\plugin-experiments\dsh-work-plan
```

装完点标题栏的「重启」按钮（DSH 没有页面刷新快捷键）。右栏 `+` →「我们的待办」。

## 开发

- 改 `client.js`：点标题栏「重启」按钮（Client HMR 需要 `pnpm run dev:web`，否则重启后生效）。
- 改 `index.js`：在插件管理器里把该插件关再开（`set_bundle` false→true）才会重新加载模块。
- 语法检查：`node --check client.js`、`node --check index.js`。

## 说明

详见 [docs/DETAIL.md](docs/DETAIL.md)（功能、路由、已知限制）。面板内文案为中文。
