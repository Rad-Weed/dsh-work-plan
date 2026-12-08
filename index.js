/**
 * 我们的待办 (host half).
 *
 * Three jobs:
 * 1. Contribute the numbering convention the model follows when it maintains a todo list, so the
 *    right-sidebar panel can fold the flat `todos` projection into Work/Part/Step layers.
 * 2. Accept the panel's write-back: `POST /work-plan/toggle` appends the whole list the user just
 *    changed as a `todo/write` snapshot — exactly what the official `todo_write` tool appends — and
 *    remembers which completion the user made, so the panel can colour it differently.
 * 3. Persist per-row notes: `POST /work-plan/note` writes a JSON file under the DSH home, and
 *    `GET /work-plan/state` returns the notes and the user-completed set for one session.
 *
 * @module @local/dsh-work-plan
 */

import { promises as fsp } from 'node:fs'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const name = 'work-plan'

export const inject = ['systemPrompt', 'webServer', 'agents', 'tools']

/** Prompt-section position: after the tool group, before the web tools. */
const SECTION_ORDER = 1450

const ROUTE_TOGGLE = '/work-plan/toggle'
const ROUTE_NOTE = '/work-plan/note'
const ROUTE_FLAG = '/work-plan/flag'
const ROUTE_STATE = '/work-plan/state'
const ROUTE_PENDING = '/work-plan/pending'
const ROUTE_ANSWER = '/work-plan/answer'

/** Request header that marks a request as coming from this plugin's own panel. */
const HEADER = 'x-dsh-work-plan'

const MAX_BODY = 262144
const MAX_CONTENT = 500
const MAX_NOTE = 2000
const MAX_ITEMS = 300

const STATUSES = new Set(['pending', 'in_progress', 'completed'])

/** Session ids are used in a file name, so only a safe alphabet is accepted. */
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

const CONVENTION = [
  '## 我们的待办：用 `plan_write` 维护清单（右侧面板按此三级组树）',
  '清单用 `plan_write` 写：它接受 `works[].parts[].steps[]` 三级结构，编号、层级、顺序都由它生成；不要用 `todo_write` 写计划（面板会把它们当成未分组）。',
  '三级含义：',
  '- Work：一块工作（如"环境准备"），`works[]` 的一项',
  '- Part：工作下的子任务，`works[].parts[]`',
  '- Step：**用户必须亲手执行**的一步，`works[].parts[].steps[]`；一条只写一个动作，必须带上可直接照做的完整命令、路径或参数，用户看完不需要追问',
  '编写规则：',
  '- 顺序即面板顺序：works → 每个 work 的 parts → 每个 part 的 steps。',
  '- 不要把自己能做的事写成 Step（读文件、跑测试、改代码都由你执行，写成 Part）。',
  '- 状态用 pending / in_progress / completed；父项 completed 时它的子项也必须是 completed。',
  '- 整表替换：每次调用重写全部三级内容，已完成的保留 completed。',
  '- 用户可以在面板里勾选、标疑问、写备注。你勾过的条目标成 completed 就行；用户勾过、备注过、标了疑问的条目不要改回，也不要删除他们的备注。',
  '- 用户备注会以运行时上下文（「我们的待办 · 共享备注」）给你：执行时照它做，不要复述或改写。',
  '- 勾选会向上传递：一个 Part 下的 Step 全完成时 Part 自动完成，一个 Work 下的 Part 全完成时 Work 自动完成；用户取消某个 Work 时它下面全部回到未完成。',
  '- 需要在长流程中让用户拍板（继续/不继续、选哪个方案）时，用 `plan_ask`：问题显示在面板顶部，用户点选项后工具返回选择。普通提问仍用内置 `ask_user_question`。',
].join('\n')

/** A request failure carrying the status code the route answers with. */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Resolve the DSH home the same way the harness does, without importing the library. */
function dshHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return join(homedir(), '.dsh')
}

/** Directory holding this plugin's per-session sidecar files. */
function dataDir() {
  return join(dshHome(), 'data', 'dsh-work-plan')
}

/** Path of one sidecar file: `notes-<session>.json`, `ticks-…`, `plan-…`. */
function dataFile(kind, sessionId) {
  return join(dataDir(), `${kind}-${sessionId}.json`)
}

/** Read one JSON sidecar; a missing or unreadable file yields the fallback. */
async function readSidecar(file, fallback) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Write one JSON sidecar, creating the directory when needed. */
async function writeSidecar(file, value) {
  await fsp.mkdir(dataDir(), { recursive: true })
  await fsp.writeFile(file, JSON.stringify(value, null, 2), 'utf8')
}

/** Delete a sidecar; a missing file is not an error. */
async function dropSidecar(file) {
  await fsp.rm(file, { force: true })
}

/**
 * The contents the user ticked in the panel. The session log cannot record who completed an item,
 * so this distinction lives in a sidecar and survives a restart.
 */
async function readTicks(sessionId) {
  const data = await readSidecar(dataFile('ticks', sessionId), null)
  const list = Array.isArray(data?.ticks) ? data.ticks : []
  return new Set(list.filter((item) => typeof item === 'string' && item !== ''))
}

/** Persist the user-ticked contents; an empty set removes the file. */
async function writeTicks(sessionId, ticks) {
  if (ticks.size === 0) return dropSidecar(dataFile('ticks', sessionId))
  return writeSidecar(dataFile('ticks', sessionId), { version: 1, ticks: [...ticks] })
}

/** The contents the user marked with a question mark, kept in its own sidecar. */
async function readQuestions(sessionId) {
  const data = await readSidecar(dataFile('questions', sessionId), null)
  const list = Array.isArray(data?.questions) ? data.questions : []
  return new Set(list.filter((item) => typeof item === 'string' && item !== ''))
}

/** Persist the questioned contents; an empty set removes the file. */
async function writeQuestions(sessionId, questions) {
  if (questions.size === 0) return dropSidecar(dataFile('questions', sessionId))
  return writeSidecar(dataFile('questions', sessionId), { version: 1, questions: [...questions] })
}

/**
 * Mirror of the newest `todo/write` snapshot. The official `todos` projection resets to null when a
 * turn starts, so the panel keeps this copy to show the plan that is still being worked on.
 */
async function readPlan(sessionId) {
  const data = await readSidecar(dataFile('plan', sessionId), null)
  if (!Array.isArray(data?.todos)) return []
  return data.todos
    .filter((item) => typeof item?.content === 'string' && STATUSES.has(item?.status))
    .map((item) => ({ content: item.content, status: item.status }))
}

/** Replace the mirror; an empty list removes the file. */
async function writePlan(sessionId, todos) {
  if (todos.length === 0) return dropSidecar(dataFile('plan', sessionId))
  return writeSidecar(dataFile('plan', sessionId), { version: 1, at: Date.now(), todos })
}

/** Read the notes of one session; a missing or unreadable file is an empty map. */
async function readNotes(sessionId) {
  const data = await readSidecar(dataFile('notes', sessionId), null)
  const notes = data?.notes
  if (typeof notes !== 'object' || notes === null || Array.isArray(notes)) return {}
  const clean = {}
  for (const [key, value] of Object.entries(notes)) {
    if (typeof value === 'string' && value !== '') clean[key] = value
  }
  return clean
}

/** Replace the notes of one session; an empty map removes the file. */
async function writeNotes(sessionId, notes) {
  if (Object.keys(notes).length === 0) return dropSidecar(dataFile('notes', sessionId))
  return writeSidecar(dataFile('notes', sessionId), { version: 1, notes })
}

/**
 * The same notes, read synchronously: the prompt assembly asks for context text on its own
 * schedule and cannot await a file.
 */
function readNotesSync(sessionId) {
  let data
  try {
    data = JSON.parse(readFileSync(dataFile('notes', sessionId), 'utf8'))
  } catch {
    return {}
  }
  const notes = data?.notes
  if (typeof notes !== 'object' || notes === null || Array.isArray(notes)) return {}
  const clean = {}
  for (const [key, value] of Object.entries(notes)) {
    if (typeof value === 'string' && value !== '') clean[key] = value
  }
  return clean
}

/** The mirror of the last snapshot, read synchronously like the notes. */
function readPlanSync(sessionId) {
  let data
  try {
    data = JSON.parse(readFileSync(dataFile('plan', sessionId), 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(data?.todos)) return []
  return data.todos
    .filter((item) => typeof item?.content === 'string' && STATUSES.has(item?.status))
    .map((item) => ({ content: item.content, status: item.status }))
}

/** The user-ticked contents, read synchronously. */
function readTicksSync(sessionId) {
  let data
  try {
    data = JSON.parse(readFileSync(dataFile('ticks', sessionId), 'utf8'))
  } catch {
    return new Set()
  }
  const list = Array.isArray(data?.ticks) ? data.ticks : []
  return new Set(list.filter((item) => typeof item === 'string' && item !== ''))
}

/** The questioned contents, read synchronously. */
function readQuestionsSync(sessionId) {
  let data
  try {
    data = JSON.parse(readFileSync(dataFile('questions', sessionId), 'utf8'))
  } catch {
    return new Set()
  }
  const list = Array.isArray(data?.questions) ? data.questions : []
  return new Set(list.filter((item) => typeof item === 'string' && item !== ''))
}

/** Which layer a todo content belongs to, for the indentation of the context block. */
function layerOfContent(content) {
  const matched = /^\s*(work|part|step|[wpsh])\s*(\d+)/i.exec(content)
  if (matched === null) return 'other'
  const word = matched[1].toLowerCase()
  if (word === 'work' || word === 'w') return 'work'
  if (word === 'part' || word === 'p') return 'part'
  return 'step'
}

/**
 * One runtime-context block: the plan as the panel shows it (statuses, and who ticked), plus the
 * notes the user wrote. The model therefore never has to remember to "look at" the panel — every
 * request starts from the current state.
 */
/** Render the shared plan block for one session. Exported so a test can print exactly what the model gets. */
export function planContext(sessionId) {
  const todos = readPlanSync(sessionId)
  const ticks = readTicksSync(sessionId)
  const questions = readQuestionsSync(sessionId)
  const notes = readNotesSync(sessionId)
  const noteEntries = Object.entries(notes).filter(([key]) => key !== '')
  if (todos.length === 0 && noteEntries.length === 0) return ''

  const lines = [
    '## 我们的待办（右侧「我们的待办」面板，与用户共享）',
    '记号：[ ] 未做 · [~] 进行中 · [x] 你标记完成 · [x·用户] 用户勾完成 · [?] 用户标了疑问',
  ]
  for (const todo of todos.slice(0, 80)) {
    const layer = layerOfContent(todo.content)
    const mark = questions.has(todo.content)
      ? '[?]'
      : todo.status === 'completed'
        ? (ticks.has(todo.content) ? '[x·用户]' : '[x]')
        : todo.status === 'in_progress' ? '[~]' : '[ ]'
    const indent = layer === 'work' ? '' : layer === 'part' ? '  ' : '    '
    lines.push(`${indent}- ${mark} ${todo.content}`)
  }
  if (noteEntries.length > 0) {
    lines.push('用户备注（双方共享；执行时照它做，不要复述、改写或删除）：')
    for (const [content, note] of noteEntries.slice(0, 20)) {
      lines.push(`- ${content}：${note.length > 300 ? `${note.slice(0, 300)}…` : note}`)
    }
  }
  return lines.join('\n')
}

/** Write one JSON answer. */
function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

/** Read and parse a bounded JSON object body. */
async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, 'BODY_TOO_LARGE', '请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new HttpError(400, 'INVALID_BODY', '请求体不是合法 JSON')
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new HttpError(400, 'INVALID_BODY', '请求体必须是 JSON 对象')
  }
  return data
}

/** Read and validate the session id every route needs. */
function sessionOf(value) {
  const sessionId = typeof value === 'string' ? value : ''
  if (!SESSION_RE.test(sessionId)) throw new HttpError(400, 'INVALID_SESSION', '缺少或非法的 sessionId')
  return sessionId
}

/** Accept only the list shape `todo/write` persists. */
function toTodos(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'INVALID_TODOS', 'todos 必须是数组')
  if (raw.length > MAX_ITEMS) throw new HttpError(400, 'INVALID_TODOS', `条目不能超过 ${MAX_ITEMS} 条`)
  const seen = new Set()
  const todos = []
  for (const item of raw) {
    const content = typeof item?.content === 'string' ? item.content.trim() : ''
    if (content === '') throw new HttpError(400, 'INVALID_TODOS', 'content 必须是非空字符串')
    if (content.length > MAX_CONTENT) throw new HttpError(400, 'INVALID_TODOS', 'content 过长')
    if (seen.has(content)) throw new HttpError(400, 'INVALID_TODOS', `重复的 content：${content}`)
    seen.add(content)
    if (!STATUSES.has(item?.status)) throw new HttpError(400, 'INVALID_TODOS', `非法状态：${String(item?.status)}`)
    todos.push({ content, status: item.status })
  }
  return todos
}

/**
 * Flatten a three-level plan into the canonical `todo/write` items the panel groups by prefix.
 * A completed parent forces its children completed, so the panel never shows a checked Work with
 * unchecked Parts under it.
 * @returns the snapshot items plus per-level counters.
 */
function flattenPlan(rawWorks) {
  if (!Array.isArray(rawWorks) || rawWorks.length === 0) {
    throw new HttpError(400, 'INVALID_PLAN', 'works 必须是非空数组')
  }
  const todos = []
  const seen = new Set()
  const counts = { works: 0, parts: 0, steps: 0 }
  const push = (content, status) => {
    const text = String(content ?? '').trim()
    if (text === '') throw new HttpError(400, 'INVALID_PLAN', '标题不能为空')
    if (text.length > MAX_CONTENT) throw new HttpError(400, 'INVALID_PLAN', '标题过长')
    if (seen.has(text)) throw new HttpError(400, 'INVALID_PLAN', `重复条目：${text}`)
    seen.add(text)
    todos.push({ content: text, status: STATUSES.has(status) ? status : 'pending' })
  }
  const statusOf = (node, inherited) => (inherited === 'completed'
    ? 'completed'
    : STATUSES.has(node?.status) ? node.status : 'pending')
  const list = (value) => (Array.isArray(value) ? value : [])

  for (const [workIndex, work] of list(rawWorks).slice(0, 40).entries()) {
    const workStatus = statusOf(work, 'pending')
    push(`Work${workIndex + 1} · ${work?.title}`, workStatus)
    counts.works += 1
    for (const [partIndex, part] of list(work?.parts).slice(0, 40).entries()) {
      const partStatus = statusOf(part, workStatus)
      push(`Part${partIndex + 1} · ${part?.title}`, partStatus)
      counts.parts += 1
      for (const [stepIndex, step] of list(part?.steps).slice(0, 40).entries()) {
        push(`Step${stepIndex + 1} · ${step?.title}`, statusOf(step, partStatus))
        counts.steps += 1
      }
    }
  }
  if (todos.length > MAX_ITEMS) throw new HttpError(400, 'INVALID_PLAN', `条目不能超过 ${MAX_ITEMS} 条`)
  return { todos, counts }
}

/**
 * Questions the model parked on the panel, one queue per Session. The tool call waits here until
 * the user clicks an option (or the turn is interrupted).
 */
const pendingAsks = new Map()

/** How long a parked question waits before it hands the turn back. */
const ASK_TIMEOUT_MS = 15 * 60 * 1000

/** The queue of one Session, created on first use. */
function askQueue(sessionId) {
  let queue = pendingAsks.get(sessionId)
  if (queue === undefined) {
    queue = []
    pendingAsks.set(sessionId, queue)
  }
  return queue
}

/** Options the panel renders: the caller's list, else the preset pair. */
function askOptions(raw, kind) {
  const given = Array.isArray(raw)
    ? raw.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
    : []
  if (given.length >= 2) return given.slice(0, 4)
  return kind === 'yesno' ? ['是', '不是'] : ['同意', '不同意']
}

/** Route handler wrapper: header check plus JSON failures. */function route(ctx, handler) {
  return async (req, res) => {
    try {
      if (req.headers[HEADER] !== '1') throw new HttpError(403, 'FORBIDDEN', `缺少 ${HEADER} 头`)
      await handler(req, res)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      sendJson(res, status, {
        error: {
          code: error instanceof HttpError ? error.code : 'INTERNAL',
          message: String(error?.message ?? error),
        },
      })
    }
  }
}

/** Mount the convention section and the three routes. */
export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'work-plan:convention',
      order: SECTION_ORDER,
      text: CONVENTION,
      interpolate: false,
    }),
    'work-plan: todo numbering convention',
  )

  // The plan and the notes are shared: the model reads them as runtime context on every request.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'work-plan:plan',
    order: 125,
    text: (context) => {
      const agent = context.agent
      if (agent === undefined) return ''
      return planContext(String(agent.session.id))
    },
  }), 'work-plan: shared plan context')

  // The structured write path: the three levels are the schema, so the panel's grouping is
  // guaranteed instead of depending on a convention the model might skip.
  ctx.effect(() => ctx.tools.register({
    name: 'plan_write',
    description: '重写「我们的待办」清单：三级结构 Work → Part → Step，整表替换。'
      + 'Step 只写用户必须亲手执行的动作（点按钮/扫码/跑命令），一条一个动作并带上可直接照做的命令或路径；'
      + 'Part 是你自己执行的事。父项 completed 时子项也必须 completed。',
    parameters: {
      works: {
        type: 'array',
        required: true,
        description: '完整计划，整表替换',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string', required: true, description: '工作块标题' },
            status: {
              type: 'string',
              enum: ['pending', 'in_progress', 'completed'],
              description: '默认 pending',
            },
            parts: {
              type: 'array',
              description: '这块工作下的子任务',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  title: { type: 'string', required: true, description: '子任务标题' },
                  status: {
                    type: 'string',
                    enum: ['pending', 'in_progress', 'completed'],
                    description: '默认 pending',
                  },
                  steps: {
                    type: 'array',
                    description: '需要用户亲手执行的步骤',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        title: { type: 'string', required: true, description: '一句话动作，带命令/路径' },
                        status: {
                          type: 'string',
                          enum: ['pending', 'in_progress', 'completed'],
                          description: '默认 pending',
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          works: { type: 'integer' },
          parts: { type: 'integer' },
          steps: { type: 'integer' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Updated plan: ${value.works} works, ${value.parts} parts, ${value.steps} steps.`,
      }],
    },
    execute(args, exec) {
      const { todos, counts } = flattenPlan(args.works)
      if (exec.agent === undefined) throw new Error('plan_write requires an owning agent session')
      exec.agent.session.append('todo/write', { todos })
      return Promise.resolve(counts)
    },
  }), 'work-plan: plan tool')

  // Mirror every accepted snapshot, whoever wrote it, so a cleared projection still has a plan.
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event?.type !== 'todo/write') return
    const todos = Array.isArray(event.data?.todos) ? event.data.todos : []
    writePlan(String(session.id), todos).catch(() => { /* a mirror is best effort */ })
  }), 'work-plan: plan mirror')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_TOGGLE,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'POST') throw new HttpError(405, 'METHOD', '只接受 POST')
      const body = await readJson(req)
      const sessionId = sessionOf(body.sessionId)
      const todos = toTodos(body.todos)
      const agent = ctx.agents.get(sessionId)
      if (agent === undefined) throw new HttpError(404, 'NOT_FOUND', '会话当前不在运行')
      agent.session.append('todo/write', { todos })

      const ticks = await readTicks(sessionId)
      const changed = body.changed
      const changes = Array.isArray(changed) ? changed : (changed === null || typeof changed !== 'object' ? [] : [changed])
      for (const change of changes) {
        if (change === null || typeof change !== 'object' || typeof change.content !== 'string') continue
        if (change.status === 'completed') ticks.add(change.content)
        else ticks.delete(change.content)
      }
      // Forget completions of items the list no longer carries.
      const live = new Set(todos.map(todo => todo.content))
      for (const content of [...ticks]) if (!live.has(content)) ticks.delete(content)
      await writeTicks(sessionId, ticks)

      sendJson(res, 200, { ok: true, count: todos.length, ticks: [...ticks] })
    }),
  }), 'work-plan: toggle route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_STATE,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'GET') throw new HttpError(405, 'METHOD', '只接受 GET')
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sessionId = sessionOf(url.searchParams.get('sessionId'))
      sendJson(res, 200, {
        ok: true,
        ticks: [...await readTicks(sessionId)],
        questions: [...await readQuestions(sessionId)],
        notes: await readNotes(sessionId),
        plan: await readPlan(sessionId),
      })
    }),
  }), 'work-plan: state route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_NOTE,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'POST') throw new HttpError(405, 'METHOD', '只接受 POST')
      const body = await readJson(req)
      const sessionId = sessionOf(body.sessionId)
      const content = typeof body.content === 'string' ? body.content.trim() : ''
      if (content === '' || content.length > MAX_CONTENT) throw new HttpError(400, 'INVALID_CONTENT', '非法 content')
      const note = typeof body.note === 'string' ? body.note.trim() : ''
      if (note.length > MAX_NOTE) throw new HttpError(400, 'NOTE_TOO_LONG', `备注不能超过 ${MAX_NOTE} 字`)
      const notes = await readNotes(sessionId)
      if (note === '') delete notes[content]
      else notes[content] = note
      await writeNotes(sessionId, notes)
      sendJson(res, 200, { ok: true, notes })
    }),
  }), 'work-plan: note route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_FLAG,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'POST') throw new HttpError(405, 'METHOD', '只接受 POST')
      const body = await readJson(req)
      const sessionId = sessionOf(body.sessionId)
      const content = typeof body.content === 'string' ? body.content.trim() : ''
      if (content === '' || content.length > MAX_CONTENT) throw new HttpError(400, 'INVALID_CONTENT', '非法 content')
      const questions = await readQuestions(sessionId)
      if (body.question === true) questions.add(content)
      else questions.delete(content)
      await writeQuestions(sessionId, questions)
      sendJson(res, 200, { ok: true, questions: [...questions] })
    }),
  }), 'work-plan: flag route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_PENDING,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'GET') throw new HttpError(405, 'METHOD', '只接受 GET')
      const url = new URL(req.url ?? '/', 'http://localhost')
      const sessionId = sessionOf(url.searchParams.get('sessionId'))
      const head = (pendingAsks.get(sessionId) ?? [])[0]
      sendJson(res, 200, head === undefined
        ? { ok: true, question: null }
        : { ok: true, question: { id: head.id, question: head.question, options: head.options, at: head.at } })
    }),
  }), 'work-plan: pending route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_ANSWER,
    handler: route(ctx, async (req, res) => {
      if (req.method !== 'POST') throw new HttpError(405, 'METHOD', '只接受 POST')
      const body = await readJson(req)
      const sessionId = sessionOf(body.sessionId)
      const id = typeof body.id === 'string' ? body.id : ''
      const choice = typeof body.choice === 'string' ? body.choice : ''
      const entry = (pendingAsks.get(sessionId) ?? []).find((item) => item.id === id)
      if (entry === undefined) throw new HttpError(404, 'NOT_FOUND', '这个问题已经回答或已失效')
      if (!entry.options.includes(choice)) throw new HttpError(400, 'INVALID_CHOICE', '选项不在范围内')
      entry.settle({ choice })
      sendJson(res, 200, { ok: true, choice })
    }),
  }), 'work-plan: answer route')

  // A yes/no gate for long runs: the question appears at the top of the panel and the tool call
  // parks until the user clicks an option.
  ctx.effect(() => ctx.tools.register({
    name: 'plan_ask',
    description: '在长流程里向用户要一个决定（同意/不同意、是/不是，或 2–4 个自定义选项）：问题显示在右侧「我们的待办」面板顶部，用户点一个选项后本调用返回他选的那一项。'
      + '只用于大量工作过程中的关键分叉（要不要继续、选哪个方案、是否接受某个结果）。'
      + '普通提问、缺参数、需要多选或自由文本时，请用内置的 ask_user_question，不要用本工具。',
    parameters: {
      question: { type: 'string', required: true, description: '给用户的一句话问题' },
      kind: {
        type: 'string',
        enum: ['agree', 'yesno'],
        description: '预设选项：agree = 同意/不同意（默认），yesno = 是/不是',
      },
      options: {
        type: 'array',
        description: '自定义 2–4 个选项，优先于 kind',
        items: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { choice: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: `用户选择：${value.choice}` }],
    },
    execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('plan_ask 需要所属会话')
      const question = String(args?.question ?? '').trim()
      if (question === '') throw new Error('question 不能为空')
      const options = askOptions(args?.options, args?.kind)
      const sessionId = String(agent.session.id)

      // Guard 1: one question at a time. A second card would queue behind an invisible one.
      if ((pendingAsks.get(sessionId) ?? []).length > 0) {
        throw new Error('这个会话已经有一个待回答的问题，等用户点完再问')
      }
      // Guard 2: this tool belongs to a running plan. Without one, ask_user_question is the
      // right surface — that keeps the "ordinary question" path out of the todo panel.
      if (readPlanSync(sessionId).length === 0) {
        throw new Error('还没有计划：先用 plan_write 写出 Work/Part/Step，再在长流程里用 plan_ask；普通提问请用 ask_user_question')
      }

      return new Promise((resolve, reject) => {
        let settled = false
        const entry = { id: randomUUID(), question, options, at: Date.now() }
        const timer = setTimeout(() => { fail(`用户没有回答：等待超过 ${ASK_TIMEOUT_MS / 60000} 分钟`) }, ASK_TIMEOUT_MS)
        if (typeof timer.unref === 'function') timer.unref()

        function cleanup() {
          clearTimeout(timer)
          exec.signal?.removeEventListener('abort', onAbort)
          const queue = pendingAsks.get(sessionId)
          if (queue !== undefined) {
            const index = queue.indexOf(entry)
            if (index >= 0) queue.splice(index, 1)
            if (queue.length === 0) pendingAsks.delete(sessionId)
          }
        }

        function fail(message) {
          if (settled) return
          settled = true
          cleanup()
          reject(new Error(message))
        }

        function onAbort() {
          fail('用户没有回答：这一轮被中断')
        }

        entry.settle = (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        }

        exec.signal?.addEventListener('abort', onAbort, { once: true })
        askQueue(sessionId).push(entry)
      })
    },
  }), 'work-plan: ask tool')
}
