---
name: noodles
description: Work with GitHub Noodles, status updates, Docs, Pages, and Context. Use for handoffs from a Noodle, Doc, or selected passage, including resumed work, spec refinement, and linking a resulting PR. Also use for HTML Docs, dashboards, and reports in a Noodle, and for Noodles setup or authentication errors.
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

When Noodles tools are missing or the user asks for help connecting, use
the [setup router](../../README.md#agent-assisted-setup) for the active
client. If this copy's router doesn't list the client, read the current
[hosted router](https://github.com/github/noodles-plugin#agent-assisted-setup)
and offer to update the plugin. Setup is opt-in: guide the user through
the client's own controls and commands, verify a read, then
[finish the original request](../../docs/setup-auth.md#finish-the-original-request).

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
  delete them. Read a decision's entries before deleting its latest decision
  or reopen entry.
- Describe a decision's status the way the Noodles UI does: Opened, Reopened
  (an open decision whose latest status entry is a reopen), or Decided.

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
instead. To change a published update, don't post a second one unless the
user asks for that.

### Editing Markdown

Read the Doc with `noodle_get_doc`, then pass its `base_sequence` to
`noodle_edit_doc_markdown` (including `0` for a blank Doc). Use
`replace_passage` with text that matches exactly once, including Markdown
syntax and escaping. Reserve `replace_document` for filling a blank Doc or
iterating on a brand-new draft: it removes inline comment highlights.

On `409` or a passage-not-found refusal, reread once, revise the edit, and
get approval before writing again. If the same refusal returns or the error
says not to retry, stop and report it. Use the same rules for decision Markdown.

## Authentication and access errors

Noodles requires `write:noodles` (`read:noodles` for read-only), so standard
GitHub calls can succeed while `noodles-remote` or Noodle Canvas fails with
`re-authentication required`, `401`, `403`, or a `404` when the token lacks
Noodles scope. On the first such error, identify the active client and
follow the [setup router](../../README.md#agent-assisted-setup) and
[shared recovery steps](../../docs/setup-auth.md#troubleshoot-the-connection).
Use only `noodles-remote` tools. Don't infer read-only access from
capability labels or tool lists; only an approved write that fails shows
it, so report that write's exact error. These host notes are reminders,
not replacements for those steps:

- **Copilot App:** Enable **Settings > Experimental > Noodles**. If Noodles
  still asks to re-authenticate while signed in, open **Settings > Accounts**
  and choose **Account actions > Update authorization** for your GitHub account
  (**Customize > Installed > Sign in** reuses the existing account token).
- **GitHub CLI (`gh`) — Copilot CLI, Claude Code, and Pi:** In a shell without
  `GH_TOKEN` or `GITHUB_TOKEN` set, run
  `gh auth refresh --hostname github.com --scopes write:noodles`. Start Copilot
  CLI with `(token="$(gh auth token --hostname github.com)" && COPILOT_GITHUB_TOKEN="$token" copilot)`
  (`/login` omits `write:noodles`), paste `gh auth token --hostname github.com`
  into `/plugin configure noodles@github-noodles` (masked field, never chat or
  `! gh auth token`) and restart Claude Code, or restart Pi.
- **Classic PAT:** Update the token at `https://github.com/settings/tokens`
  with `write:noodles`, save the updated token via
  `/plugin configure noodles@github-noodles` in Claude Code (or update your
  configured token environment variable), and restart.
- **Organization SAML SSO:** Complete SSO at `https://noodles.github.com` (or
  authorize your classic PAT for SSO).

If another tool error occurs, report the operation and specific error, and
continue unrelated work without bypassing the configured connection.
