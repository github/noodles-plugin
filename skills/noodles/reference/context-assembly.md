# Working from Noodle sources

## Doc implementation handoffs

For a new or resumed handoff, open the Doc URL (or the Noodle URL if no Doc
was supplied) alongside chat with `open_canvas` and `canvasId: "noodle-doc"`.
If the host has no Noodle Canvas, continue in chat.

Read the current source before acting:

- **Whole Noodle:** use `noodle_get`, then read its home Doc with
  `noodle_get_doc` and the returned `overview_document_id`.
- **Whole Doc:** read the Doc at the supplied URL. The full Doc defines the scope.
- **Selected passage:** find the selection in the current Doc using `Exact text`,
  `Context before`, and `Context after`. Check formatting and link targets.
  If the match is ambiguous or materially changed, ask the user to identify
  the intended passage. Keep implementation within the passage and its section.

If the source describes a concrete change and the handoff asks for
implementation, use the Doc, relevant linked sources, and workspace to
identify the destination. Get explicit user confirmation of the repository,
source branch, and target branch before pushing commits or opening a PR.

If the request is an edit to the Noodle itself (for example, adding a page
or updating the Doc), it isn't a code implementation: make it with the
Noodles tools and the skill's write approval rules. Repository and branch
confirmation applies only when the work pushes commits or opens a PR.

Once the PR is open, link its URL beside the item it implements in the source
Doc. Use the [Markdown edit rules](../SKILL.md#editing-markdown)
and preserve checklist status and surrounding text. Reuse an existing link
to the same PR at that item. If the passage has changed materially or is
ambiguous, ask before editing.

For a rough spec, brainstorm, or non-code page, summarize what is settled and
what still needs a decision. Suggest concrete acceptance criteria or next
steps and ask how the user wants to proceed. Offer to write agreed refinements
back to the Doc before implementation.

## Linked sources

Start with the named source. Follow relevant Pages, typed Context, and links
when they clarify a requirement, dependency, or destination. Read GitHub links
with native GitHub tools and Noodle links with the matching Noodles tool.
Use web retrieval only when no suitable native read exists and policy permits.

Cite the sources that inform the answer. If they disagree, explain the
conflict; item numbers and list order do not establish freshness. Report
failed reads with the operation and error, including per-type errors in a
partial Context list. Continue with readable sources and note any gaps or
limits that affect the answer.
