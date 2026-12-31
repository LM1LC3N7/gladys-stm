# TODO

## Decisions

- **"Departure approaching" (2026-12-31)**: `src/scenes/triggers.js` follows a
  passage: one run, its calls less than 10 minutes apart at the watched pole and
  the next one. The memory is lost at a restart. An event Gladys refuses is not
  sent again. `stop_sequence` could not be checked without a key: when it is
  missing, the times tell the calls apart.
- Logo (2026-12-09): forbidden. https://www.stm.info/conditions-et-confidentialite: the logos of the site belong to the STM and may not be reproduced without its express consent; the media kit with the logos is reserved for media. Owner Société de transport de Montréal read there. BIXI: no site read, "its respective owner".

## Next patch

Next patch: retry once an event Gladys refuses (rule 3 of _lots/lot33/regle-scenes.md); a restart forgets the thresholds already sent

Next patch: the next bus several days away reads « ~5200 min » (summary, widget, scene action): see _lots/hors-lot/review-voisins-r1.md; a pole drawn at the place of another network's stop still shows its buses (55096)
