import { expect, test } from 'claude-code/testing'

import type { GraphData } from '../types'

const data: GraphData = {
  rev: 1,
  root: '/vault',
  prefix: '',
  nodes: [
    { p: 'hub.md', k: 'n', d: 3 },
    { p: 'a.md', k: 'n', d: 1 },
    { p: 'b.md', k: 'n', d: 1 },
    { p: 'c.md', k: 'n', d: 1 },
    { p: 'lonely.md', k: 'n', d: 0 },
  ],
  edges: [
    [0, 1],
    [0, 2],
    [0, 3],
  ],
  cfg: {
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
  },
  truncated: 0,
  error: '',
}

const PANE = {
  plugin: 'obsidian-graph',
  component: 'Pane',
  requestId: 'graph',
  props: {
    title: 'Graph',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const seed = (on: (event: string, hook: (...a: never[]) => unknown) => void) =>
  on('state.get', ((_: unknown, e: { key: string }) => ({
    value:
      e.key === 'view'
        ? { value: { shape: 'view-1', value: data }, version: 1 }
        : { value: { shape: 'active-1', value: '' }, version: 1 },
  })) as never)

const screen = async (ui: { findAll: (q: { type: string; in: string }) => Promise<{ text?: string }[]> }) =>
  (await ui.findAll({ type: 'Text', in: 'graph' })).map(t => t.text).join(' ')

// The layout keeps moving for a while: hover cells until the status line names the note.
const locate = async (ui: any, name: string): Promise<{ x: number; y: number }> => {
  for (let y = 0; y < 28; y++) {
    for (let x = 10; x < 75; x += 2) {
      await ui.pointer({ type: 'move', x, y })
      await ui.advance(40)
      const s = (await ui.findAll({ type: 'Text', in: 'graph' })).map((q: { text?: string }) => q.text).join(' ')
      if (s.includes('● ' + name)) return { x, y }
    }
  }
  throw new Error('no node named ' + name)
}

test('the pane draws the graph as braille with the hub labelled', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.resize({ columns: 80, rows: 30, in: 'graph' })
  await ui.advance(500)
  const text = await screen(ui)
  expect(text).toMatch(/[⠁-⣿]/)
  expect(text).toMatch(/hub/)
  expect(text).toMatch(/5 nodes . 3 links/)
  await ui.unmount()
})

test('keys filter the graph: o hides orphans, / searches', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.resize({ columns: 80, rows: 30, in: 'graph' })
  await ui.key({ key: 'o' })
  await ui.advance(100)
  expect((await screen(ui)).replace(/\s+/g, ' ').slice(-400)).toMatch(/4 nodes . 3 links . no orphans/)
  await ui.key({ key: 'o' })
  await ui.key({ key: '/' })
  await ui.key({ key: 'a' })
  await ui.key({ key: '.' })
  await ui.key({ key: 'return' })
  await ui.advance(100)
  expect(await screen(ui)).toMatch(/1 nodes . 0 links . \/a\./)
  await ui.unmount()
})

test('the hovered note is named in the status line', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.resize({ columns: 80, rows: 30, in: 'graph' })
  await ui.advance(2000)
  await locate(ui, 'hub')
  expect(await screen(ui)).toMatch(/● hub\s+3 links\s+hub\.md/)
  await ui.unmount()
})

test('/graph scans the vault; a double click puts @note in the prompt', { timeoutMs: 30000 }, async ($, on) => {
  const files: Record<string, string> = {
    '/vault/hub.md': 'Links [[a]] and [[b]] and [[Ghost]].',
    '/vault/a.md': 'Back to [[hub]].',
    '/vault/sub folder/b.md': 'Alone.',
  }
  const entry = (name: string, kind: 'file' | 'dir') => ({ name, kind, size: 10, mtimeMs: 1000, isLink: false })
  const store = new Map<string, unknown>()
  const fills: { text: string; mode?: string }[] = []

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', () => ({ text: '' }))
  on('session.cwd', () => ({ value: '/vault' }))
  on('clock.now', () => ({ value: 1 }))
  on('clock.every', () => ({ value: undefined }))
  let isOpen = false
  on('ui.panes', () => ({ value: isOpen ? [{ id: 'graph', title: 'Graph', isShown: true, isFocused: false, isPlaced: true }] : [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'graph' } }))
  on('fs.exists', (_, e) => ({ value: /\.obsidian$/.test(e.path) }))
  on('fs.list', (_, e) => ({
    value: /sub folder$/.test(e.path)
      ? [entry('b.md', 'file')]
      : [entry('hub.md', 'file'), entry('a.md', 'file'), entry('sub folder', 'dir'), entry('.obsidian', 'dir')],
  }))
  on('fs.read', (_, e) => {
    const path = e.path.split(String.fromCharCode(92)).join('/')
    const text = files[Object.keys(files).find(k => path.endsWith(k)) ?? '']
    return { value: text ?? '{}' }
  })
  on('state.get', (_, e) => ({ value: { value: store.get(e.plugin + '/' + e.key), version: store.has(e.plugin + '/' + e.key) ? 1 : 0 } }))
  on('state.set', (_, e) => {
    store.set(e.plugin + '/' + e.key, e.value)
    return { value: { isSet: true, version: 1 } }
  })
  on('prompt.fill', (_, e) => {
    fills.push({ text: e.text, mode: e.mode })
    return { isFilled: true }
  })

  await $.session.start({ cwd: '/vault', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'graph', args: '' } as never)
  isOpen = true

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.resize({ columns: 80, rows: 30, in: 'graph' })
  await ui.advance(2000)
  const text = (await screen(ui)).replace(/\s+/g, ' ')
  expect(text.slice(-260)).toMatch(/4 nodes . 3 links/)

  const at = await locate(ui, 'hub')
  for (let i = 0; i < 2; i++) {
    await ui.pointer({ type: 'down', ...at, button: 'left' })
    await ui.pointer({ type: 'up', ...at, button: 'left' })
  }
  await ui.advance(100)
  expect(fills).toEqual([{ text: '@hub.md ', mode: 'insert' }])

  // A note in a folder with a space is quoted, and w asks for a wikilink.
  const b = await locate(ui, 'b')
  await ui.pointer({ type: 'move', ...b })
  await ui.key({ key: 'return' })
  await ui.advance(100)
  await ui.key({ key: 'w' })
  await ui.advance(100)
  expect(fills.slice(1)).toEqual([
    { text: '@"sub folder/b.md" ', mode: 'insert' },
    { text: '[[b]] ', mode: 'insert' },
  ])
  await ui.unmount()
})

test('a surface without the Client element says the graph is a terminal view', async ($, on) => {
  on('state.get', () => ({ value: { value: undefined, version: 0 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text' }))?.text).toMatch(/terminal/)
  await ui.unmount()
})
