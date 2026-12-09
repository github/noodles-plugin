# HTML Docs

Use HTML for a dashboard or report that needs charts or a custom layout.
Use Markdown for prose and simple tables, or a [Doodle](doodles.md)
for a free-form diagram.

## Build a snapshot

Gather the data first. Include only information the readers may see, with its
date and source. Mark missing data as unavailable. The preview blocks network
requests and external assets, and saved `<script>` blocks do not execute.
Use inline styles, semantic tables, SVG or CSS charts, and native controls
such as `<details>`. A live dashboard needs a new data read and a Doc update
for each refresh.

Keep layouts fluid and readable in light and dark themes. Show values as text
beside charts. Escape text and quoted attributes, validate source links as
absolute HTTPS URLs to the expected destination, and keep fetched strings out
of CSS and event handlers. Calculate chart widths from numbers bounded to
0–100%. Make link URLs visible and selectable: navigation stays inside the
preview, where the destination may refuse to load. New tabs are blocked.

## Publish or update

1. If the user named a parent Page, find its `parent_document_id` with
   `noodle_list_docs`.
2. Check that `noodle_create_doc` accepts `type: "html"` and `html`. Pass the
   Noodle locator, `title`, `type: "html"`, and the source as `html` (omit it
   for a blank Page). Omit `markdown`. If creation is unavailable, offer a
   draft in chat or a Markdown alternative with the user's approval.
3. Use the returned `document.id` to read the saved source with
   `noodle_get_doc_html`. Share the `html_url` and as-of date. Distinguish
   checking the saved source from inspecting the rendered preview.

To update an HTML Doc, read it with `noodle_get_doc_html` and preserve
unrelated content. Pass the complete revised `html`, `document_id`, Noodle
write locator, and the read's decimal-string `base_sequence` unchanged as
`expected_base_sequence` to `noodle_replace_doc_html`. On `409`, reread,
reconcile, and get approval for the revised replacement. If the service
rejects the source, report its message and agree on an alternative before
publishing.
