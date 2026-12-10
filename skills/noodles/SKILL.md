---
name: noodles
description: Work with GitHub Noodles, status updates, Docs, Pages, and Context. Use for handoffs from a Noodle, Doc, or selected passage, including resumed work, spec refinement, and linking a resulting PR. Also use for HTML Docs, dashboards, and reports in a Noodle.
---

# Noodles

## Find and read a Noodle

Use the supplied URL or list the account's Noodles with `noodle_list`. For
explicit coordinates, pass `owner`; add `owner_type: user` for personal
accounts. Keep owner-neutral links as URLs. Include the Doc ID when the tool
requires it. For a Canvas selection, check `requiredToolInputProperties`
against the advertised `readTool` schema before using `readArguments`.

For the Noodle's homepage, overview, or description, read its home Doc with
`noodle_get_doc` using the `overview_document_id` from `noodle_get`. If that
ID is missing, report the home Doc as unavailable. `noodle_list_docs` lists
the other Pages and their types:

| Page | Read with |
|---|---|
| Markdown Doc | `noodle_get_doc` |
| HTML Doc | `noodle_get_doc_html` with the Noodle locator and `document_id` |
| Doodle (listed as `type: "corkboard"`) | `noodle_get_doodle` |

Read a listed Context item with `noodle_get_context_item` before using,
updating, or deleting it. Use the returned name when describing it. Follow
relevant `link` items with the native tool for the destination.

## Handoffs and setup

For new or resumed handoffs, follow the [Doc handoff steps](reference/context-assembly.md#doc-implementation-handoffs).
For other multi-source tasks, see [linked sources](reference/context-assembly.md#linked-sources).
Identify the code repository from the Doc, related context, and workspace;
ask if it remains unclear. Use native GitHub tools for issues, sub-issues,
pull requests, labels, and lifecycle changes in the named repository.

For Bootstrap, follow the [resource approval and readiness steps](reference/bootstrap.md).
When the host supports session naming, use the title returned by the Noodle
or Doc read: `Bootstrap <Noodle title>`, `<Doc title>`, or
`<Doc title>: <short selection summary>`. Successful Noodle calls in
write-capable sessions record activity on a best-effort basis.

## Updating a Noodle

Confirm the target and proposed change before writing. A direct request
naming both is approval. Share drafts in chat until the user approves their
content and destination. A code handoff also authorizes the scoped PR link
described in the handoff steps. Run each write once; if its outcome is
uncertain, check the current state before another attempt.

- Use `noodle_create_doc` to create a Page. Pass `parent_document_id` for a
  child Page. Set `title` separately from the body; don't repeat it as a heading.
- Use `noodle_update_doc_title` to retitle a Doc. Retitling the home Doc also
  renames the Noodle; mention that when confirming the change.
- Confirm the destination before moving or reordering a Page. On conflict,
  refresh the list and reconfirm. The home Doc is outside the Pages tree:
  don't move it or use its ID as `parent_document_id` or `before_document_id`.
- See [HTML Docs](reference/html-docs.md) for creation and replacement,
  [Doodles](reference/doodles.md) for drawings and diagrams,
  [Sections](reference/sections.md) for bookmark colors, and
  [starred pages](reference/starred-pages.md) for personal stars and ordering.
- Before deleting a Section, confirm whether to move its descendants up or
  delete them. Read decision history before removing a transition.

### Publishing to Updates

The Updates feed belongs to the Noodle, not to a Page. Use
`noodle_list_status_updates` (oldest first) to find entries and
`noodle_get_status_update` to read one. Before publishing, show the target
Noodle, status (`on_track`, `at_risk`, or `off_track`), title (or note that
GitHub sets a default), and exact Markdown. Wait for approval, then call
`noodle_create_status_update` once. If any detail changes, ask again. The
result contains metadata only; read the update by its `id` to see the
Markdown. If the outcome is uncertain, list the updates before trying again.
If an error says the update was created, don't publish again; read it with
the `status_update_id` given in the error. If the tool is unavailable, report
that the update was not posted. Do not edit the home Doc or create a Page
instead.

### Editing an existing Update

Pass the entry's `id` from `noodle_list_status_updates` as
`status_update_id`. Edit the update in place. Don't post a second update or
use Doc or Page tools to change it.

- To change the title, status badge, or both, use `noodle_update_status_update`
  and send only the requested fields. If a combined change fails, the title
  may already be saved. Reread with `noodle_get_status_update` and retry only
  what still needs to change.
- To edit the body, read it with `noodle_get_status_update`, then use
  `noodle_edit_status_update_markdown`. Prefer `operation.type: replace_passage`
  with `old_markdown` that matches exactly once and the approved `new_markdown`.
  Use `operation.type: replace_document` with the new `markdown` to fill an
  empty body, or to replace the whole body on explicit request. Before
  replacing a non-empty body, explain that replacement removes inline comment
  highlights and confirm. Pass the read's `base_sequence` as
  `expected_base_sequence`. An empty replacement clears the body but keeps
  the update. If GitHub refuses whole-body replacement, don't resend it;
  report the refusal and offer a passage edit instead. The result contains
  only `base_sequence` and `changed`; reread to see the Markdown.

### Editing Markdown

Read the Doc with `noodle_get_doc`, then pass its `base_sequence` to
`noodle_edit_doc_markdown` (including `0` for a blank Doc). Use
`replace_passage` with text that matches exactly once, including Markdown
syntax and escaping. Reserve `replace_document` for filling a blank Doc or
iterating on a brand-new draft: it removes inline comment highlights. Use
the same rules for decision Markdown.

For Docs, decisions, and status updates, on `409` or a passage-not-found
refusal, reread the affected entry once, revise the edit, and get approval
before writing again. If the same refusal returns or the error says not to
retry, stop and report it.

If a tool is unavailable or fails, report the operation and specific error.
Continue unrelated work without bypassing the configured connection.
