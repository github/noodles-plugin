# Starred pages

Stars belong to the signed-in user. Each user can star up to 25 pages per
Noodle. Bot and server-to-server tokens cannot manage stars.

Use `noodle_list_starred_docs` with the Noodle locator to read the visible
`starred_document_ids` in display order. For titles, match these IDs against
`noodle_list_docs` and, for the home Doc, `noodle_get`. Those reads alone
do not report stars.

For a requested change, pass the Noodle locator and `document_id`:

| Tool | Effect |
|---|---|
| `noodle_star_doc` | Append a newly starred page to the list. |
| `noodle_unstar_doc` | Remove a page from the list. |
| `noodle_reorder_starred_doc` | Move a page before another starred page's UUID (`before_document_id`), or to the end (explicit `null`). |

All three return the updated `starred_document_ids`. Confirm the destination
before reordering; a page cannot go before itself. Star order is independent
of the Pages tree. If starring tools are missing, report the operation as
unavailable rather than moving or editing a page.

On a reorder `409`, inspect the returned IDs or refresh the list and
reconfirm the destination. Check the current list after an uncertain write.
On a star `422`, report the reason: the page type may be unsupported (for
example, a status update), the ID invalid, or the star limit reached.
