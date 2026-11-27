import { expect, test } from 'claude-code/testing'

import { compile } from './query'
import { buildGraph, parseNote, trimGraph } from './vault'
import type { ParsedNote } from './vault'

const graphOf = (files: Record<string, string>, extra: string[] = []) => {
  const parsed = new Map<string, ParsedNote>()
  for (const [p, text] of Object.entries(files)) parsed.set(p, parseNote(text))
  return buildGraph([...Object.keys(files), ...extra], parsed)
}
const names = (g: ReturnType<typeof graphOf>) =>
  g.edges.map(([a, b]) => g.nodes[a].p + ' -> ' + g.nodes[b].p).sort()

test('wikilinks: alias, heading, block and embed all point at the note', async () => {
  const g = graphOf({
    'a.md': 'See [[b|the B]], [[c#Heading]], [[d#^block]] and ![[e]].',
    'b.md': '',
    'c.md': '',
    'd.md': '',
    'e.md': '',
  })
  expect(names(g)).toEqual(['a.md -> b.md', 'a.md -> c.md', 'a.md -> d.md', 'a.md -> e.md'])
})

test('links in code, comments and frontmatter are not links', async () => {
  const g = graphOf({
    'a.md': [
      '---',
      'related: "[[fm]]"',
      '---',
      'Real [[b]].',
      '`[[inline]]`',
      '```',
      '[[fenced]]',
      '```',
      '<!-- [[commented]] -->',
    ].join('\n'),
    'b.md': '',
  })
  expect(names(g)).toEqual(['a.md -> b.md'])
})

test('matches basenames case-insensitively and prefers the same folder, then the shortest path', async () => {
  const g = graphOf({
    'x/note.md': '[[Other]]',
    'x/other.md': '',
    'y/z/other.md': '',
    'top.md': '[[other]]',
  })
  expect(names(g)).toEqual(['top.md -> x/other.md', 'x/note.md -> x/other.md'])
})

test('a folder path in a link picks between notes of one name', async () => {
  const g = graphOf({
    'a.md': '[[y/z/other]]',
    'x/other.md': '',
    'y/z/other.md': '',
  })
  expect(names(g)).toEqual(['a.md -> y/z/other.md'])
})

test('an unresolved link becomes one ghost node, shared by its names', async () => {
  const g = graphOf({ 'a.md': '[[Missing]]', 'b.md': '[[missing]] [[Missing#h]]' })
  const ghosts = g.nodes.filter(n => n.k === 'g')
  expect(ghosts.length).toBe(1)
  expect(ghosts[0].d).toBe(2)
})

test('relative markdown links count, urls and anchors do not', async () => {
  const g = graphOf({
    'docs/a.md': '[b](b.md) [up](../top.md) [web](https://x.io/y.md) [anchor](#h) [gone](nope.md)',
    'docs/b.md': '',
    'top.md': '',
  })
  expect(names(g)).toEqual(['docs/a.md -> docs/b.md', 'docs/a.md -> nope', 'docs/a.md -> top.md'])
})

test('attachments are nodes, even when nobody links them', async () => {
  const g = graphOf({ 'a.md': '![[pic.png]]' }, ['img/pic.png', 'img/lonely.pdf'])
  expect(g.nodes.filter(n => n.k === 'a').map(n => n.p).sort()).toEqual(['img/lonely.pdf', 'img/pic.png'])
  expect(names(g)).toEqual(['a.md -> img/pic.png'])
})

test('tags come from frontmatter and prose, and become nodes', async () => {
  const p = parseNote('---\ntags: [one, two]\n---\nText #three and a #4 and `#code`.\n# Heading')
  expect(p.tags.sort()).toEqual(['one', 'three', 'two'])
})

test('a self link and a repeated link add nothing', async () => {
  const g = graphOf({ 'a.md': '[[a]] [[b]] [[b]]', 'b.md': '' })
  expect(names(g)).toEqual(['a.md -> b.md'])
  expect(g.nodes[0].d).toBe(1)
})

test('a mutual link is one line, and counts once for each note', async () => {
  const g = graphOf({ 'a.md': '[[b]]', 'b.md': '[[a]]' })
  expect(g.edges.length).toBe(1)
  expect(g.nodes.map(n => n.d)).toEqual([1, 1])
})

test('trimming keeps the best-connected nodes and the links among them', async () => {
  const g = graphOf({ 'a.md': '[[b]] [[c]] [[d]]', 'b.md': '[[c]]', 'c.md': '', 'd.md': '', 'e.md': '' })
  const t = trimGraph(g, 3)
  expect(t.nodes.map(n => n.p)).toEqual(['a.md', 'b.md', 'c.md'])
  expect(t.edges.length).toBe(3)
})

test('search: words, OR, negation, path:, file: and tag:', async () => {
  const n = (path: string, tags: string[] = []) => ({ path, name: path.replace(/^.*\//, '').replace(/\.md$/, ''), tags, kind: 'n' })
  expect(compile('')).toBe(null)
  expect(compile('alpha')?.(n('x/Alpha.md'))).toBe(true)
  expect(compile('alpha beta')?.(n('x/alpha.md'))).toBe(false)
  expect(compile('alpha OR beta')?.(n('x/beta.md'))).toBe(true)
  expect(compile('-alpha')?.(n('x/alpha.md'))).toBe(false)
  expect(compile('path:x/')?.(n('x/a.md'))).toBe(true)
  expect(compile('file:a')?.(n('x/b.md'))).toBe(false)
  expect(compile('tag:#proj')?.(n('a.md', ['proj/sub']))).toBe(true)
})
