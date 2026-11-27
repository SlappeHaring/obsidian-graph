// Obsidian's search syntax, the part the graph filter and color groups use:
// words (AND), `OR`, `-negation`, "quoted phrases", path:, file:, tag:.
export type Subject = { path: string; name: string; tags: string[]; kind: string }
export type Matcher = (n: Subject) => boolean

const tokens = (src: string): string[] => {
  const out: string[] = []
  const re = /(-?(?:[a-z]+:)?"[^"]*"|\S+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) out.push(m[1])
  return out
}

const term = (raw: string): Matcher => {
  let neg = false
  let t = raw
  if (t.startsWith('-') && t.length > 1) {
    neg = true
    t = t.slice(1)
  }
  let op = ''
  const m = /^(path|file|tag):(.*)$/i.exec(t)
  if (m) {
    op = m[1].toLowerCase()
    t = m[2]
  }
  t = t.replace(/^"(.*)"$/, '$1').toLowerCase()
  let f: Matcher
  if (op === 'path') f = n => n.path.toLowerCase().includes(t)
  else if (op === 'file') f = n => n.name.toLowerCase().includes(t)
  else if (op === 'tag') {
    const want = t.replace(/^#/, '')
    f = n =>
      n.tags.some(x => {
        const y = x.toLowerCase()
        return y === want || y.startsWith(want + '/')
      })
  } else f = n => (n.name + ' ' + n.path + ' ' + n.tags.join(' ')).toLowerCase().includes(t)
  return neg ? n => !f(n) : f
}

/** Compiles a query; null when it is empty (matches everything). */
export const compile = (src: string): Matcher | null => {
  const alts: Matcher[][] = [[]]
  for (const tok of tokens(src)) {
    if (tok === 'OR') alts.push([])
    else alts[alts.length - 1].push(term(tok))
  }
  const live = alts.filter(a => a.length > 0)
  if (live.length === 0) return null
  return n => live.some(all => all.every(f => f(n)))
}
