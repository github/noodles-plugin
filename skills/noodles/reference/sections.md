# Sections

Every Section has a bookmark. To read its color, find the Section in
`noodle_list_docs` and check its `color` field. A name is the selected color;
`null` means no color is selected. A missing key means the color wasn’t reported.

Use `noodle_create_section` to create a root Section with its bookmark color.
Omit `color` or pass `null` to leave it unset. For an existing Section, use
`noodle_update_section` with the Noodle locator and `document_id`. Pass `null`
to clear the color, or omit `color` to keep it unchanged.

Both tools accept `blue`, `green`, `yellow`, `orange`, `red`, `purple`, and
`gray`. If the user asks for another color, ask which supported color to use.
If the tool lacks a `color` argument, report that setting the color is unavailable.

Check `section.color` in the result. On a mismatch, read the Section again:
the write may have applied. On `404`, check `noodle_list_docs` to confirm the
target exists and is a Section.
