# Plan: from graph view to second brain

Today the mod is a visual graph (`/graph`) that Claude cannot use. The goal is to let Claude use the same
link graph as a tool, and to keep it only if it measurably helps.

## The honest question: does it beat grep?

For keyword lookup ("where do I mention X?") no. `grep` and `glob` are cheaper and already good. The graph
answers questions grep cannot, because the answer is in the link structure, not the text:

| Question | grep | graph |
| --- | --- | --- |
| What links to this note (without knowing its words)? | several greps, misses aliases and `[[x#h]]` forms | one call |
| What is within 2 hops of this note? | many reads | one call |
| How does note A connect to note B? | not feasible | one call (shortest path) |
| Which notes are hubs, orphans, or point at missing notes? | not feasible | one call |
| Which notes mention "Foo" but do not link `[[Foo]]`? | partly | one call (unlinked mentions) |

So the design rule is: the tool is for structure, grep stays for text, and the prompt says so.
Cost matters: a tool's description is paid on every turn, so it must be one small tool with compact output.

## Phase 0: make it right on a real vault
- Run `/graph` on a real vault; tune forces, node size, label density, colors.
- Persist toggles, filters and node positions across sessions (`$.store`), so the layout is stable.
- Light-theme palette; read the terminal theme if the API exposes it.
- Done when: the layout looks like Obsidian's on a 200-note vault and survives a restart.

## Phase 1: Claude can use the graph (the main feature)
One registered tool, `vault` (`$.tool.register`), with an `op` argument. Output is short plain text.

| op | returns |
| --- | --- |
| `links <note>` | outgoing links, backlinks, tags, unresolved targets |
| `near <note> [depth]` | notes within N hops, grouped by distance |
| `path <a> <b>` | shortest link path, or none |
| `hubs [n]`, `orphans`, `ghosts` | structural overview |
| `find <query>` | notes by name, tag or path (Obsidian search syntax; no content search, that is grep's job) |
| `unlinked <note>` | notes whose names appear in this note's text without a link |

Plus:
- A small system-prompt section, only when a vault is detected: when to use `vault` and when to use grep. Aim for under 150 tokens.
- Reads share the scan cache the pane uses, so a call costs no extra file reads.
- The pane shows what Claude queried (highlight the notes of the last `vault` call): the pane becomes Claude's visible working memory.
- Done when: all ops covered by `claude plugin test` on a mocked vault, and the benchmark below passes.

## Phase 2: Claude can grow the graph
- `link <from> <to>`: add a `[[wikilink]]` to a note (insert under a "Related" heading, never rewrite prose).
- `create <name> [from]`: create a note for an unresolved link, from a template, linked back to the source.
- Ghost actions in the pane: key on an unresolved node to create it or ask Claude to draft it.
- Every write goes through the normal Write/Edit permission path, not around it.
- Done when: writes are refused outside the vault, and tests cover idempotence (running `link` twice adds one link).

## Phase 3: second-brain upkeep
- `/graph lint`: orphans, ghosts, duplicate basenames, broken relative links (reuse the `obsidian-notes` linter's rules).
- Recent-changes highlight: notes edited in the last N minutes, by Claude or by you.
- Backlinks panel in the pane for the selected note, with one-key insert.
- Incremental graph updates (patch changed notes instead of rebuilding) for vaults over about 2000 notes.

## Evaluation (decides whether Phase 1 stays)
Write 20 questions about a real vault: 10 relational (backlinks, neighbors, paths, hubs), 10 keyword.
Run each with Claude using only grep/glob/read, and again with the `vault` tool. Record correct or not,
tool calls, and tokens.
- Keep the tool if it wins on the relational set and costs no more than about 5% extra tokens on the keyword set.
- If it does not win, drop Phase 1 and 2 and keep the mod as a visual graph. That is a fine outcome.

## Order
Phase 0, then Phase 1 plus the evaluation, then decide. Phases 2 and 3 only after the evaluation passes.

## Known limits
- Terminals send no scroll-wheel events to the pane, so zoom stays on the keys.
- `[[alias]]` does not resolve to a note, matching Obsidian.
- Above about 1000 notes the pane hides the least-linked ones (props size limit); the `vault` tool should not have that limit.

Related: [README.md](README.md) (what the mod does today).
