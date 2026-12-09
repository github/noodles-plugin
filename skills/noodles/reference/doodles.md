# Doodles

Create a Doodle with `noodle_create_doc` and `type: "doodle"`. Omit `markdown`
and `html`. To edit an existing Doodle, read it with `noodle_get_doodle` and
pass its revision to `noodle_edit_doodle` with the approved batch of edits.
On conflict, reread the Doodle and get approval for the revised batch.

Deleting a shape also removes eligible attached connectors; include those
connectors when confirming the deletion. Text and drawing shapes cannot be
connector endpoints. To reset a connector's route, supply both `bend: null`
and `waypoints: []`.

Edit results contain touched entities. Preserve the distinction between visible,
hidden, and skipped entities: a hidden connector can be repaired by updating
its endpoints; a skipped entity can only be explicitly deleted.

Size shapes for their labels. Actors need room below the figure; diamonds and
curved shapes have less usable text space. Keep labels short, leave room for
connectors, and check the rendered board for clipping.

Prefer default fills and text colors for light and dark mode. For colored shapes,
`#dbeafe` and `#dcfce7` adapt to both modes. Check the contrast of custom colors.
