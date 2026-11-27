import type { GNode } from '../types'

// Parsing a note and resolving its links the way Obsidian does (and the way the
// obsidian-notes linter does): wikilinks by basename, narrowed by a folder path;
// code, comments and frontmatter are not prose; unresolved links become ghosts.

export type RawLink = { name: string; embed: boolean; md: boolean }
export type ParsedNote = { links: RawLink[]; tags: string[] }
export type Built = { nodes: GNode[]; edges: [number, number][] }

const WIKI = /(!?)\[\[([^\]|#]*?)(#[^\]|]*)?(\\?\|[^\]]*)?\]\]/g
const MDLINK = /(!?)\[(?:[^\]\\]|\\.)*\]\((?:<([^>]*)>|([^)\s]+))(?:\s+"[^"]*")?\)/g
const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/
const QUOTE = /^\s{0,3}(?:>\s?)+/
const ATTACH = new Set('png jpg jpeg gif svg webp bmp avif pdf mp3 wav ogg flac m4a webm mp4 mov mkv canvas'.split(' '))

const split = (text: string): { fm: string; body: string } => {
  const t = text.replace(/^﻿/, '')
  if (!/^---[ \t]*\r?\n/.test(t)) return { fm: '', body: t }
  const m = /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(t.slice(3))
  if (!m) return { fm: '', body: t }
  const end = 3 + m.index + m[0].length
  return { fm: t.slice(0, end), body: t.slice(end) }
}

/** The text of a note that is prose: no fenced or inline code, no HTML comments. */
export const proseOf = (body: string): string => {
  const noComments = body.replace(/<!--[\s\S]*?-->/g, ' ')
  let fence: string | null = null
  const out: string[] = []
  for (const line of noComments.split('\n')) {
    const core = line.replace(QUOTE, '')
    if (fence === null) {
      const m = FENCE_OPEN.exec(core)
      if (m) {
        fence = m[1]
        continue
      }
      out.push(line.replace(/`[^`\n]*`/g, ' '))
    } else {
      const m = FENCE_CLOSE.exec(core)
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null
    }
  }
  return out.join('\n')
}

const fmTags = (fm: string): string[] => {
  const out: string[] = []
  const lines = fm.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = /^tags?\s*:\s*(.*)$/i.exec(lines[i])
    if (!m) continue
    const rest = m[1].trim()
    if (rest) {
      for (const x of rest.replace(/^\[|\]$/g, '').split(/[,\s]+/)) if (x) out.push(x.replace(/^#|["']/g, ''))
    } else {
      for (let j = i + 1; j < lines.length; j++) {
        const li = /^\s*-\s*(.+?)\s*$/.exec(lines[j])
        if (!li) break
        out.push(li[1].replace(/^#|["']/g, ''))
      }
    }
  }
  return out.filter(Boolean)
}

export const parseNote = (text: string): ParsedNote => {
  const { fm, body } = split(text)
  const prose = proseOf(body)
  const links: RawLink[] = []
  for (const m of prose.matchAll(WIKI)) {
    const name = (m[2] ?? '').trim().replace(/\\$/, '')
    if (name) links.push({ name, embed: m[1] === '!', md: false })
  }
  for (const m of prose.matchAll(MDLINK)) {
    const raw = m[2] ?? m[3] ?? ''
    if (!raw || raw.startsWith('#') || raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) continue
    links.push({ name: raw, embed: m[1] === '!', md: true })
  }
  const tags = new Set(fmTags(fm))
  const tagText = prose.replace(WIKI, ' ').replace(MDLINK, ' ')
  for (const m of tagText.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu)) tags.add(m[1])
  return { links, tags: [...tags] }
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const stemOf = (p: string) => baseOf(p).replace(/\.md$/i, '')
const extOf = (p: string) => {
  const b = baseOf(p)
  return b.includes('.') ? b.slice(b.lastIndexOf('.') + 1).toLowerCase() : ''
}

const normalize = (p: string): string => {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const a = m.get(k)
  if (a) a.push(v)
  else m.set(k, [v])
}

/**
 * Builds the graph of a vault. `paths` is every file (vault-relative, `/`),
 * `parsed` the parsed notes by path. Notes are nodes; each link adds an edge to
 * the note, attachment or ghost (unresolved) it names; tags are nodes too.
 */
export const buildGraph = (paths: string[], parsed: Map<string, ParsedNote>): Built => {
  const byBase = new Map<string, string[]>()
  const byName = new Map<string, string[]>()
  const byPath = new Map<string, string>()
  for (const p of paths) {
    byPath.set(p.toLowerCase(), p)
    push(byName, baseOf(p).toLowerCase(), p)
    if (/\.md$/i.test(p)) push(byBase, stemOf(p).toLowerCase(), p)
  }

  const pick = (cands: string[], from: string): string | undefined => {
    if (cands.length <= 1) return cands[0]
    const here = dirOf(from)
    return [...cands].sort((a, b) => {
      const sa = dirOf(a) === here ? 0 : 1
      const sb = dirOf(b) === here ? 0 : 1
      return sa - sb || a.split('/').length - b.split('/').length || a.localeCompare(b)
    })[0]
  }

  const resolveWiki = (name: string, embed: boolean, from: string): string | undefined => {
    const n = name.trim()
    const base = baseOf(n).toLowerCase()
    const stem = base.replace(/\.md$/, '')
    const ext = extOf(n)
    const attachment = ext !== '' && ext !== 'md' && ext.length <= 5 && /^[a-z0-9]+$/.test(ext)
    let cands = embed || attachment ? (byName.get(base) ?? byName.get(stem + '.md') ?? []) : (byBase.get(stem) ?? [])
    if (n.includes('/')) {
      const want = n.toLowerCase().replace(/\.md$/, '')
      const exact = cands.filter(c => {
        const l = c.toLowerCase()
        return l.endsWith('/' + want + '.md') || l.endsWith('/' + want) || l === want + '.md' || l === want
      })
      cands = exact.length ? exact : cands
    }
    return pick(cands, from)
  }

  const resolveMd = (raw: string, from: string): { path?: string; name: string } => {
    let t = raw
    try {
      t = decodeURIComponent(raw)
    } catch {
      /* keep the text as written */
    }
    t = t.replace(/[?#].*$/, '').replace(/\\/g, '/')
    const full = t.startsWith('/') ? normalize(t) : normalize(dirOf(from) + '/' + t)
    const hit = byPath.get(full.toLowerCase()) ?? byPath.get(full.toLowerCase() + '.md')
    return { path: hit, name: stemOf(t) || t }
  }

  const index = new Map<string, number>()
  const nodes: GNode[] = []
  const add = (key: string, node: GNode): number => {
    let i = index.get(key)
    if (i === undefined) {
      i = nodes.length
      index.set(key, i)
      nodes.push(node)
    }
    return i
  }

  for (const p of paths) if (/\.md$/i.test(p)) add(p, { p, k: 'n', d: 0 })
  const seen = new Set<string>()
  const edges: [number, number][] = []
  const link = (a: number, b: number) => {
    if (a === b) return
    const key = a < b ? a + ':' + b : b + ':' + a // one line for a mutual link, as Obsidian draws it
    if (seen.has(key)) return
    seen.add(key)
    edges.push([a, b])
  }

  for (const [from, note] of parsed) {
    const a = index.get(from)
    if (a === undefined) continue
    for (const l of note.links) {
      let target: string | undefined
      let ghost = l.name
      if (l.md) {
        const r = resolveMd(l.name, from)
        target = r.path
        ghost = r.name
      } else target = resolveWiki(l.name, l.embed, from)
      let b: number
      if (target !== undefined) {
        const ext = extOf(target)
        b = index.get(target) ?? (ext !== 'md' && ATTACH.has(ext) ? add(target, { p: target, k: 'a', d: 0 }) : -1)
        if (b === -1) continue
      } else {
        const name = stemOf(ghost.trim())
        if (!name) continue
        b = add('g:' + name.toLowerCase(), { p: name, k: 'g', d: 0 })
      }
      link(a, b)
    }
    if (note.tags.length) {
      nodes[a].t = note.tags
      for (const t of note.tags) link(a, add('#' + t.toLowerCase(), { p: '#' + t, k: 't', d: 0 }))
    }
  }
  // Attachments nobody links to are orphans when attachments are shown.
  for (const p of paths) {
    const ext = extOf(p)
    if (ext !== 'md' && ATTACH.has(ext)) add(p, { p, k: 'a', d: 0 })
  }
  for (const [a, b] of edges) {
    nodes[a].d++
    nodes[b].d++
  }
  return { nodes, edges }
}

/** Keeps the `keep` best-connected nodes (notes before the rest on a tie). */
export const trimGraph = (g: Built, keep: number): Built => {
  if (g.nodes.length <= keep) return g
  const rank = g.nodes
    .map((n, i) => ({ i, s: n.d * 2 + (n.k === 'n' ? 1 : 0) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, keep)
  rank.sort((a, b) => a.i - b.i)
  const map = new Map<number, number>()
  rank.forEach((r, j) => map.set(r.i, j))
  const nodes = rank.map(r => g.nodes[r.i])
  const edges: [number, number][] = []
  for (const [a, b] of g.edges) {
    const x = map.get(a)
    const y = map.get(b)
    if (x !== undefined && y !== undefined) edges.push([x, y])
  }
  return { nodes, edges }
}
