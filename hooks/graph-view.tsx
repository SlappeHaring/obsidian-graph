// Typed arrays and per-node lists are indexed by node numbers that are in range by
// construction; the checker's undefined-index warnings would bury real errors.
// @ts-nocheck
import type { ClientPointerEvent, ClientKeyEvent, ClientSurface } from 'claude-code'

import type { GraphData } from '../types'
import { compile } from './query'
import type { Matcher, Subject } from './query'

// The graph drawing: a force-directed layout, drawn as a braille canvas (2x4 dots
// per terminal cell). It runs inside the terminal's drawing thread, so dragging,
// panning and hovering answer at once; the hooks module only feeds it the vault.

type Props = GraphData & { active?: string }
type Fl = { orphans: boolean; ghosts: boolean; attach: boolean; tags: boolean; labels: 0 | 1 | 2; local: boolean; depth: number; folder: boolean; help: boolean }
type World = {
  rev: number
  props: Props
  n: number
  label: string[]
  sub: Subject[]
  x: Float64Array
  y: Float64Array
  vx: Float64Array
  vy: Float64Array
  fixed: Uint8Array
  vis: Uint8Array
  vd: Int32Array
  vi: Int32Array
  ve: number[]
  adj: number[][]
  byDeg: number[]
  gcol: (string | null)[]
  groups: { m: Matcher | null; color: string }[]
  alpha: number
  zoom: number
  fitZoom: number
  cx: number
  cy: number
  fitted: boolean
  hover: number
  hoverNb: Uint8Array
  sel: number
  drag: number
  pan: { x: number; y: number } | null
  down: { x: number; y: number; node: number } | null
  moved: boolean
  lastClick: { node: number; tick: number }
  ptr: { x: number; y: number } | null
  fl: Fl
  query: string
  match: Matcher | null
  typing: boolean
  note: string
  tick: number
  frame: number
  dirty: boolean
  pal: string[]
  palIdx: Map<string, number>
  canvasW: number
  canvasH: number
}
type St = { w: World; f: number }

const C = {
  node: '#b9b9c6',
  dim: '#3a3a45',
  link: '#52525f',
  linkDim: '#26262d',
  accent: '#a88bfa',
  soft: '#d6ccff',
  ghost: '#7a7a88',
  attach: '#e0a458',
  tag: '#4db6ac',
  label: '#c9c9d4',
  labelDim: '#74747f',
  active: '#f2c14e',
  white: '#ffffff',
}
const FOLDER = ['#7aa2f7', '#9ece6a', '#e0af68', '#f7768e', '#bb9af7', '#7dcfff', '#ff9e64', '#73daca']
const BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const labelOf = (k: string, p: string) => (k === 'n' ? base(p).replace(/\.md$/i, '') : k === 'a' ? base(p) : p)
const hash = (s: string) => {
  let h = 7
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

const colorIdx = (w: World, c: string) => {
  let i = w.palIdx.get(c)
  if (i === undefined) {
    i = w.pal.length
    w.pal.push(c)
    w.palIdx.set(c, i)
  }
  return i
}

const newWorld = (): World => ({
  rev: -1,
  props: undefined as unknown as Props,
  n: 0,
  label: [],
  sub: [],
  x: new Float64Array(0),
  y: new Float64Array(0),
  vx: new Float64Array(0),
  vy: new Float64Array(0),
  fixed: new Uint8Array(0),
  vis: new Uint8Array(0),
  vd: new Int32Array(0),
  vi: new Int32Array(0),
  ve: [],
  adj: [],
  byDeg: [],
  gcol: [],
  groups: [],
  alpha: 1,
  zoom: 1,
  fitZoom: 1,
  cx: 0,
  cy: 0,
  fitted: true,
  hover: -1,
  hoverNb: new Uint8Array(0),
  sel: -1,
  drag: -1,
  pan: null,
  down: null,
  moved: false,
  lastClick: { node: -1, tick: -100 },
  ptr: null,
  fl: { orphans: true, ghosts: true, attach: false, tags: false, labels: 0, local: false, depth: 1, folder: false, help: false },
  query: '',
  match: null,
  typing: false,
  note: '',
  tick: 0,
  frame: 0,
  dirty: true,
  pal: [],
  palIdx: new Map(),
  canvasW: 0,
  canvasH: 0,
})

// ---------- data ----------

const rebuild = (w: World, p: Props) => {
  const first = w.rev === -1
  const old = new Map<string, [number, number]>()
  const oldSel = w.sel >= 0 ? w.props.nodes[w.sel] : undefined
  if (!first) for (let i = 0; i < w.n; i++) old.set(w.props.nodes[i].k + w.props.nodes[i].p, [w.x[i], w.y[i]])
  const n = p.nodes.length
  w.props = p
  w.rev = p.rev
  w.n = n
  w.label = p.nodes.map(nd => labelOf(nd.k, nd.p))
  w.sub = p.nodes.map((nd, i) => ({ path: nd.p, name: w.label[i], tags: nd.t ?? [], kind: nd.k }))
  w.adj = Array.from({ length: n }, () => [])
  for (const [a, b] of p.edges) {
    w.adj[a].push(b)
    w.adj[b].push(a)
  }
  w.x = new Float64Array(n)
  w.y = new Float64Array(n)
  w.vx = new Float64Array(n)
  w.vy = new Float64Array(n)
  w.fixed = new Uint8Array(n)
  w.vis = new Uint8Array(n)
  w.vd = new Int32Array(n)
  w.hoverNb = new Uint8Array(n)
  w.hover = -1
  w.drag = -1
  let fresh = 0
  for (let i = 0; i < n; i++) {
    const nd = p.nodes[i]
    const o = old.get(nd.k + nd.p)
    if (o) {
      w.x[i] = o[0]
      w.y[i] = o[1]
    } else {
      fresh++
      const r = 10 * Math.sqrt(0.5 + i)
      const a = i * 2.399963
      w.x[i] = r * Math.cos(a)
      w.y[i] = r * Math.sin(a)
    }
  }
  // A new node starts beside a neighbour that already has a place.
  for (let i = 0; i < n && !first; i++) {
    const nd = p.nodes[i]
    if (old.has(nd.k + nd.p)) continue
    const nb = w.adj[i].find(j => old.has(p.nodes[j].k + p.nodes[j].p))
    if (nb !== undefined) {
      w.x[i] = w.x[nb] + ((hash(nd.p) % 21) - 10)
      w.y[i] = w.y[nb] + ((hash(nd.p + 'y') % 21) - 10)
    }
  }
  w.sel = -1
  if (oldSel) w.sel = p.nodes.findIndex(nd => nd.k === oldSel.k && nd.p === oldSel.p)
  if (first) {
    w.fl.orphans = p.cfg.showOrphans
    w.fl.ghosts = !p.cfg.hideUnresolved
    w.fl.attach = p.cfg.showAttachments
    w.fl.tags = p.cfg.showTags
    w.query = p.cfg.search
    w.match = compile(w.query)
  }
  w.groups = p.cfg.groups.map(g => ({ m: compile(g.query), color: g.color }))
  applyFilters(w)
  if (first || fresh > n / 2) {
    w.alpha = 1
    for (let i = 0; i < 150; i++) {
      step(w)
      w.alpha *= 0.9772
    }
    w.alpha = 0.3
    w.fitted = true
    fit(w)
  }
  w.dirty = true
}

const activeIndex = (w: World): number => {
  const a = w.props.active
  if (!a) return -1
  return w.props.nodes.findIndex(nd => nd.k === 'n' && nd.p === a)
}

const applyFilters = (w: World) => {
  const { n, props, fl } = w
  const vis = w.vis
  for (let i = 0; i < n; i++) {
    const k = props.nodes[i].k
    let ok = k === 'n' || (k === 'g' && fl.ghosts) || (k === 'a' && fl.attach) || (k === 't' && fl.tags)
    if (ok && w.match && !w.match(w.sub[i])) ok = false
    vis[i] = ok ? 1 : 0
  }
  const edgesOf = () => {
    w.ve = []
    w.vd.fill(0)
    for (const [a, b] of props.edges) {
      if (vis[a] && vis[b]) {
        w.ve.push(a, b)
        w.vd[a]++
        w.vd[b]++
      }
    }
  }
  edgesOf()
  if (!fl.orphans) for (let i = 0; i < n; i++) if (vis[i] && w.vd[i] === 0) vis[i] = 0
  if (fl.local) {
    const focus = w.sel >= 0 ? w.sel : activeIndex(w)
    if (focus >= 0 && vis[focus]) {
      const adj: number[][] = Array.from({ length: n }, () => [])
      for (let e = 0; e < w.ve.length; e += 2) {
        adj[w.ve[e]].push(w.ve[e + 1])
        adj[w.ve[e + 1]].push(w.ve[e])
      }
      const dist = new Int32Array(n).fill(-1)
      dist[focus] = 0
      const q = [focus]
      for (let h = 0; h < q.length; h++) {
        const u = q[h]
        if (dist[u] >= fl.depth) continue
        for (const v of adj[u]) if (dist[v] < 0) { dist[v] = dist[u] + 1; q.push(v) }
      }
      for (let i = 0; i < n; i++) if (dist[i] < 0) vis[i] = 0
      edgesOf()
    } else w.note = 'local graph: click a note first'
  }
  const vi: number[] = []
  for (let i = 0; i < n; i++) if (vis[i]) vi.push(i)
  w.vi = Int32Array.from(vi)
  w.byDeg = vi.slice().sort((a, b) => w.vd[b] - w.vd[a] || a - b)
  w.gcol = new Array(n).fill(null)
  for (let i = 0; i < n; i++) {
    if (!vis[i]) continue
    const g = w.groups.find(gr => gr.m && gr.m(w.sub[i]))
    if (g) w.gcol[i] = g.color
    else if (fl.folder && props.nodes[i].k === 'n') {
      const p = props.nodes[i].p
      const top = p.includes('/') ? p.slice(0, p.indexOf('/')) : ''
      w.gcol[i] = top ? FOLDER[hash(top) % FOLDER.length] : null
    }
  }
  setHover(w, -1)
  w.alpha = Math.max(w.alpha, 0.5)
  w.dirty = true
}

const setHover = (w: World, i: number) => {
  if (i === w.hover && w.hoverNb.length === w.n) return
  w.hover = i
  w.hoverNb.fill(0)
  if (i >= 0) for (const j of w.adj[i]) w.hoverNb[j] = 1
  w.dirty = true
}

// ---------- layout ----------

const step = (w: World) => {
  const { x, y, vx, vy, vi, vd, alpha: a } = w
  const cfg = w.props.cfg
  const L = 30 * clamp(cfg.linkDistance / 250, 0.2, 3)
  const charge = Math.max(0.5, cfg.repelStrength * 3)
  const ck = 0.1 * cfg.centerStrength
  const ls = cfg.linkStrength
  const ve = w.ve
  for (let e = 0; e < ve.length; e += 2) {
    const s = ve[e]
    const t = ve[e + 1]
    let dx = x[t] + vx[t] - x[s] - vx[s]
    let dy = y[t] + vy[t] - y[s] - vy[s]
    if (dx === 0 && dy === 0) {
      dx = 0.01 * ((s % 7) - 3)
      dy = 0.01 * ((t % 7) - 3)
    }
    const d = Math.hypot(dx, dy)
    const f = ((d - L) / d) * a * (ls / Math.min(vd[s], vd[t]))
    const bias = vd[s] / (vd[s] + vd[t])
    vx[t] -= dx * f * bias
    vy[t] -= dy * f * bias
    vx[s] += dx * f * (1 - bias)
    vy[s] += dy * f * (1 - bias)
  }
  const m = vi.length
  const rep = (i: number, j: number) => {
    const dx = x[j] - x[i]
    const dy = y[j] - y[i]
    const d2 = Math.max(dx * dx + dy * dy, 1)
    const c = (charge * a) / d2
    vx[i] -= dx * c
    vy[i] -= dy * c
    vx[j] += dx * c
    vy[j] += dy * c
  }
  if (m <= 350) {
    for (let p = 0; p < m; p++) for (let q = p + 1; q < m; q++) rep(vi[p], vi[q])
  } else {
    // Beyond a few hundred nodes only neighbours within a few link lengths push.
    const cell = 6 * L
    const grid = new Map<number, number[]>()
    const key = (gx: number, gy: number) => (gx + 8192) * 16384 + (gy + 8192)
    for (let p = 0; p < m; p++) {
      const i = vi[p]
      const k = key(Math.floor(x[i] / cell), Math.floor(y[i] / cell))
      const b = grid.get(k)
      if (b) b.push(i)
      else grid.set(k, [i])
    }
    for (let p = 0; p < m; p++) {
      const i = vi[p]
      const gx = Math.floor(x[i] / cell)
      const gy = Math.floor(y[i] / cell)
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const b = grid.get(key(gx + ox, gy + oy))
          if (b) for (const j of b) if (j > i) rep(i, j)
        }
      }
    }
  }
  for (let p = 0; p < m; p++) {
    const i = vi[p]
    vx[i] -= x[i] * ck * a
    vy[i] -= y[i] * ck * a
    if (w.fixed[i]) {
      vx[i] = 0
      vy[i] = 0
    } else {
      vx[i] *= 0.6
      vy[i] *= 0.6
      x[i] += vx[i]
      y[i] += vy[i]
    }
  }
}

const fit = (w: World) => {
  const m = w.vi.length
  if (m === 0) return
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let p = 0; p < m; p++) {
    const i = w.vi[p]
    x0 = Math.min(x0, w.x[i]); x1 = Math.max(x1, w.x[i])
    y0 = Math.min(y0, w.y[i]); y1 = Math.max(y1, w.y[i])
  }
  const bw = Math.max(x1 - x0, 1)
  const bh = Math.max(y1 - y0, 1)
  const z = m === 1 ? 1 : Math.min((w.canvasW - 30) / bw, (w.canvasH - 14) / bh)
  w.fitZoom = clamp(z, 0.02, 12)
  w.zoom = w.fitZoom
  w.cx = (x0 + x1) / 2
  w.cy = (y0 + y1) / 2
}

const refit = (w: World) => {
  const z0 = w.zoom, x0 = w.cx, y0 = w.cy
  fit(w)
  w.zoom = z0 + (w.zoom - z0) * 0.2
  w.cx = x0 + (w.cx - x0) * 0.2
  w.cy = y0 + (w.cy - y0) * 0.2
}

// ---------- drawing ----------

type Grid = { cols: number; rows: number; Wd: number; Hd: number; mask: Uint8Array; col: Uint8Array }

const dot = (g: Grid, px: number, py: number, ci: number) => {
  if (px < 0 || py < 0 || px >= g.Wd || py >= g.Hd) return
  const cell = (py >> 2) * g.cols + (px >> 1)
  g.mask[cell] |= BITS[(py & 3) * 2 + (px & 1)]
  g.col[cell] = ci
}

const line = (g: Grid, x0: number, y0: number, x1: number, y1: number, ci: number) => {
  const dx = x1 - x0
  const dy = y1 - y0
  let t0 = 0
  let t1 = 1
  const P = [-dx, dx, -dy, dy]
  const Q = [x0, g.Wd - 1 - x0, y0, g.Hd - 1 - y0]
  for (let k = 0; k < 4; k++) {
    if (P[k] === 0) {
      if (Q[k] < 0) return
    } else {
      const r = Q[k] / P[k]
      if (P[k] < 0) {
        if (r > t1) return
        if (r > t0) t0 = r
      } else {
        if (r < t0) return
        if (r < t1) t1 = r
      }
    }
  }
  const ax = x0 + t0 * dx
  const ay = y0 + t0 * dy
  const bx = x0 + t1 * dx
  const by = y0 + t1 * dy
  const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)))
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps
    dot(g, Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t), ci)
  }
}

const disc = (g: Grid, cx: number, cy: number, r: number, ci: number) => {
  const R = Math.ceil(r)
  for (let yy = -R; yy <= R; yy++) for (let xx = -R; xx <= R; xx++) if (xx * xx + yy * yy <= r * r + 0.5) dot(g, cx + xx, cy + yy, ci)
}

const ring = (g: Grid, cx: number, cy: number, r: number, ci: number) => {
  const steps = Math.max(12, Math.ceil(r * 5))
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2
    dot(g, Math.round(cx + r * Math.cos(a)), Math.round(cy + r * Math.sin(a)), ci)
  }
}

const sx = (w: World, x: number) => Math.round((x - w.cx) * w.zoom + w.canvasW / 2)
const sy = (w: World, y: number) => Math.round((y - w.cy) * w.zoom + w.canvasH / 2)
const radius = (w: World, i: number) => {
  const zf = clamp(Math.pow(w.zoom, 0.35), 0.7, 2.2)
  return clamp((1.6 + Math.sqrt(w.vd[i]) * 0.85) * w.props.cfg.nodeSizeMultiplier * zf, 1, 8)
}

const nodeColor = (w: World, i: number): string => {
  if (i === w.hover) return C.accent
  if (w.hover >= 0 && !w.hoverNb[i]) return C.dim
  const g = w.gcol[i]
  if (g) return g
  const k = w.props.nodes[i].k
  return k === 'g' ? C.ghost : k === 'a' ? C.attach : k === 't' ? C.tag : C.node
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s)

const STATUS = 2
const HELP_ROWS = 6

const draw = (w: World, s: ClientSurface<St>) => {
  const { Box, Text } = s.elements
  const cols = s.columns
  const total = s.rows
  const extra = w.fl.help ? HELP_ROWS : 0
  const rows = Math.max(1, total - STATUS - extra)
  w.canvasW = cols * 2
  w.canvasH = rows * 4
  const g: Grid = { cols, rows, Wd: cols * 2, Hd: rows * 4, mask: new Uint8Array(cols * rows), col: new Uint8Array(cols * rows) }
  const lab = new Int32Array(cols * rows)
  const lcol = new Uint8Array(cols * rows)
  const hov = w.hover
  const sel = w.sel
  const act = activeIndex(w)
  const ve = w.ve

  // links: faded, normal, highlighted
  const layers: number[][] = [[], [], []]
  for (let e = 0; e < ve.length; e += 2) {
    const a = ve[e]
    const b = ve[e + 1]
    const touchH = hov >= 0 && (a === hov || b === hov)
    const touchS = sel >= 0 && (a === sel || b === sel)
    layers[touchH || touchS ? 2 : hov >= 0 ? 0 : 1].push(a, b)
  }
  const lc = [colorIdx(w, C.linkDim), colorIdx(w, C.link), colorIdx(w, C.accent)]
  for (let L = 0; L < 3; L++) {
    const ls = layers[L]
    for (let e = 0; e < ls.length; e += 2) line(g, sx(w, w.x[ls[e]]), sy(w, w.y[ls[e]]), sx(w, w.x[ls[e + 1]]), sy(w, w.y[ls[e + 1]]), lc[L])
  }

  // nodes: faded first, the hovered one last
  const order: number[] = []
  for (let p = 0; p < w.vi.length; p++) order.push(w.vi[p])
  const rank = (i: number) => (i === hov ? 3 : hov >= 0 && w.hoverNb[i] ? 2 : hov >= 0 ? 0 : 1)
  order.sort((a, b) => rank(a) - rank(b))
  for (const i of order) {
    const px = sx(w, w.x[i])
    const py = sy(w, w.y[i])
    const r = radius(w, i)
    disc(g, px, py, r, colorIdx(w, nodeColor(w, i)))
    if (i === sel) ring(g, px, py, r + 2.5, colorIdx(w, C.accent))
    if (i === act) ring(g, px, py, r + (i === sel ? 4.5 : 2.5), colorIdx(w, C.active))
  }

  // labels: hovered, its neighbours, selected, active, then hubs while there is room
  const mode = w.fl.labels
  const want: number[] = []
  const seen = new Set<number>()
  const take = (i: number) => {
    if (i >= 0 && w.vis[i] && !seen.has(i)) {
      seen.add(i)
      want.push(i)
    }
  }
  take(hov)
  if (hov >= 0) w.adj[hov].slice().sort((a, b) => w.vd[b] - w.vd[a]).forEach(take)
  take(sel)
  take(act)
  const room = mode === 1 ? w.n : mode === 2 ? 0 : Math.floor(((cols * rows) / 160) * clamp(w.zoom / w.fitZoom, 0.5, 5) * Math.pow(1.4, -w.props.cfg.textFadeMultiplier))
  for (let p = 0, k = 0; p < w.byDeg.length && k < room; p++, k++) take(w.byDeg[p])
  for (const i of want) {
    const px = sx(w, w.x[i])
    const py = sy(w, w.y[i])
    const row = py >> 2
    const col0 = ((px + Math.ceil(radius(w, i))) >> 1) + 1
    if (row < 0 || row >= rows || col0 >= cols || col0 < 0) continue
    const text = clip(w.label[i], Math.min(28, cols - col0))
    let free = true
    for (let c = 0; c < text.length; c++) if (lab[row * cols + col0 + c]) free = false
    if (!free) continue
    const color = i === hov ? C.white : hov >= 0 && !w.hoverNb[i] ? C.labelDim : i === sel || i === act || w.hoverNb[i] ? C.label : C.labelDim
    const ci = colorIdx(w, color)
    for (let c = 0; c < text.length; c++) {
      const code = text.charCodeAt(c)
      lab[row * cols + col0 + c] = code >= 32 && code < 0x2e80 ? code : 63
      lcol[row * cols + col0 + c] = ci
    }
  }

  // rows of coloured runs
  const out: unknown[] = []
  for (let r = 0; r < rows; r++) {
    const runs: unknown[] = []
    let cur = -1
    let buf = ''
    const flush = () => {
      if (buf) runs.push(cur >= 0 ? <Text color={w.pal[cur]}>{buf}</Text> : <Text>{buf}</Text>)
      buf = ''
    }
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c
      let ch = ' '
      let ci = -1
      if (lab[idx]) {
        ch = String.fromCharCode(lab[idx])
        ci = lcol[idx]
      } else if (g.mask[idx]) {
        ch = String.fromCharCode(0x2800 + g.mask[idx])
        ci = g.col[idx]
      }
      if (ci !== -1 && ci !== cur) {
        flush()
        cur = ci
      }
      buf += ch
    }
    flush()
    out.push(<Text wrap="clip">{runs as never}</Text>)
  }

  // status
  const shown = w.vi.length
  const edges = ve.length / 2
  const who = hov >= 0 ? hov : sel
  let info: unknown
  if (w.typing) {
    info = (
      <Text>
        <Text color={C.accent}> search </Text>
        <Text>{w.query}</Text>
        <Text color={C.accent}>▏</Text>
        <Text dimColor>  (enter: done, ctrl+u: clear)</Text>
      </Text>
    )
  } else if (who >= 0) {
    const nd = w.props.nodes[who]
    info = (
      <Text wrap="truncate-end">
        <Text color={C.accent}> ● </Text>
        <Text bold>{w.label[who]}</Text>
        <Text dimColor>  {w.vd[who]} links  {nd.k === 'n' || nd.k === 'a' ? nd.p : nd.k === 'g' ? 'unresolved' : 'tag'}</Text>
        {nd.t && nd.t.length ? <Text color={C.tag}>  {nd.t.map(t => '#' + t).join(' ')}</Text> : null}
      </Text>
    )
  } else {
    const flags = [
      w.fl.local ? 'local d' + w.fl.depth : '',
      w.query ? '/' + w.query : '',
      w.fl.orphans ? '' : 'no orphans',
      w.fl.ghosts ? '' : 'no unresolved',
      w.fl.attach ? 'attachments' : '',
      w.fl.tags ? 'tags' : '',
    ].filter(Boolean)
    const trunc = w.props.truncated > 0 ? '  (' + w.props.truncated + ' least-linked hidden)' : ''
    info = (
      <Text wrap="truncate-end" dimColor>
        {' '}
        {shown} nodes · {edges} links{flags.length ? ' · ' + flags.join(' · ') : ''}
        {trunc}
        {w.note ? '  · ' + w.note : ''}
        {w.props.error ? '  · scan error: ' + w.props.error : ''}
      </Text>
    )
  }
  const help = (
    <Text wrap="truncate-end" dimColor>
      {' '}drag node/background · +/- zoom · arrows pan · 0 fit · / search · l local · ? keys
    </Text>
  )
  const helpRows = [
    ' click: select · double-click or enter: insert @note in the prompt · w: insert [[wikilink]]',
    ' drag a node to move it · drag the background to pan · hover highlights a note and its links',
    ' +/- zoom (toward the pointer) · arrows pan · 0 fit all · space shake the layout',
    ' / search (path: file: tag: -not OR) · l local graph · [ ] its depth · c colour by folder',
    ' o orphans · g unresolved · a attachments · t tags · n labels (auto/all/none) · r rescan',
    ' esc leaves the graph (click it again to refocus) · ? closes this',
  ]

  return (
    <Box flexDirection="column">
      {out as never}
      {info as never}
      {help}
      {w.fl.help ? (helpRows.map(t => <Text wrap="truncate-end" color={C.label}>{t}</Text>) as never) : null}
    </Box>
  )
}

// ---------- the drawing's entry ----------

const pick = (w: World, px: number, py: number): number => {
  let best = -1
  let bd = Infinity
  for (let p = 0; p < w.vi.length; p++) {
    const i = w.vi[p]
    const dx = sx(w, w.x[i]) - px
    const dy = sy(w, w.y[i]) - py
    const d = Math.hypot(dx, dy)
    const hit = Math.max(3.5, radius(w, i) + 2)
    if (d <= hit && d < bd) {
      bd = d
      best = i
    }
  }
  return best
}

const toWorld = (w: World, px: number, py: number): [number, number] => [(px - w.canvasW / 2) / w.zoom + w.cx, (py - w.canvasH / 2) / w.zoom + w.cy]

const zoomAt = (w: World, f: number) => {
  const px = w.ptr ? w.ptr.x : w.canvasW / 2
  const py = w.ptr ? w.ptr.y : w.canvasH / 2
  const [wx, wy] = toWorld(w, px, py)
  w.zoom = clamp(w.zoom * f, 0.02, 20)
  w.cx = wx - (px - w.canvasW / 2) / w.zoom
  w.cy = wy - (py - w.canvasH / 2) / w.zoom
  w.fitted = false
  w.dirty = true
}

const View = (raw: unknown, s: ClientSurface<St>) => {
  const { Text } = s.elements
  const props = raw as Props
  let w: World
  if (s.state === undefined) {
    w = newWorld()
    w.canvasW = Math.max(40, s.columns * 2)
    w.canvasH = Math.max(40, s.rows * 4)
    if (props.nodes.length) rebuild(w, props)
    const bump = () => s.setState({ w, f: ++w.frame })

    s.every(40, () => {
      w.tick++
      if (w.drag >= 0) w.alpha = Math.max(w.alpha, 0.3)
      if (w.alpha > 0.003) {
        step(w)
        w.alpha *= 0.9772
        if (w.fitted && w.drag < 0 && w.pan === null) refit(w)
        w.dirty = true
      }
      if (w.dirty) {
        w.dirty = false
        bump()
      }
    })

    s.onPointer((e: ClientPointerEvent) => {
      const px = (e.fine ? e.fine.x : e.x + 0.5) * 2
      const py = (e.fine ? e.fine.y : e.y + 0.5) * 4
      w.ptr = { x: px, y: py }
      if (e.type === 'leave') {
        setHover(w, -1)
      } else if (e.type === 'down' && e.button === 'left') {
        const node = pick(w, px, py)
        w.down = { x: px, y: py, node }
        w.moved = false
        if (node >= 0) {
          w.drag = node
          w.fixed[node] = 1
        } else w.pan = { x: px, y: py }
      } else if (e.type === 'move' && e.button === 'left' && w.down) {
        if (Math.hypot(px - w.down.x, py - w.down.y) > 3) w.moved = true
        if (w.drag >= 0 && w.moved) {
          const [wx, wy] = toWorld(w, px, py)
          w.x[w.drag] = wx
          w.y[w.drag] = wy
          w.alpha = Math.max(w.alpha, 0.3)
        } else if (w.pan && w.moved) {
          w.cx -= (px - w.pan.x) / w.zoom
          w.cy -= (py - w.pan.y) / w.zoom
          w.pan = { x: px, y: py }
          w.fitted = false
        }
      } else if (e.type === 'move') {
        setHover(w, pick(w, px, py))
      } else if (e.type === 'up') {
        const d = w.down
        if (w.drag >= 0) w.fixed[w.drag] = 0
        if (d && !w.moved) {
          if (d.node >= 0) {
            const dbl = w.lastClick.node === d.node && w.tick - w.lastClick.tick < 10
            w.lastClick = { node: d.node, tick: w.tick }
            w.sel = d.node
            if (dbl && w.props.nodes[d.node].k === 'n') s.post({ type: 'open', p: w.props.nodes[d.node].p, mode: 'at' })
            if (w.fl.local) applyFilters(w)
          } else {
            w.sel = -1
            if (w.fl.local) applyFilters(w)
          }
        }
        w.drag = -1
        w.pan = null
        w.down = null
      }
      w.dirty = true
    })

    s.onKey((e: ClientKeyEvent) => {
      const k = e.key
      if (w.typing) {
        if (k === 'return') w.typing = false
        else if (k === 'backspace') w.query = w.query.slice(0, -1)
        else if (e.ctrl && k === 'u') w.query = ''
        else if (k.length === 1 && !e.ctrl && !e.meta) w.query += k
        w.match = compile(w.query)
        applyFilters(w)
        return
      }
      w.note = ''
      const reapply = () => applyFilters(w)
      if (k === '+' || k === '=') zoomAt(w, 1.25)
      else if (k === '-' || k === '_') zoomAt(w, 0.8)
      else if (k === 'left' || k === 'right' || k === 'up' || k === 'down') {
        const m = 14 / w.zoom
        if (k === 'left') w.cx -= m
        if (k === 'right') w.cx += m
        if (k === 'up') w.cy -= m
        if (k === 'down') w.cy += m
        w.fitted = false
      } else if (k === '0' || k === 'f') {
        w.fitted = true
        fit(w)
      } else if (k === ' ') w.alpha = 1
      else if (k === '/') w.typing = true
      else if (k === 'l') {
        w.fl.local = !w.fl.local
        reapply()
      } else if (k === '[' || k === ']') {
        w.fl.depth = clamp(w.fl.depth + (k === ']' ? 1 : -1), 1, 5)
        if (w.fl.local) reapply()
      } else if (k === 'o') {
        w.fl.orphans = !w.fl.orphans
        reapply()
      } else if (k === 'g') {
        w.fl.ghosts = !w.fl.ghosts
        reapply()
      } else if (k === 'a') {
        w.fl.attach = !w.fl.attach
        reapply()
      } else if (k === 't') {
        w.fl.tags = !w.fl.tags
        reapply()
      } else if (k === 'c') {
        w.fl.folder = !w.fl.folder
        reapply()
      } else if (k === 'n') w.fl.labels = ((w.fl.labels + 1) % 3) as 0 | 1 | 2
      else if (k === '?' || k === 'h') {
        w.fl.help = !w.fl.help
      } else if (k === 'r') {
        s.post({ type: 'rescan' })
        w.note = 'rescanning…'
      } else if (k === 'return' || k === 'w') {
        const i = w.hover >= 0 ? w.hover : w.sel
        if (i >= 0 && w.props.nodes[i].k === 'n') s.post({ type: 'open', p: w.props.nodes[i].p, mode: k === 'w' ? 'wiki' : 'at' })
        else w.note = 'select a note first'
      }
      w.dirty = true
    })
    s.setState({ w, f: 0 })
  } else {
    w = s.state.w
    if (props.rev !== w.rev || props.active !== w.props.active) {
      if (props.rev !== w.rev) rebuild(w, props)
      else w.props = props
    }
  }

  if (s.columns < 10 || s.rows < 4) return <Text dimColor>…</Text>
  if (w.n === 0) {
    return <Text dimColor>{props.error ? 'Scan error: ' + props.error : 'No notes found in ' + props.root + '. Open a vault: /graph <folder>'}</Text>
  }
  return draw(w, s)
}

export default View
