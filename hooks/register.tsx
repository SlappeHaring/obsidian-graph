import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { GraphCfg, GraphData } from '../types'
import { buildGraph, parseNote, trimGraph } from './vault'
import type { ParsedNote } from './vault'

const PANE = 'graph'
const SKIP = new Set(['node_modules', '__pycache__', 'venv', 'dist', 'build', 'bin', 'obj', 'Library', 'Temp'])
const MAX_FILES = 20000
const MAX_PROPS = 90000

// Change the tag when GraphData's fields change: it declines what an earlier
// version stored, which outlives a reload.
const view = atom({ plugin: 'obsidian-graph', key: 'view' } as const, null, { shape: 'view-1' })
const active = atom({ plugin: 'obsidian-graph', key: 'active' } as const, '', { shape: 'active-1' })

const DEFAULTS: GraphCfg = {
  search: '',
  showTags: false,
  showAttachments: false,
  hideUnresolved: false,
  showOrphans: true,
  groups: [],
  showArrow: false,
  textFadeMultiplier: 0,
  nodeSizeMultiplier: 1,
  lineSizeMultiplier: 1,
  centerStrength: 0.5,
  repelStrength: 10,
  linkStrength: 1,
  linkDistance: 250,
}

const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
const hex = (n: number) => '#' + (n & 0xffffff).toString(16).padStart(6, '0')

type Cached = { mtimeMs: number; size: number; note: ParsedNote }
type Ctx = {
  cache: Map<string, Cached>
  root: string
  override: string
  fingerprint: string
  known: Set<string>
  prefix: string
  busy: boolean
  timer: boolean
}
// The scan's memory: what each note held when it was last read, so a rescan
// reads only the notes that changed.
const ctx: Ctx = { cache: new Map(), root: '', override: '', fingerprint: '', known: new Set(), prefix: '', busy: false, timer: false }

async function findRoot($: EngineInterface): Promise<string> {
  const cwd = slash(await $.session.cwd())
  if (ctx.override) return /^([a-z]:)?\//i.test(ctx.override) ? slash(ctx.override) : slash(cwd + '/' + ctx.override)
  let dir = cwd
  for (;;) {
    if (await $.fs.exists(dir + '/.obsidian')) return dir
    const up = dir.slice(0, dir.lastIndexOf('/'))
    if (!up || up === dir || /^[a-z]:$/i.test(up)) return cwd
    dir = up
  }
}

// Obsidian's own settings: graph.json for the graph, app.json for ignored files.
async function settings($: EngineInterface, dir: string): Promise<{ cfg: GraphCfg; ignore: string[] }> {
  let cfg: GraphCfg = { ...DEFAULTS }
  let ignore: string[] = []
  try {
    const g = JSON.parse(await $.fs.read(dir + '/.obsidian/graph.json'))
    cfg = {
      search: typeof g.search === 'string' ? g.search : '',
      showTags: bool(g.showTags, false),
      showAttachments: bool(g.showAttachments, false),
      hideUnresolved: bool(g.hideUnresolved, false),
      showOrphans: bool(g.showOrphans, true),
      groups: Array.isArray(g.colorGroups)
        ? g.colorGroups
            .filter((c: { query?: unknown; color?: { rgb?: unknown } }) => typeof c?.query === 'string' && typeof c?.color?.rgb === 'number')
            .map((c: { query: string; color: { rgb: number } }) => ({ query: c.query, color: hex(c.color.rgb) }))
        : [],
      showArrow: bool(g.showArrow, false),
      textFadeMultiplier: num(g.textFadeMultiplier, 0),
      nodeSizeMultiplier: num(g.nodeSizeMultiplier, 1),
      lineSizeMultiplier: num(g.lineSizeMultiplier, 1),
      centerStrength: num(g.centerStrength, 0.5),
      repelStrength: num(g.repelStrength, 10),
      linkStrength: num(g.linkStrength, 1),
      linkDistance: num(g.linkDistance, 250),
    }
  } catch {
    /* no graph.json: Obsidian's defaults */
  }
  try {
    const a = JSON.parse(await $.fs.read(dir + '/.obsidian/app.json'))
    if (Array.isArray(a.userIgnoreFilters)) ignore = a.userIgnoreFilters.filter((x: unknown) => typeof x === 'string')
  } catch {
    /* no app.json */
  }
  return { cfg, ignore }
}

function ignored(rel: string, filters: string[]): boolean {
  return filters.some(f => {
    if (f.length > 2 && f.startsWith('/') && f.endsWith('/')) {
      try {
        return new RegExp(f.slice(1, -1)).test(rel)
      } catch {
        return false
      }
    }
    return rel.startsWith(f) || rel.includes('/' + f)
  })
}

async function walk($: EngineInterface, dir: string, filters: string[]): Promise<{ rel: string; mtimeMs: number; size: number }[]> {
  const files: { rel: string; mtimeMs: number; size: number }[] = []
  const stack = ['']
  while (stack.length && files.length < MAX_FILES) {
    const sub = stack.pop() as string
    let entries
    try {
      entries = await $.fs.list(sub ? dir + '/' + sub : dir)
    } catch {
      continue
    }
    for (const en of entries) {
      if (en.name.startsWith('.')) continue
      const rel = sub ? sub + '/' + en.name : en.name
      if (en.kind === 'dir') {
        if (!SKIP.has(en.name) && !ignored(rel + '/', filters)) stack.push(rel)
      } else if (en.kind === 'file' && !ignored(rel, filters)) files.push({ rel, mtimeMs: en.mtimeMs, size: en.size })
    }
  }
  return files
}

async function rescan($: EngineInterface, force: boolean): Promise<void> {
  if (ctx.busy) return
  ctx.busy = true
  try {
    const dir = await findRoot($)
    const { cfg, ignore } = await settings($, dir)
    const files = await walk($, dir, ignore)
    let sum = 0
    for (const f of files) sum = (sum * 31 + f.size + Math.floor(f.mtimeMs)) % 1000000007
    const fp = dir + '|' + files.length + '|' + JSON.stringify(cfg) + '|' + sum
    if (!force && fp === ctx.fingerprint && dir === ctx.root) return
    if (dir !== ctx.root) ctx.cache.clear()
    ctx.root = dir

    const md = files.filter(f => /\.md$/i.test(f.rel))
    const todo = md.filter(f => {
      const c = ctx.cache.get(f.rel)
      return !c || c.mtimeMs !== f.mtimeMs || c.size !== f.size
    })
    for (let i = 0; i < todo.length; i += 12) {
      await Promise.all(
        todo.slice(i, i + 12).map(async f => {
          let note: ParsedNote = { links: [], tags: [] }
          try {
            note = parseNote(await $.fs.read(dir + '/' + f.rel))
          } catch {
            /* too big or unreadable: a note with no links */
          }
          ctx.cache.set(f.rel, { mtimeMs: f.mtimeMs, size: f.size, note })
        }),
      )
    }
    const live = new Set(md.map(f => f.rel))
    for (const k of [...ctx.cache.keys()]) if (!live.has(k)) ctx.cache.delete(k)

    const parsed = new Map<string, ParsedNote>()
    for (const [k, c] of ctx.cache) parsed.set(k, c.note)
    let g = buildGraph(
      files.map(f => f.rel),
      parsed,
    )
    const total = g.nodes.length
    let keep = total
    while (60 * g.nodes.length + 14 * g.edges.length > MAX_PROPS && keep > 50) {
      keep = Math.floor(keep * 0.85)
      g = trimGraph(g, keep)
    }
    ctx.known = new Set(g.nodes.filter(n => n.k === 'n').map(n => n.p))
    const cwd = slash(await $.session.cwd())
    const lowDir = dir.toLowerCase()
    const lowCwd = cwd.toLowerCase()
    ctx.prefix = lowDir === lowCwd ? '' : lowDir.startsWith(lowCwd + '/') ? dir.slice(cwd.length + 1) + '/' : dir + '/'
    const data: GraphData = {
      rev: await $.clock.now(),
      root: dir,
      prefix: ctx.prefix,
      nodes: g.nodes,
      edges: g.edges,
      cfg,
      truncated: total - g.nodes.length,
      error: '',
    }
    ctx.fingerprint = fp
    await update($, view, () => data)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const root = ctx.root
    const prefix = ctx.prefix
    await update($, view, old => ({
      rev: old?.rev ?? 0,
      root,
      prefix,
      nodes: old?.nodes ?? [],
      edges: old?.edges ?? [],
      cfg: old?.cfg ?? DEFAULTS,
      truncated: 0,
      error: msg,
    }))
  } finally {
    ctx.busy = false
  }
}

async function openPane($: EngineInterface): Promise<void> {
  await $.ui.open({ id: PANE, title: 'Graph' })
  if (!ctx.timer) {
    ctx.timer = true
    // Pick up edits made outside the session (in Obsidian, say) while the pane is open.
    $.clock.every(4000, async () => {
      const panes = await $.ui.panes()
      if (panes.some(p => p.id === PANE)) await rescan($, false)
    })
  }
  await rescan($, true)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'graph',
      description: 'Obsidian-style graph view of the vault (/graph [folder])',
    })
    // A reload resets the scan's memory: pick the open pane's graph up again.
    if ((await $.ui.panes()).some(p => p.id === PANE)) void openPane($)
    return next(e)
  })

  on('command.run', { command: 'graph' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'close') {
      await $.ui.close({ id: PANE })
      return { text: 'Graph closed.' }
    }
    ctx.override = arg
    ctx.fingerprint = ''
    await openPane($)
    return { text: 'Graph of ' + ctx.root + ': click it to focus, ? for keys.' }
  })

  // Reading or writing a note marks it in the graph; writing one rescans.
  on('tool.call', { tool: /^(Read|Edit|Write)$/ }, async ($, e, next) => {
    const ran = await next(e)
    const file = (e as { file_path?: unknown }).file_path
    if (typeof file === 'string' && /\.md$/i.test(file) && ctx.root) {
      const f = slash(file)
      const rel = f.toLowerCase().startsWith(ctx.root.toLowerCase() + '/') ? f.slice(ctx.root.length + 1) : ''
      if (e.tool !== 'Read') void rescan($, false)
      if (rel && ctx.known.has(rel)) await update($, active, () => rel)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // What the drawing posts: insert a note into the prompt, or rescan.
  on('ui.message', async ($, e, next) => {
    const d = e.data as { type?: unknown; p?: unknown; mode?: unknown } | null
    if (d && d.type === 'rescan') {
      await rescan($, true)
    } else if (d && d.type === 'open' && typeof d.p === 'string' && ctx.known.has(d.p)) {
      const base = d.p.replace(/^.*\//, '').replace(/\.md$/i, '')
      const path = ctx.prefix + d.p
      const text = d.mode === 'wiki' ? '[[' + base + ']] ' : /\s/.test(path) ? '@"' + path + '" ' : '@' + path + ' '
      await $.prompt.fill({ text, mode: 'insert' })
      $.ui.toast('Inserted ' + text.trim())
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const data = await read($, view)
    const act = await read($, active)
    if (e.surface !== 'terminal' || !('Client' in ui)) return <ui.Text dimColor>The graph view only draws in the terminal for now (desktop and VS Code are not supported yet).</ui.Text>
    const { Box, Text, Client } = ui
    if (!data) return <Text dimColor>Scanning the vault…</Text>

    // A region with no height is as tall as what its module draws, which is nothing
    // before the first layout: give it the body's own size.
    const width = e.props.bodyColumns
    const height = e.props.scroll.bodyRows
    return (
      <Box flexDirection="column" flexGrow={1}>
        <Client key="graph" module="./graph-view.tsx" props={{ ...data, active: act }} width={width} height={height} />
      </Box>
    )
  })
}
