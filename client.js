window.__ModuleLoader__.load({
  id: 'dsh-work-plan',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** This implementation's identity in the right-Sidebar tab system. */
    const TAB_ID = 'dsh-work-plan'
    /** Page kind opened by the guide entry. */
    const KIND = 'workplan'
    /** Everything the user reads. */
    const TITLE = '我们的待办'
    /** Host routes. */
    const ROUTE_TOGGLE = '/work-plan/toggle'
    const ROUTE_NOTE = '/work-plan/note'
    const ROUTE_FLAG = '/work-plan/flag'
    const ROUTE_STATE = '/work-plan/state'
    const ROUTE_PENDING = '/work-plan/pending'
    const ROUTE_ANSWER = '/work-plan/answer'
    /** Header marking a request as this panel's own. */
    const HEADER = 'x-dsh-work-plan'
    /** Where the collapsed Work/Part keys live; browser-local, like the Sidebar's own layout. */
    const COLLAPSE_KEY = 'dsh-work-plan.collapsed.v1'

    // ---------------------------------------------------------------- parsing

    /**
     * `Work1 · 环境准备` / `Part2 - 装依赖` / `Step3: 在终端执行 pnpm i`.
     * Single letters stay accepted (W/P/H/S) for lists written before the rename.
     */
    const ITEM_RE = /^\s*(work|part|step|[wpsh])\s*(\d+)\s*[·•.:：\-–—|]?\s*([\s\S]*)$/i

    const LABELS = { work: 'Work', part: 'Part', step: 'Step' }

    /** Split one todo content into `{ kind, ref, title }`. */
    function parseContent(content) {
      const text = typeof content === 'string' ? content : ''
      const matched = ITEM_RE.exec(text)
      if (!matched) return { kind: 'other', ref: '', title: text }
      const word = matched[1].toLowerCase()
      const kind = word === 'work' || word === 'w'
        ? 'work'
        : word === 'part' || word === 'p' ? 'part' : 'step'
      return { kind, ref: LABELS[kind] + matched[2], title: matched[3] || text }
    }

    /**
     * Fold the flat `todos` list into Work → Part → Step. A Part belongs to the nearest Work above
     * it, a Step to the nearest Part above it; anything before the first Work collects in an
     * unnamed group so no entry is ever lost.
     */
    function buildTree(todos) {
      const works = []
      let work = null
      let part = null
      const ensureWork = () => {
        if (work === null) {
          work = { kind: 'work', ref: '', title: '未分组', status: null, content: '', parts: [], loose: [] }
          works.push(work)
        }
        return work
      }
      for (const todo of todos) {
        const parsed = parseContent(todo.content)
        const item = { ...parsed, content: todo.content, status: todo.status }
        if (item.kind === 'work') {
          work = { ...item, parts: [], loose: [] }
          works.push(work)
          part = null
          continue
        }
        const owner = ensureWork()
        if (item.kind === 'part') {
          part = { ...item, steps: [] }
          owner.parts.push(part)
          continue
        }
        if (item.kind === 'step' && part !== null) {
          part.steps.push(item)
          continue
        }
        owner.loose.push(item)
      }
      return works
    }

    /** Counters over one part's steps. */
    function partCounts(part) {
      let done = 0
      for (const step of part.steps) if (step.status === 'completed') done += 1
      return { done, total: part.steps.length }
    }

    /** Counters over everything below one work block. */
    function workCounts(work) {
      let done = 0
      let total = 0
      for (const part of work.parts) {
        for (const step of part.steps) {
          total += 1
          if (step.status === 'completed') done += 1
        }
      }
      for (const item of work.loose) {
        total += 1
        if (item.status === 'completed') done += 1
      }
      return { done, total }
    }

    /** Counters over the whole plan. */
    function planCounts(works) {
      let done = 0
      let total = 0
      let steps = 0
      let other = 0
      for (const work of works) {
        const counts = workCounts(work)
        done += counts.done
        total += counts.total
        for (const part of work.parts) for (const step of part.steps) if (step.status !== 'completed') steps += 1
        for (const item of work.loose) {
          if (item.kind === 'step' && item.status !== 'completed') steps += 1
          if (item.kind === 'other') other += 1
        }
      }
      return { done, total, steps, other }
    }

    /** Parent/child links over one built tree, keyed by todo content. */
    function linkTree(works) {
      const parentOf = new Map()
      const childrenOf = new Map()
      for (const work of works) {
        const kids = []
        for (const part of work.parts) {
          if (part.content !== '') {
            parentOf.set(part.content, work.content)
            kids.push(part.content)
          }
          childrenOf.set(part.content, part.steps.map((step) => step.content))
          for (const step of part.steps) {
            if (step.content !== '') parentOf.set(step.content, part.content)
          }
        }
        for (const item of work.loose) {
          if (item.content !== '') {
            parentOf.set(item.content, work.content)
            kids.push(item.content)
          }
        }
        childrenOf.set(work.content, kids)
      }
      return { parentOf, childrenOf }
    }

    /**
     * Apply one click and let it travel through the tree: a parent reads completed exactly when
     * every child is completed, and completing or clearing a parent does the same to everything
     * below it.
     * @returns the whole next list plus the items whose status changed.
     */
    function nextPlan(todos, works, target, completed) {
      const status = new Map(todos.map((todo) => [todo.content, todo.status]))
      const { parentOf, childrenOf } = linkTree(works)
      const changes = []
      const write = (content, value) => {
        if (content === '' || !status.has(content)) return
        if (status.get(content) === value) return
        status.set(content, value)
        changes.push({ content, status: value })
      }
      const paint = (content, value) => {
        write(content, value)
        for (const child of childrenOf.get(content) ?? []) paint(child, value)
      }

      paint(target, completed ? 'completed' : 'pending')

      let cursor = parentOf.get(target)
      while (cursor !== undefined && cursor !== '') {
        const kids = childrenOf.get(cursor) ?? []
        if (kids.length > 0) {
          write(cursor, kids.every((kid) => status.get(kid) === 'completed') ? 'completed' : 'pending')
        }
        cursor = parentOf.get(cursor)
      }

      return {
        todos: todos.map((todo) => ({ content: todo.content, status: status.get(todo.content) ?? todo.status })),
        changes,
      }
    }

    /** One request to a host route; rejects with the host's own message. */
    async function call(method, route, body, query) {
      const url = query === undefined ? route : `${route}?${query}`
      const res = await fetch(url, {
        method,
        headers: body === undefined
          ? { [HEADER]: '1' }
          : { 'content-type': 'application/json', [HEADER]: '1' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`)
      return data
    }

    // ----------------------------------------------------------------- styles

    /* Every size is derived from the host's own text size, so the panel follows the
       Settings → Appearance → font size stepper instead of a fixed px guess. */
    const CSS = `
.wp-shell{container-type:inline-size;height:100%;width:100%}
.wp-root{--wp-fs:var(--dsh-content-font-size,14px);--wp-chev-w:calc((var(--wp-fs) + .5px) * 1.6);--wp-box-w:calc(var(--wp-fs) + 7px);--wp-gap:8px;--wp-row-pad:7px;--wp-step-base:calc(var(--wp-fs) * 1.55);--wp-step-nudge:0px;--wp-hover:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);--wp-hover-strong:color-mix(in srgb, var(--dsw-alias-label-primary) 15%, transparent);height:100%;overflow:auto;box-sizing:border-box;padding:12px 14px 22px;font-size:var(--wp-fs);line-height:1.6;color:var(--dsw-alias-label-primary)}
.wp-head{display:flex;align-items:center;flex-wrap:wrap;gap:9px;row-gap:6px;padding:2px 2px 12px;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-base)}
.wp-title{font-size:calc(var(--wp-fs) + 1px);font-weight:600;white-space:nowrap}
.wp-stale{flex:none;height:1.5em;line-height:1.5em;padding:0 7px;border-radius:999px;font-size:calc(var(--wp-fs) - 4px);color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary);white-space:nowrap}
.wp-progress{font-size:calc(var(--wp-fs) - 1px);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.wp-toggle{flex:none;margin-left:auto;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:calc(var(--wp-fs) - 1.5px);padding:3px 11px;border-radius:999px;cursor:pointer;white-space:nowrap}
.wp-toggle:hover{color:var(--dsw-alias-label-primary);background:var(--wp-hover)}
.wp-toggle:active{background:var(--wp-hover-strong)}
.wp-toggle[aria-pressed="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
.wp-error{margin:0 0 10px;padding:7px 10px;border-radius:8px;font-size:calc(var(--wp-fs) - 1.5px);line-height:1.5;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-error-primary)}
.wp-work{margin:0 0 12px}
.wp-work+.wp-work{padding-top:14px}
.wp-workhead{display:flex;align-items:flex-start;flex-wrap:wrap;gap:8px;row-gap:4px;padding:4px 2px 7px}
.wp-workref{flex:none;font-size:calc(var(--wp-fs) - 1px);font-weight:700;letter-spacing:.03em;color:var(--dsw-alias-brand-primary);line-height:1.5}
.wp-worktitle{flex:1 1 8em;min-width:0;font-size:calc(var(--wp-fs) + 2.5px);font-weight:650;line-height:1.35;overflow-wrap:anywhere;white-space:normal}
.wp-count{flex:none;font-size:calc(var(--wp-fs) - 1.5px);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.wp-parts{display:flex;flex-direction:column;gap:10px;margin-left:0;padding-left:18px}
.wp-part{}
.wp-part+.wp-part{padding-top:12px}
.wp-parthead{display:flex;align-items:flex-start;flex-wrap:wrap;gap:var(--wp-gap);row-gap:3px;padding:2px 2px 3px}
.wp-partref{flex:none;font-size:calc(var(--wp-fs) - 2px);font-weight:600;color:var(--dsw-alias-label-secondary);line-height:1.7}
.wp-parttitle{flex:1 1 6em;min-width:0;font-size:calc(var(--wp-fs) + .5px);font-weight:600;overflow-wrap:anywhere;white-space:normal}
.wp-steps{display:flex;flex-direction:column;gap:2px;margin-left:0;padding-left:calc(var(--wp-chev-w) + 2 * var(--wp-gap) + var(--wp-box-w) + var(--wp-step-base) + var(--wp-step-nudge))}
.wp-item{display:flex;gap:9px;align-items:flex-start;padding:5px 7px;border-radius:7px;border:1px solid transparent}
.wp-item:hover{background:var(--wp-hover)}
.wp-item[data-busy="true"]{opacity:.55}
.wp-box{flex:none;box-sizing:border-box;width:var(--wp-box-w);height:var(--wp-box-w);margin-top:.15em;padding:0;border:1.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:transparent;font:inherit;font-size:calc(var(--wp-fs) - 2px);line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer}
.wp-box:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
.wp-box:disabled{cursor:default}
.wp-box[aria-checked="true"][data-done-by="ai"]{background:#2f7fe0;border-color:#2f7fe0;color:#fff}
.wp-box[aria-checked="true"][data-done-by="human"]{background:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary);color:#fff}
.wp-box[data-status="in_progress"]{border-color:#2f7fe0;border-width:2px}
.wp-box[data-status="in_progress"]::after{content:"";width:.42em;height:.42em;border-radius:50%;background:#2f7fe0}
.wp-box:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wp-text{flex:1;min-width:0;overflow-wrap:anywhere}
.wp-item[data-status="completed"] .wp-text{color:var(--dsw-alias-label-secondary);text-decoration:line-through}
.wp-iref{font-size:calc(var(--wp-fs) - 2px);font-weight:600;margin-right:6px;color:var(--dsw-alias-label-secondary)}
.wp-step{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
.wp-step .wp-iref{color:var(--dsw-alias-brand-primary)}
.wp-tag{flex:none;height:1.2em;line-height:1.2em;padding:0 7px;border-radius:999px;font-size:calc(var(--wp-fs) - 3px);background:var(--dsw-alias-brand-primary);color:#fff}
.wp-notebtn{flex:none;width:1.5em;height:1.5em;padding:0;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:calc(var(--wp-fs) - 2px);line-height:1;cursor:pointer;opacity:0}
.wp-item:hover .wp-notebtn,.wp-parthead:hover .wp-notebtn,.wp-workhead:hover .wp-notebtn,.wp-notebtn-on{opacity:1}
.wp-notebtn:hover{background:var(--wp-hover);color:var(--dsw-alias-label-primary)}
.wp-notebtn-on{color:var(--dsw-alias-brand-primary)}
.wp-note{margin:2px 0 4px 1.7em;padding:5px 8px;border-radius:6px;font-size:calc(var(--wp-fs) - 1.5px);line-height:1.55;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border-left:2px solid var(--dsw-alias-border-l2);white-space:pre-wrap;overflow-wrap:anywhere}
.wp-noteedit{margin:2px 0 4px 1.7em}
.wp-noteinput{width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:calc(var(--wp-fs) - 1.5px);line-height:1.5;resize:vertical}
.wp-noteinput:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.wp-empty{padding:16px 6px;color:var(--dsw-alias-label-secondary);font-size:calc(var(--wp-fs) - 1px);line-height:1.8}
.wp-empty code{padding:0 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-size:calc(var(--wp-fs) - 2px)}
.wp-note-foot{padding:2px 2px 0;font-size:calc(var(--wp-fs) - 2px);color:var(--dsw-alias-label-secondary)}
.wp-note-warn{color:var(--dsw-alias-state-warn-primary)}
.wp-legend{display:flex;gap:12px;flex-wrap:wrap;padding:5px 2px 0;font-size:calc(var(--wp-fs) - 2.5px);color:var(--dsw-alias-label-secondary)}
.wp-legend-dot{display:inline-block;width:1.15em;height:1.15em;line-height:1.15em;text-align:center;border-radius:3px;color:#fff;font-size:.92em;margin-right:4px}
.wp-legend-ai{background:#2f7fe0}
.wp-legend-hu{background:var(--dsw-alias-state-success-primary)}
.wp-box[data-question="true"]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary);background:transparent;font-weight:700}
.wp-box[data-question="true"][aria-checked="true"]{background:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary);color:#1b1b1b}
.wp-legend-run{color:#2f7fe0;background:transparent}
.wp-legend-q{color:var(--dsw-alias-state-warn-primary);background:transparent;font-weight:700}
.wp-ask{margin:0 0 12px;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-warn-primary)}
.wp-ask-q{display:flex;gap:8px;align-items:flex-start;font-size:calc(var(--wp-fs) + .5px);line-height:1.55}
.wp-ask-mark{flex:none;width:1.35em;height:1.35em;line-height:1.35em;text-align:center;border-radius:50%;background:var(--dsw-alias-state-warn-primary);color:#1b1b1b;font-weight:700;font-size:calc(var(--wp-fs) - 2px);margin-top:.1em}
.wp-ask-opts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.wp-ask-opt{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:calc(var(--wp-fs) - .5px);padding:5px 14px;border-radius:999px;cursor:pointer}
.wp-ask-opt:hover{background:var(--wp-hover);border-color:var(--dsw-alias-brand-primary)}
.wp-ask-opt:active{background:var(--wp-hover-strong)}
.wp-ask-opt:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wp-chev{flex:none;width:var(--wp-chev-w);height:var(--wp-chev-w);padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:calc(var(--wp-fs) + .5px);line-height:1.4;cursor:pointer}
.wp-chev:hover{background:var(--wp-hover);color:var(--dsw-alias-label-primary)}
.wp-chev:active{background:var(--wp-hover-strong)}
.wp-chev:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.wp-hbtn{--wp-fs:var(--dsh-content-font-size,14px);--wp-hover:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);--wp-hover-strong:color-mix(in srgb, var(--dsw-alias-label-primary) 15%, transparent);display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:calc(var(--wp-fs) + 1px);cursor:pointer}
.wp-hbtn:hover{background:var(--wp-hover);color:var(--dsw-alias-label-primary)}
.wp-hbtn:active{background:var(--wp-hover-strong)}
.wp-hbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.wp-hbtn-glyph{line-height:1;font-size:calc(var(--wp-fs) + 2px)}
.wp-hbtn-count{min-width:17px;padding:0 4px;border-radius:999px;background:var(--wp-hover-strong);color:var(--dsw-alias-label-secondary);font-size:calc(var(--wp-fs) - 3px);line-height:17px;text-align:center}
@media (prefers-reduced-motion: no-preference){.wp-box::after{transition:background .12s ease}}
@container (max-width: 340px){
.wp-root{padding:10px 9px 18px;--wp-step-base:calc(var(--wp-fs) * 1.25)}
.wp-parts{margin-left:0;padding-left:13px;gap:9px}
.wp-steps{margin-left:10px}
.wp-worktitle{font-size:calc(var(--wp-fs) + 2px)}
.wp-notebtn{opacity:1}
.wp-note,.wp-noteedit{margin-left:1.4em}
}
@container (max-width: 250px){
.wp-root{padding:8px 7px 16px;--wp-step-base:calc(var(--wp-fs) * 1.05)}
.wp-parts{margin-left:0;padding-left:10px}
.wp-steps{margin-left:6px}
.wp-head{gap:6px}
.wp-toggle{font-size:calc(var(--wp-fs) - 2px);padding:2px 9px}
.wp-item{gap:7px;padding:5px 5px}
.wp-note,.wp-noteedit{margin-left:.5em}
}
`

    /** One style sheet per mounted view; unmounting removes it. */
    function StyleSheet() {
      return h('style', { 'data-work-plan': '' }, CSS)
    }

    // ------------------------------------------------------------- components

    /** The compact status control: left click completes, right click flags a question. */
    function CheckBox({ item, doneBy, questioned, onToggle, onQuestion, disabled }) {
      const checked = item.status === 'completed'
      const glyph = checked ? '✓' : questioned ? '?' : null
      const title = questioned
        ? '已标记疑问（右键取消）'
        : checked
          ? (doneBy === 'human' ? '你勾的，点一下取消 · 右键标疑问' : 'AI 完成的，点一下取消 · 右键标疑问')
          : item.status === 'in_progress'
            ? '进行中：模型正在做这一步 · 右键标疑问'
            : '点一下标记完成 · 右键标记疑问'
      return h('button', {
        type: 'button',
        className: 'wp-box',
        role: 'checkbox',
        'aria-checked': checked ? 'true' : 'false',
        'data-status': item.status,
        'data-done-by': checked && !questioned ? doneBy : undefined,
        'data-question': questioned ? 'true' : undefined,
        title,
        'aria-label': questioned
          ? `取消「${item.title}」的疑问`
          : checked ? `把「${item.title}」标记为未完成` : `把「${item.title}」标记为已完成`,
        disabled: disabled ? true : undefined,
        onClick: () => { onToggle(item) },
        onContextMenu: (event) => {
          event.preventDefault()
          if (!disabled) onQuestion(item)
        },
      }, glyph)
    }

    /** Header utility: opens (or reveals) the panel and shows how many entries the plan has. */
    function makeHeaderButton(ctx) {
      return function HeaderButton(props) {
        const read = typeof props.useProjection === 'function' ? props.useProjection : null
        const value = read === null ? null : read('todos')
        const count = Array.isArray(value) ? value.length : 0
        return h(React.Fragment, null,
          h(StyleSheet),
          h('button', {
            type: 'button',
            className: 'wp-hbtn',
            title: TITLE,
            'aria-label': `打开${TITLE}`,
            onClick: () => {
              try {
                ctx.sidebarRight.openTab(KIND)
              } catch { /* no session on screen */ }
            },
          },
          h('span', { className: 'wp-hbtn-glyph', 'aria-hidden': true }, '☑'),
          count > 0 ? h('span', { className: 'wp-hbtn-count' }, String(count)) : null))
      }
    }

    /** Collapse control for one Work or Part. */    function Chevron({ collapsed, label, onClick }) {
      return h('button', {
        type: 'button',
        className: 'wp-chev',
        'aria-expanded': collapsed ? 'false' : 'true',
        'aria-label': label,
        title: label,
        onClick,
      }, collapsed ? '▸' : '▾')
    }

    /** Note affordance: a pencil when a note exists, a plus when it does not. */
    function NoteButton({ hasNote, onClick }) {
      return h('button', {
        type: 'button',
        className: hasNote ? 'wp-notebtn wp-notebtn-on' : 'wp-notebtn',
        title: hasNote ? '编辑备注' : '添加备注',
        'aria-label': hasNote ? '编辑备注' : '添加备注',
        onClick,
      }, hasNote ? '✎' : '＋')
    }

    /** Inline note editor: blur or Ctrl/Cmd+Enter saves, Escape discards. */
    function NoteEditor({ initial, onSave, onCancel }) {
      const [text, setText] = React.useState(initial)
      const discarded = React.useRef(false)
      const area = React.useRef(null)
      React.useEffect(() => {
        if (area.current !== null) {
          area.current.focus()
          area.current.setSelectionRange(area.current.value.length, area.current.value.length)
        }
      }, [])
      return h('div', { className: 'wp-noteedit' },
        h('textarea', {
          ref: area,
          className: 'wp-noteinput',
          rows: 2,
          value: text,
          placeholder: '给自己记一句：失焦或 Ctrl+Enter 保存，Esc 取消',
          onChange: (event) => { setText(event.target.value) },
          onBlur: () => { if (!discarded.current) onSave(text) },
          onKeyDown: (event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              discarded.current = true
              onCancel()
              return
            }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              event.currentTarget.blur()
            }
          },
        }))
    }

    /** The right-Sidebar tab body. */
    function WorkPlanBody(props) {
      const [onlyHuman, setOnlyHuman] = React.useState(false)
      const [overrides, setOverrides] = React.useState({})
      const [busy, setBusy] = React.useState({})
      const [error, setError] = React.useState('')
      const [notes, setNotes] = React.useState({})
      const [ticks, setTicks] = React.useState({})
      const [questions, setQuestions] = React.useState({})
      const [ask, setAsk] = React.useState(null)
      const [plan, setPlan] = React.useState([])
      const [editing, setEditing] = React.useState(null)
      const [collapsed, setCollapsed] = React.useState(() => {
        try {
          const parsed = JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '{}')
          return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
        } catch {
          return {}
        }
      })

      // 折叠状态按「会话 + 条目位置」记账，否则 A 会话折起来的 Work1 会把 B 会话的也折起来。
      const toggleCollapse = (key) => {
        setCollapsed((current) => {
          const scoped = `${sessionId}|${key}`
          const next = { ...current, [scoped]: current[scoped] !== true }
          try {
            localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
          } catch { /* storage is optional */ }
          return next
        })
      }

      const read = typeof props.useProjection === 'function' ? props.useProjection : null
      const value = read === null ? null : read('todos')
      const liveList = Array.isArray(value) ? value : []
      // `todos` resets to null when a turn starts; the host mirrors the last snapshot so the plan
      // stays on screen instead of blanking between turns.
      const usingMirror = liveList.length === 0 && plan.length > 0
      const todos = usingMirror ? plan : liveList
      // 本轮模型是否真的写过一次清单；没写过就说明屏上是上一轮的计划。
      const [liveWrote, setLiveWrote] = React.useState(false)
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const readOnly = sessionId === ''

      // 切换会话时必须立刻清空上一个会话的显示状态：否则新会话自己的查询还没回来之前，
      // 面板会拿旧值先画一帧；新会话本来没有清单时，旧清单会一直挂着（看起来像"串会话"）。
      React.useEffect(() => {
        setPlan([])
        setTicks({})
        setQuestions({})
        setNotes({})
        setOverrides({})
        setBusy({})
        setError('')
        setAsk(null)
        setEditing(null)
        setLiveWrote(false)
      }, [sessionId])

      // Opening a Session replays its projection in more than one frame; hold the "no plan yet"
      // state for a beat so the panel does not flash an empty body before the first frame lands.
      const [settled, setSettled] = React.useState(false)
      React.useEffect(() => {
        setSettled(false)
        const id = setTimeout(() => setSettled(true), 300)
        return () => clearTimeout(id)
      }, [sessionId])

      React.useEffect(() => {
        if (readOnly) return undefined
        let alive = true
        call('GET', ROUTE_STATE, undefined, `sessionId=${encodeURIComponent(sessionId)}`)
          .then((data) => {
            if (!alive) return
            const nextTicks = {}
            for (const content of data.ticks ?? []) nextTicks[content] = true
            setTicks(nextTicks)
            setQuestions(Object.fromEntries((data.questions ?? []).map((content) => [content, true])))
            setNotes(data.notes ?? {})
            setPlan(Array.isArray(data.plan) ? data.plan : [])
          })
          .catch(() => {})
        return () => { alive = false }
      }, [sessionId, readOnly])

      // 任何一次新的投影列表都算"本轮写过"，标签随之消失。
      const liveSignature = React.useMemo(
        () => liveList.map((item) => `${item?.status ?? ''}:${item?.content ?? ''}`).join('|'),
        [liveList],
      )
      React.useEffect(() => {
        if (liveSignature !== '') setLiveWrote(true)
      }, [liveSignature])

      // Drop an optimistic status once the projection reports the same value.
      React.useEffect(() => {
        setOverrides((current) => {
          let changed = false
          const next = { ...current }
          for (const todo of todos) {
            if (next[todo.content] === todo.status) {
              delete next[todo.content]
              changed = true
            }
          }
          return changed ? next : current
        })
      }, [todos])

      // A parked question from the model: shown above the plan until an option is clicked.
      React.useEffect(() => {
        if (readOnly) return undefined
        let alive = true
        const load = () => {
          fetch(`${ROUTE_PENDING}?sessionId=${encodeURIComponent(sessionId)}`, { headers: { [HEADER]: '1' } })
            .then((res) => res.json())
            .then((data) => { if (alive && data?.ok === true) setAsk(data.question ?? null) })
            .catch(() => {})
        }
        load()
        const id = setInterval(load, 2000)
        return () => {
          alive = false
          clearInterval(id)
        }
      }, [sessionId, readOnly])

      const answer = (choice) => {
        if (ask === null) return
        const id = ask.id
        setAsk(null)
        call('POST', ROUTE_ANSWER, { sessionId, id, choice })
          .catch((failure) => { setError(`回答没送达：${failure.message || failure}`) })
      }

      const statusOf = (item) => overrides[item.content] ?? item.status
      /**
       * A completion the user made outranks a snapshot that has not caught up yet: the panel is
       * repainted from a replayed projection when a Session is opened, and an older tail frame can
       * briefly report those items as pending. Only the user's own un-tick (which clears the tick
       * on the host) takes the check away.
       */
      const resolved = (item) => {
        const status = statusOf(item)
        return ticks[item.content] === true && status !== 'completed' ? 'completed' : status
      }
      const doneBy = (item) => (ticks[item.content] === true ? 'human' : 'ai')

      const toggle = (item) => {
        if (readOnly) return
        const completed = resolved(item) !== 'completed'
        const plan = nextPlan(displayTodos, works, item.content, completed)
        setError('')
        setOverrides((current) => {
          const next = { ...current }
          for (const change of plan.changes) next[change.content] = change.status
          return next
        })
        setBusy((current) => ({ ...current, [item.content]: true }))
        call('POST', ROUTE_TOGGLE, {
          sessionId,
          todos: plan.todos,
          changed: plan.changes,
        }).then((data) => {
          const nextTicks = {}
          for (const content of data.ticks ?? []) nextTicks[content] = true
          setTicks(nextTicks)
        }).catch((failure) => {
          setOverrides((current) => {
            const copy = { ...current }
            for (const change of plan.changes) delete copy[change.content]
            return copy
          })
          setError(`打勾没写回：${failure.message || failure}`)
        }).then(() => {
          setBusy((current) => {
            const copy = { ...current }
            delete copy[item.content]
            return copy
          })
        })
      }

      const toggleQuestion = (item) => {
        if (readOnly) return
        const next = questions[item.content] !== true
        setQuestions((current) => {
          const copy = { ...current }
          if (next) copy[item.content] = true
          else delete copy[item.content]
          return copy
        })
        call('POST', ROUTE_FLAG, { sessionId, content: item.content, question: next })
          .then((data) => {
            if (Array.isArray(data.questions)) {
              setQuestions(Object.fromEntries(data.questions.map((content) => [content, true])))
            }
          })
          .catch((failure) => {
            setQuestions((current) => {
              const copy = { ...current }
              if (next) delete copy[item.content]
              else copy[item.content] = true
              return copy
            })
            setError(`疑问标记没存上：${failure.message || failure}`)
          })
      }

      const saveNote = (content, text) => {
        const trimmed = text.trim()
        setEditing(null)
        const optimistic = { ...notes }
        if (trimmed === '') delete optimistic[content]
        else optimistic[content] = trimmed
        setNotes(optimistic)
        if (readOnly) return
        call('POST', ROUTE_NOTE, { sessionId, content, note: trimmed })
          .then((data) => { if (data.notes !== undefined) setNotes(data.notes) })
          .catch((failure) => { setError(`备注没存上：${failure.message || failure}`) })
      }

      // What the panel draws: the raw list with the user's own completions held in place.
      const displayTodos = todos.map((todo) => ({ content: todo.content, status: resolved(todo) }))
      const works = buildTree(displayTodos)
      const counts = planCounts(works)

      const noteSlot = (content, key) => {
        if (editing === key) {
          return h(NoteEditor, {
            key: `edit-${key}`,
            initial: notes[content] ?? '',
            onSave: (text) => { saveNote(content, text) },
            onCancel: () => { setEditing(null) },
          })
        }
        if (notes[content] !== undefined) {
          return h('div', { className: 'wp-note', key: `note-${key}` }, notes[content])
        }
        return null
      }

      const renderStep = (item, partKey, index) => {
        const key = `${partKey}/${item.content}/${index}`
        return h(React.Fragment, { key },
          h('div', {
            className: item.kind === 'step' ? 'wp-item wp-step' : 'wp-item',
            'data-status': resolved(item),
            'data-busy': busy[item.content] === true ? 'true' : 'false',
          },
          h(CheckBox, {
            item: { ...item, status: resolved(item) },
            doneBy: doneBy(item),
            questioned: questions[item.content] === true,
            onToggle: toggle,
            onQuestion: toggleQuestion,
            disabled: readOnly,
          }),
          h('span', { className: 'wp-text' },
            item.ref ? h('span', { className: 'wp-iref' }, item.ref) : null,
            item.title || '（空条目）'),
          item.kind === 'step' ? h('span', { className: 'wp-tag' }, '你来') : null,
          h(NoteButton, {
            hasNote: notes[item.content] !== undefined,
            onClick: () => { setEditing(editing === key ? null : key) },
          })),
          noteSlot(item.content, key))
      }

      const header = h('div', { className: 'wp-head' },
        h('span', { className: 'wp-title' }, TITLE),
        (!liveWrote && todos.length > 0) || usingMirror
          ? h('span', {
            className: 'wp-stale',
            title: '屏上是上一轮的计划；模型这一轮重新写清单后，这个标签会自动消失',
          }, '上一轮')
          : null,
        counts.total > 0 ? h('span', { className: 'wp-progress' }, `${counts.done}/${counts.total}`) : null,
        h('button', {
          className: 'wp-toggle',
          type: 'button',
          'aria-pressed': onlyHuman ? 'true' : 'false',
          onClick: () => { setOnlyHuman((current) => !current) },
        }, '只看要你做的'))

      const errorLine = error === '' ? null : h('div', { className: 'wp-error', role: 'alert' }, error)

      const askCard = ask === null ? null : h('div', { className: 'wp-ask', role: 'group', 'aria-label': 'AI 在等你选择' },
        h('div', { className: 'wp-ask-q' },
          h('span', { className: 'wp-ask-mark', 'aria-hidden': true }, '?'),
          h('span', null, ask.question)),
        h('div', { className: 'wp-ask-opts' }, (ask.options ?? []).map((option) => h('button', {
          key: option,
          type: 'button',
          className: 'wp-ask-opt',
          onClick: () => { answer(option) },
        }, option))))

      /** The scroll pane, wrapped in its own size container so the CSS container queries below
       *  describe the panel's real width instead of the viewport's. */
      const shell = (...children) => h('div', { className: 'wp-shell' },
        h('div', { className: 'wp-root' }, ...children))

      if (works.length === 0) {
        if (!settled) return shell(h(StyleSheet), header, askCard)
        return shell(h(StyleSheet), header, errorLine, askCard,
          h('div', { className: 'wp-empty' },
            '这里显示 AI 的计划。让它先列出任务：清单会按 ',
            h('code', null, 'Work1'),
            ' 工作块 / ',
            h('code', null, 'Part1'),
            ' 子任务 / ',
            h('code', null, 'Step1'),
            ' 你要执行的步骤分组建树。'))
      }

      return shell(h(StyleSheet), header, errorLine, askCard,
        works.map((work, workIndex) => {
          const workKey = `w${workIndex}`
          const parts = onlyHuman ? work.parts.filter((part) => part.steps.length > 0) : work.parts
          const loose = onlyHuman
            ? work.loose.filter((item) => item.kind === 'step')
            : work.loose
          if (parts.length === 0 && loose.length === 0) return null
          const workTally = workCounts(work)
          const workCollapsed = collapsed[`${sessionId}|${workKey}`] === true
          return h('section', { className: 'wp-work', key: workKey },
            h('div', { className: 'wp-workhead' },
              h(Chevron, {
                collapsed: workCollapsed,
                label: workCollapsed ? '展开这个工作块' : '折叠这个工作块',
                onClick: () => { toggleCollapse(workKey) },
              }),
              work.ref ? h('span', { className: 'wp-workref' }, work.ref) : null,
              h('span', { className: 'wp-worktitle', title: work.title }, work.title),
              h('span', { className: 'wp-count' }, workTally.total === 0
                ? (work.status === 'completed' ? '完成' : '—')
                : `${workTally.done}/${workTally.total}`),
              h(NoteButton, {
                hasNote: notes[work.content] !== undefined,
                onClick: () => { setEditing(editing === workKey ? null : workKey) },
              })),
            noteSlot(work.content, workKey),
            workCollapsed
              ? null
              : h('div', { className: 'wp-parts' },
                parts.map((part, partIndex) => {
                  const partKey = `${workKey}p${partIndex}`
                  const tally = partCounts(part)
                  const partCollapsed = collapsed[`${sessionId}|${partKey}`] === true
                  return h('div', { className: 'wp-part', key: partKey },
                    h('div', { className: 'wp-parthead' },
                      h(Chevron, {
                        collapsed: partCollapsed,
                        label: partCollapsed ? '展开这个子任务' : '折叠这个子任务',
                        onClick: () => { toggleCollapse(partKey) },
                      }),
                      h(CheckBox, {
                        item: { ...part, status: resolved(part) },
                        doneBy: doneBy(part),
                        questioned: questions[part.content] === true,
                        onToggle: toggle,
                        onQuestion: toggleQuestion,
                        disabled: readOnly,
                      }),
                      part.ref ? h('span', { className: 'wp-partref' }, part.ref) : null,
                      h('span', { className: 'wp-parttitle', title: part.title }, part.title),
                      h('span', { className: 'wp-count' }, tally.total === 0
                        ? (resolved(part) === 'completed' ? '完成' : '—')
                        : `${tally.done}/${tally.total}`),
                      h(NoteButton, {
                        hasNote: notes[part.content] !== undefined,
                        onClick: () => { setEditing(editing === partKey ? null : partKey) },
                      })),
                    noteSlot(part.content, partKey),
                    part.steps.length === 0 || partCollapsed
                      ? null
                      : h('div', { className: 'wp-steps' }, part.steps.map((step, index) => renderStep(step, partKey, index))))
                }),
                loose.map((item, index) => renderStep(item, workKey, index))))
        }),
        h('div', { className: 'wp-note-foot' }, counts.steps > 0 ? `共 ${counts.steps} 个步骤等你执行` : '没有等你执行的步骤'),
        counts.other > 0
          ? h('div', { className: 'wp-note-foot wp-note-warn' }, `${counts.other} 条没有 Work/Part/Step 前缀，已放进「未分组」`)
          : null,
        h('div', { className: 'wp-legend' },
          h('span', null, h('span', { className: 'wp-legend-dot wp-legend-ai' }, '✓'), 'AI 完成（自动勾）'),
          h('span', null, h('span', { className: 'wp-legend-dot wp-legend-hu' }, '✓'), '你完成'),
          h('span', null, h('span', { className: 'wp-legend-dot wp-legend-run' }, '●'), '进行中'),
          h('span', null, h('span', { className: 'wp-legend-dot wp-legend-q' }, '?'), '右键标疑问'),
          h('span', null, '数值 = 已完成/总数')))
    }

    /**
     * Invisible composer-dock entry: the first plan the model writes after a list was cleared
     * opens the panel by itself. A value already present at mount never opens anything, so
     * reopening an old session stays quiet.
     */
    /**
     * Invisible composer-dock entry: the first time a Session on screen has a plan, the panel
     * opens itself — whether that plan arrived with the Session or was just written. Once per
     * Session per page load, so closing the panel stays closed.
     */
    function makeAutoOpen(ctx) {
      const opened = new Set()
      return function AutoOpen(props) {
        const read = typeof props.useProjection === 'function' ? props.useProjection : null
        const value = read === null ? null : read('todos')
        const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
        const hasPlan = Array.isArray(value) && value.length > 0
        const askSeen = React.useRef(null)
        // 换会话时忘掉上一个会话记住的问题 id，否则新会话里同名 id 的卡片不会自动弹出。
        React.useEffect(() => {
          askSeen.current = null
        }, [sessionId])
        // A parked question must reach the user even when the panel is closed.
        React.useEffect(() => {
          if (sessionId === '') return undefined
          let alive = true
          const load = () => {
            fetch(`${ROUTE_PENDING}?sessionId=${encodeURIComponent(sessionId)}`, { headers: { [HEADER]: '1' } })
              .then((res) => res.json())
              .then((data) => {
                if (!alive) return
                const question = data?.ok === true ? data.question : null
                if (question === null || question === undefined) return
                if (askSeen.current === question.id) return
                askSeen.current = question.id
                try {
                  ctx.sidebarRight.openTab(KIND)
                } catch { /* no session on screen */ }
              })
              .catch(() => {})
          }
          load()
          const id = setInterval(load, 2000)
          return () => {
            alive = false
            clearInterval(id)
          }
        }, [sessionId])
        React.useEffect(() => {
          if (sessionId === '' || !hasPlan || opened.has(sessionId)) return
          opened.add(sessionId)
          try {
            ctx.sidebarRight.openTab(KIND)
          } catch { /* no session on screen */ }
        }, [sessionId, hasPlan])
        return null
      }
    }

    // ------------------------------------------------------------------ apply

    return {
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: KIND,
          priority: 'extension',
          title: () => TITLE,
          guide: [{
            id: 'workplan',
            order: 30,
            title: () => TITLE,
            description: () => 'Work/Part/Step 分组的待办，可以打勾、写备注',
          }],
        }), 'work-plan: tab type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
        }, WorkPlanBody)), 'work-plan: tab body')

        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'work-plan-open',
          order: 40,
          label: TITLE,
        }, makeHeaderButton(ctx))), 'work-plan: header button')

        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'work-plan-auto-open',
          order: 90,
        }, makeAutoOpen(ctx))), 'work-plan: auto open')
      },
    }
  },
})
