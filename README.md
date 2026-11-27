# obsidian-graph

An Obsidian-style graph view of a vault's `[[wikilinks]]`, drawn in a Claude Code pane. Type `/graph`
(or `/graph <folder>`; `/graph close` closes it).

The vault is the nearest folder above the session's directory that holds `.obsidian/`, else the
session's directory. Links resolve the way Obsidian resolves them: by file name, case-insensitive,
narrowed by a folder path, the same folder first, then the shortest path. `[[note|alias]]`,
`[[note#heading]]`, `[[note#^block]]`, `![[embed]]` and relative `[text](note.md)` links count; links in
code, comments and frontmatter do not. A link to a note that does not exist is an unresolved (ghost) node.

It reads your Obsidian settings from `.obsidian/graph.json`: filter, tags, attachments, unresolved,
orphans, colour groups, and the four force sliders (centre, repel, link strength, link distance), and
`userIgnoreFilters` from `app.json`. The graph rescans every few seconds while it is open, and when
Claude writes a note.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install obsidian-graph --marketplace SlappeHaring/obsidian-graph
```

From a shell: `claude plugin install obsidian-graph --marketplace SlappeHaring/obsidian-graph`.
Then type `/graph`.

## Use

Click the graph to give it the keyboard (Esc leaves it).

| Do | Result |
| --- | --- |
| hover a note | highlights it, its neighbours and its links; the rest fades |
| drag a note / the background | move the note / pan |
| click, double-click | select / insert `@path/to/note.md` in the prompt |
| `+` `-`, arrows, `0` | zoom (toward the pointer), pan, fit |
| `/` | search: words, `OR`, `-not`, `path:`, `file:`, `tag:`; Enter finishes |
| `l`, `[` `]` | local graph around the selected (or last touched) note, and its depth |
| `o` `g` `a` `t` | toggle orphans, unresolved, attachments, tags |
| `c` `n` | colour by top folder, cycle labels (auto / all / none) |
| `enter`, `w` | insert `@note` / `[[note]]` in the prompt |
| `space`, `r`, `?` | shake the layout, rescan, key help |

**Terminal only for now.** The desktop app and VS Code show a notice instead of the graph.

The terminal sends no scroll-wheel events to the pane, so zoom is on the keys. A note Claude read or
edited is ringed in yellow.

## Docs

- [PLAN.md](PLAN.md): roadmap from graph view to a tool Claude can use; read before changing the design.
