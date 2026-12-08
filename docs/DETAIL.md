# 我们的待办（Our todos）

右侧栏的待办面板：把 AI 的清单按 **Work1 工作块 → Part1 子任务 → Step1 你要执行的步骤** 三层组树，
可以**直接打勾写回**，也可以**给任意一层加备注**。

## 它做什么

1. **三层分组**：读取会话里的 `todos` 投影（官方 `todo_write` 写入的那份），只按条目开头的编号分组。
   - `Work1 · 标题` → 工作块标题（最大字号）
   - `Part1 · 标题` → 挂在它上方最近的 Work 下
   - `Step1 · 标题` → 挂在它上方最近的 Part 下
   - 兼容旧写法：`W1 / P1 / H1 / S1` 都认，显示时统一成 Work/Part/Step
   - 没有编号的条目落进「未分组」，不丢数据
2. **打勾写回**：点方框 → 立刻显示新状态，同时 Host 追加一条 `todo/write` 快照（与 `todo_write` 工具同一种事件）。失败回滚并在顶部显示原因。
3. **勾的颜色分人**：AI 完成的勾是**蓝色**（brand），你在面板里点完成的是**绿色**（success）。
   会话日志不记录"谁勾的"，这份区分由 Host 写进 `ticks-<sessionId>.json`，**重启应用后仍然生效**。
4. **备注**：Work / Part / Step 每行右侧的 ＋（有备注时变成 ✎），点开就地写；失焦或 Ctrl+Enter 保存，Esc 取消，清空即删除。备注存盘，重启后仍在。
5. **计划不随轮次消失**：Host 监听 `session/event` 的每一条 `todo/write`，把最近一份清单镜像到 `plan-<sessionId>.json`。官方 `todos` 投影在 `turn/start` 归零时，面板改读镜像并挂一个「上一轮」标记；模型一写入新清单就自动替换。
6. **自动打开**：模型在清空后的清单里写下第一笔时，右栏自动展开。回放旧会话不弹。
7. **字号跟随宿主**：所有尺寸由 `--dsh-content-font-size` 派生（`calc(var(--wp-fs) + 2.5px)` 之类），所以「设置 → 外观 → 字号」调大调小时面板整体跟着变，不同分辨率/缩放不会错位。

## 宿主侧接口

| 路由 | 方法 | 作用 |
|---|---|---|
| `/work-plan/toggle` | POST | 校验后 `agent.session.append('todo/write', { todos })`；`changed` 字段用来记住"是用户勾的" |
| `/work-plan/state?sessionId=` | GET | 返回 `{ ticks, notes, plan }`（plan 是最近一份清单的镜像） |
| `/work-plan/note` | POST | 写一条备注，空字符串即删除 |

三个路由都要求请求头 `x-dsh-work-plan: 1`。落盘位置：`<DSH_HOME>/data/dsh-work-plan/` 下的
`notes-<sessionId>.json`、`ticks-<sessionId>.json`、`plan-<sessionId>.json`。

### 为什么用镜像而不是自建投影

自建投影（`ctx.sessionProjections.register`）要求 `stateSchema` / `viewSchema` 是 zod 类型。第三方插件包没有
`zod` 依赖（宿主安装目录里的包不保证可解析），而一旦注册失败，会连累整个会话创建——社区里有过先例。
镜像掉的是同一条事件、写在盘上，效果等价（清空后仍有内容可看、重启后仍在），且失败只影响镜像本身。

## 已知限制

- **镜像不是投影**：清单由 Host 镜像维护，不在会话投影表里，所以 fork/回放不会重建它；镜像按会话 id 落盘，同一会话重开可见。
- **镜像有 1 次写入的延迟**：镜像在 `todo/write` 提交后异步写盘，进程在那一瞬间被杀可能丢最后一次镜像。
- **谁勾的按 content 归属**：模型改写条目文字后，旧 tick 会挂在原文字上（界面上看不到，文件里还在）。
- **备注按 content 归属**：同上。
- **只能在会话活着时写**：会话不在内存里时路由返回 404「会话当前不在运行」（打勾需要活跃会话；备注不需要）。
- **文案**：面板内文案为中文；插件行的标题/描述走 locale 文件（中英各一份）。
