# 我们的待办（dsh-work-plan）

给 **DeepSeek Harness** 加一个右侧栏的三级待办面板：AI 用 `Work1 → Part1 → Step1` 写计划，
你在面板里打勾、标疑问、写备注，需要拍板时它还能直接问你一句「同意 / 不同意」。

> 不是又一个 todo 应用。它把模型的清单变成一个**双方共用、可点击、可留言**的执行面板。

---

## 它长什么样

```
Work1 · 环境准备                          3/5
  ▾ ☑ Part1 · 装依赖                    2/2
      ☑ Step1 · 在终端执行 pnpm i
      ☑ Step2 · 把报错贴回对话
  ▾ ☐ Part2 · 跑测试                    0/3
      ☐ Step1 · 点「重启」按钮
```

- 三角折叠 · 方框打勾 · 数字是「已完成 / 总数」
- **蓝勾 = AI 完成的**，**绿勾 = 你点的**
- **黄 `?` = 你标了疑问**（左键勾选，右键标疑问）
- 「你来」标签标出必须由你亲手做的步骤

## 安装

```bash
# 从 GitHub 直接装
dsh plugin --profile <profile名> add github:Rad-Weed/dsh-work-plan
```

或在桌面端 **插件 → 添加插件 → 选择本地目录**（指向本仓库解压后的目录），然后重启客户端。

仓库根目录还带了一个本地安装器 `install.cmd` / `install.ps1`：把它放在与 `package.json` 同一层，双击 `install.cmd`。
脚本会先按 DSH 的判定规则预检包结构（能认出「真正的包在下一层子目录里」和「Windows 隐藏扩展名导致文件其实不叫 package.json」这两种常见坑），再直接写进 profile，不经过「添加插件」对话框。

> 注意：`package.json` 必须是无 BOM 的 UTF-8。带 BOM 时宿主会报「不是有效的插件包」。
> 仓库里的 `release.ps1` 打包前会自检这一点。

装完后：右栏 `+` →「我们的待办」，或点会话标题栏右侧的 `☑`（带条目数）。
会话有清单时会自动打开一次；手动关掉后不再自动弹。

## 功能

| 能力 | 说明 |
|---|---|
| 三级结构 | `Work` 工作块 → `Part` 子任务 → `Step` 你要执行的步骤，编号由工具生成 |
| 打勾写回 | 面板上的点击会作为 `todo/write` 快照写回会话日志，模型立刻能看到 |
| 自动升降级 | 子项全完成 → 父项自动完成；取消父项 → 子项全部取消 |
| 疑问标记 | 右键任一复选框变黄色 `?`，模型在上下文里看到 `[?]` |
| 逐条备注 | 每行 `＋/✎` 就地写备注，落盘，重启还在；模型每轮都能读到 |
| 拍板问答 | `plan_ask`：同意/不同意、是/不是、自定义 2–4 项，问题显示在面板顶部 |
| 跨轮可见 | 清单 + 备注以运行时上下文注入，模型不用「主动打开」就能看到你的勾 |
| 折叠 | Work / Part 可折叠，折叠状态按会话记忆 |

## 给模型的两个工具

- **`plan_write`** —— 重写整份计划，参数就是三级结构：

  ```json
  { "works": [ { "title": "环境准备", "status": "pending",
      "parts": [ { "title": "装依赖", "status": "in_progress",
        "steps": [ { "title": "在终端执行 pnpm i", "status": "pending" } ] } ] } ] }
  ```

- **`plan_ask`** —— 长流程里的关键分叉才用：`question` + `kind: agree|yesno` 或 `options`。
  普通提问、多选、自由文本仍走 DSH 内置的 `ask_user_question`（提示词与两道硬闸门都写了这条边界）。

## 宿主侧接口

| 路由 | 方法 | 作用 |
|---|---|---|
| `/work-plan/toggle` | POST | 写回整份清单 |
| `/work-plan/state?sessionId=` | GET | 读勾选、疑问、备注、清单镜像 |
| `/work-plan/note` | POST | 写/删一条备注 |
| `/work-plan/flag` | POST | 标/取消疑问 |
| `/work-plan/pending?sessionId=` | GET | 当前待答问题 |
| `/work-plan/answer` | POST | 提交选择，唤醒挂起的工具调用 |

全部要求请求头 `x-dsh-work-plan: 1`。数据落在 `<DSH_HOME>/data/dsh-work-plan/`：
`plan-*.json`（清单镜像）、`ticks-*.json`（你勾的）、`questions-*.json`（疑问）、`notes-*.json`（备注）。

## 已知限制

- **清单属于会话**：一个会话一份；换会话就是另一份，不会串。
- **谁勾的记在本机**：会话日志不记录来源，绿勾来自 sidecar；换机器后历史勾按蓝勾显示。
- **镜像异步写盘**：进程被强杀可能丢最后一次镜像（日志里的清单仍在）。
- **面板文案目前是中文**；插件行的标题/描述走 `locale/`（中英各一份）。
- 需要在有活跃会话时使用：会话不在内存里时写回接口返回 404。

## 开发

- 纯 JavaScript，无构建、无依赖、无安装脚本。
- `node --check index.js` / `node --check client.js` 做语法检查。
- 改 Host 半（`index.js`）需要在插件页把插件关再开；改 Client 半（`client.js`）需要重载页面。

详细实现说明见 [docs/DETAIL.md](docs/DETAIL.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## English

A right-sidebar task board for DeepSeek Harness. The model writes a three-level plan
(`Work → Part → Step`), you tick items, flag questions, leave notes, and answer
agree/disagree gates inline — all on the same screen, backed by the session log.

Install: `dsh plugin --profile <name> add github:Rad-Weed/dsh-work-plan`, or add the
checked-out directory from **Plugins → Add plugin**, then restart the client.

Tools: `plan_write` (three-level plan, whole-list replacement) and `plan_ask`
(yes/no gates for long runs; ordinary questions belong to the built-in `ask_user_question`).

## License

[MIT](LICENSE)
