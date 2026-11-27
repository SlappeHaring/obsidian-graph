/** One node of the graph: `p` is the vault path (note, attachment), the link text
 *  (unresolved), or `#tag`; `k` its kind; `d` its link count; `t` a note's tags. */
export type GNode = { p: string; k: 'n' | 'g' | 'a' | 't'; d: number; t?: string[] }

/** Obsidian's graph.json settings, with Obsidian's own names and defaults. */
export type GraphCfg = {
  search: string
  showTags: boolean
  showAttachments: boolean
  hideUnresolved: boolean
  showOrphans: boolean
  groups: { query: string; color: string }[]
  showArrow: boolean
  textFadeMultiplier: number
  nodeSizeMultiplier: number
  lineSizeMultiplier: number
  centerStrength: number
  repelStrength: number
  linkStrength: number
  linkDistance: number
}

/** What the pane hands the graph drawing as props. */
export type GraphData = {
  rev: number
  root: string
  prefix: string
  nodes: GNode[]
  edges: [number, number][]
  cfg: GraphCfg
  truncated: number
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'obsidian-graph': {
      view: Shaped<GraphData | null>
      active: Shaped<string>
    }
  }
}
