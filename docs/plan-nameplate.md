# Nameplate on the base rim (plan, not started)

A separate two-color plate with the user's text (event, distance, date). It is printed on its own and glued onto the rim of the base by hand. The base stays generic (one per shape and size), so bases can be printed in stock ahead of orders.

Decisions come from the user (2026-11-29 / 2026-11-30). Section 9 lists the questions asked along the way and their answers.

Numbering rule: never renumber sections, phases (N…) or questions (Q…). Add new items at the end.

## 1. Decisions

| # | Decision |
|---|---|
| 1 | The text is on a separate plate, not printed into the base. The user glues it on. |
| 2 | Two colors: the plate in one filament, the raised letters in another. |
| 3 | At most 2 lines. 100 mm: 1 line. 150 and 200 mm: 2 lines. |
| 4 | Letter stroke 0.8 mm, the same at every size. The letters are the same size at every size. |
| 5 | The rim grows wherever the text needs it, on the whole tray (the shape stays the same): 6 / 8 / 10 mm become **8 / 14.5 / 14.5 mm** at 100 / 150 / 200 mm. |
| 6 | English letters, digits and symbols only. No Thai. |
| 7 | Mixed upper and lower case. |
| 8 | Fixed character limit per line, per shape and size. Fitting the words is the user's job. |
| 9 | Monospace font, so the limit is exact. |
| 10 | Square, pentagon, hexagon: the plate sits on the front (south) edge of the rim only. |
| 11 | Circle and ellipse: the plate is a full ring. The text runs along the ring, letter tops toward the center, centered at the bottom (6 o'clock), read left to right from the front. |
| 12 | Plate 1.6 mm thick, letters raised 0.6 mm (the route height). |
| 13 | Two new filament slots, plate and plate text. They never count toward the color limit (printed separately, like the base). |
| 14 | The plate is built separately from the model. Editing the text never makes the model "outdated". |
| 15 | Downloads: body 3MF (no base), base 3MF, plate 3MF, plate STL, body STL (all parts in one file, no base, no color), ZIP (as before, plus the plate STL), GLB for CG in Blender (assembled: body in the base, plate on the rim, with colors). |
| 16 | Sans-serif look: no serifs, double-story a. I, l and 1 differ by shape (plain bar, tail, flag). (added 2026-11-30 after the first font preview) |

## 2. Base rim

- `baseGeometry.rimWidthMm`: `{ 100: 8, 150: 14.5, 200: 14.5 }`. Pocket, floor, height (10.4 mm), magnet holes and the engraved "My Trophy" do not change.
- Flat top of the rim = rim width minus the 0.6 mm lead-in chamfer: 7.4 / 13.9 / 13.9 mm.
- Tray width: square 116.6 / 179.6 / 229.6 mm; the pentagon is the widest (miter corners): 119.5 / 184.8 / 234.8 mm. All fit a 256 mm plate.
- Bump `modelPipelineVersion` (20 → 21): every older model shows as outdated.
- Rebuild the 15 standalone bases (`npm run build:bases`).
- Do this before printing bases in stock and before the P6 test print.

## 3. Plate geometry

**Outline**
- Band on the flat top of the rim: from the chamfer edge (outline + 0.3 + 0.6 mm) to the outer rim edge (outline + 0.3 + rim width), inset 0.2 mm on both sides (Q7), so a small glue misalignment does not hang over an edge.
- Square, pentagon, hexagon: only the band along the bottom edge, cut at both ends along the corner miter lines (a trapezoid that matches the rim segment).
- Circle and ellipse: the whole band (a ring).
- Plate 1.6 mm; letters from the plate top up to +0.6 mm. Letters and plate are two parts with the usual 0.001 mm part gap (`partGapMm`).
- Printed flat, letters up. Every letter starts on the same layer, so one filament change at 1.6 mm prints both colors (AMS, or a pause on a single-nozzle printer).

**Text metrics** (the font from N2, `plateFont`)
- Stroke 0.8 mm. Smallest gap between strokes 0.5 mm, checked by the glyph test print (Q8).
- Centerlines: x-height 2.6 mm (e, s have 3 bars: 3.4 mm of ink), caps 3.9 mm, descenders −1.3 mm. Ink: 4.3 mm above the baseline, 1.7 mm below: 6.0 mm per line.
- 0.5 mm margin inside the plate, 0.5 mm between lines.
- 1 line needs a 7.0 mm plate; 2 lines need 13.5 mm. With the 0.2 mm inset these fill the flat tops exactly (7.4 and 13.9 mm).

**Layout**
- Polygons: straight lines parallel to the bottom edge, letter tops toward the center. Line 1 is the inner one (near the terrain), line 2 the outer one. Each line is centered on the edge.
- Circle and ellipse: each line follows the band, letter tops along the inward normal. Glyph centerlines are densified, then mapped: x becomes the distance along the line's top curve, y the distance outward from it. The capsules are stroked after the mapping, so the stroke stays 0.8 mm. The top of a line is its shortest side, so gaps only grow below it.
- Line 1 inner, line 2 outer, both centered at 6 o'clock. On the far half of the ring the text reads upside down from the front (like a coin).

**Character limits** (computed by `PlateLineLimits`, N3)
- Polygons: the length of the edge at the line's top (the shorter side of the trapezoid), minus the margin at each end (0.5 mm square to the corner bisector: 0.71 mm along the edge on the square, 0.62 on the pentagon, 0.58 on the hexagon), divided by the cell width.
- Rings: the length of the line's top curve divided by the cell width, minus 1 (one empty cell where the two ends meet).
- The first draft assumed 3.8 mm cells. The widest glyphs (m, w, M, W: 3 stems) need 3.4 mm of ink, so 4 mm cells keep 0.6 mm between them.

| Size | Line | Square | Pentagon | Hexagon | Circle | Ellipse |
|---|---|---|---|---|---|---|
| 100 | 1 | 25 | 15 | 12 | 80 | 70 |
| 150 | 1 | 37 | 23 | 18 | 119 | 105 |
| 150 | 2 | 41 | 25 | 20 | 129 | 115 |
| 200 | 1 | 50 | 31 | 25 | 158 | 139 |
| 200 | 2 | 53 | 33 | 27 | 168 | 149 |

- One function computes the limits from the outline and the font (`PlateLineLimits(shape, sizeMm)` in `libs/common`). project-service validates with it, and the project view carries the result for the frontend.

## 4. Font

- Hand-made single-stroke glyphs in mm, `apps/model-service/src/plate/plate-font.ts`. No font package. The base engraving keeps its own glyphs (`base/stroke-glyphs.ts`), so the base files did not change.
- Characters: `A–Z`, `a–z`, `0–9`, space, and the symbols `. , : - / & ' ! ( ) #` (Q2).
- Sans-serif (decision 16): no serifs, double-story a; I is a plain bar, l has a tail, 1 a flag.
- Monospace: every glyph has the same 4 mm cell. Wide glyphs (m, w, M, W) are drawn to fit the cell; narrow ones (i, l, 1) are centered in it.
- The metrics and the character list are in `libs/contracts` (`plateFont`, `plateCharacters`), so project-service can compute the limits without the glyphs.
- Test: every glyph built with the 0.8 mm stroke has no gap under 0.5 mm and no stroke under 0.8 mm (opening and closing checks on its section).
- Test print of a glyph sheet before the plate work (N2, Q6), to check that the letters read well.

## 5. Project settings and colors

- `ProjectRecord.plate: { lines: string[] }`, 0–2 lines. Older projects read as no lines. New projects start empty (Q9). No text means no plate: the plate buttons are hidden.
- PATCH `plate.lines`. The gateway DTO checks the type, at most 2 lines and a rough length cap. project-service checks the characters and the limit for the project's shape and size; a failure is `INVALID_PLATE_TEXT` (400) with `details.reason` `badCharacter`, `tooLong` or `tooManyLines`.
- A shape or size change that puts the text over the new limit (or moves a 2-line project to 100 mm) keeps the text. The project view marks it over the limit, and the plate buttons stay hidden until it fits (Q3).
- `colorSlots` gets `plate` and `plateText`. They follow the project material, like every slot. They are not in `PrintSlots` (color limit) and not in the model config hash.
- Defaults (Q1): plate Black, plate text White. PLA: Bambu Lab PLA Basic Black (`bambu-pla-basic-black`) and Jade White (`bambu-pla-basic-jade-white`). PETG: Bambu Lab PETG HF Black (`bambu-petg-hf-black`) and White (`bambu-petg-hf-white`). Older projects read with these defaults.
- Wordings: the plate section, the line inputs and counters, the buttons, the errors (`seed/wordings.json`).

## 6. Files and downloads

| Button | File | Built |
|---|---|---|
| Body 3MF | `model.3mf`: the colored parts, no base (from pipeline 21) | at generation |
| Body STL | `piece.stl`: every part in one binary STL, each part its own shell, no base, no color. A slicer splits it into parts. | at generation |
| Base 3MF | `base.3mf`: the base alone, no color | at generation |
| ZIP | the stored `parts.zip` (one STL per filament + base STL + `ATTRIBUTION.txt`) plus the plate STLs | at download |
| Plate 3MF | 2 parts (plate, plate text) in one parent object, each with its filament color and full filament name | at download |
| Plate STL | both plate parts in one STL, each its own shell | at download |
| GLB | assembled scene for Blender | at download |

- ZIP plate entries: one STL per filament, `…-plate.stl` and `…-plate-text.stl` (Q5). Built by copying the stored ZIP's entries as they are and adding the plate entries (a small ZIP append, no recompression). Without plate text the stored ZIP is served.
- STL has no color: binary STL has no standard color field, and Bambu Studio, PrusaSlicer and OrcaSlicer read none. In a slicer the user picks a filament per part anyway; the 3MF names the filament of each part.
- GLB (glTF 2.0 binary, written by hand, no package):
  - One node per body part (named like the 3MF part), the base, the plate and the plate text.
  - Materials: base color from each slot's filament hex (sRGB converted to linear), metallic 0.
  - Meters (mm × 0.001), Z-up converted to glTF Y-up. Blender imports it at real size.
  - Assembled: base at the origin, body bottom on the pocket floor (6.4 mm), plate bottom on the rim top (10.4 mm).
  - No normals attribute (the spec gives flat normals). Check the shading in Blender.
- Files built at download are cached per model and plate text (`models/<id>/parts-<key>.zip`, `models/<id>/scene-<key>.glb`) and per project (`plates/<projectId>/<key>-<file>`; the plate files also depend on the plate filaments). Only the latest variant per model and per project is kept.
- Models from before pipeline 21 keep their old buttons (3MF with the base, ZIP). The new buttons need `base.3mf` in the model.
- New format `glb` (`model/gltf-binary`). Roles stay `[a-z]+` (`modelFileNamePattern`).
- 3D preview: the plate on the rim, in its colors (Q4).

## 7. Who builds what

- **model-service:** the plate solids and files (`plate.build`), the GLB and the ZIP with the plate (`model.bundle`), `piece.stl` and `base.3mf` at generation, and `model.3mf` without the base.
- **project-service:** `plate.lines`, the two slots, the limits, the validation.
- **gateway:** the routes. Model files stay under `GET /api/models/:id/files/:fileName` (now also `base.3mf`, `piece.stl`, `scene.glb`; `parts.zip` gets the plate). Plate files under `GET /api/projects/:id/plate/:fileName` (`plate.3mf`, `plate.stl`, and the two part STLs for the preview).
- **frontend:** the plate section in the editor (1 or 2 inputs by size, counter per line), the two color rows, the download buttons, the plate in the preview.

## 8. Phases

| Phase | Scope | Done when |
|---|---|---|
| N1 | Rim 8 / 14.5 / 14.5 mm, pipeline 21, rebuild the 15 bases | `check:stl` on all 15 bases: NoError, genus 0. Docs updated. |
| N2 | Monospace stroke font, full character set, glyph tests, glyph test sheet | Every glyph passes the stroke and gap test. The test print reads well (Q6). |
| N3 | Plate geometry: band per shape, straight and curved text, `PlateLineLimits`, plate 3MF and STL | Every shape and size gives disjoint parts with full-limit text (`check:3mf`: 0 overlap). |
| N4 | Project settings: `plate.lines`, slots `plate` / `plateText`, validation, limits in the project view, wordings, editor section | Text over the limit or with a bad character is rejected. The counter matches the backend limit. |
| N5 | Downloads: `model.3mf` without the base, `base.3mf`, `piece.stl`, ZIP with the plate, GLB, buttons, `check:3mf` update | All 7 buttons work. The GLB opens in Blender with colors at real size, parts in place. `piece.stl` splits into the parts in a slicer. |
| N6 | Preview: the plate on the rim | The preview shows the plate text the user typed. |
| N7 | Docs: root `CLAUDE.md` product decisions, the service `CLAUDE.md` files | — |

N1 goes first, before the bases are printed in stock.

**Progress**
- N1 done 2026-11-30: rim 8 / 14.5 / 14.5 mm, pipeline 21, the 15 bases rebuilt (`check:stl`: all NoError, genus 0).
- N2 code done 2026-11-30: plate font (74 glyphs), tests, glyph test sheet `storage/plates/mytrophy-glyph-sheet.3mf` (124 × 55.5 mm, `check:3mf` 0 overlap). Waiting for the user's test print. Then switched to a sans-serif look (decision 16).
- N3 done 2026-11-30: `libs/common/src/plate-layout.ts` (band, line paths, `PlateLineLimits`), `apps/model-service/src/plate/plate-solid.ts` and `plate-files.ts` (3MF, STL). 15 sample plates with full lines (`npm run build:plate-samples`): all NoError, `check:3mf` overlap 0.
- N4 done 2026-11-30: `plate.lines` in the project (stored without empty lines at the end), slots `plate` / `plateText` (Black / Jade White in PLA, Black / White in PETG; not print slots, so neither the color limit nor the config hash changes), `INVALID_PLATE_TEXT` (400), `plateLimits` and `plateFits` in the project view, `FindPlateTextProblem` in `libs/common` (also used by model-service), editor section `PlateForm` with per-line counters.
- N5 done 2026-11-30: at generation `model.3mf` without the base, `base.3mf`, `piece.stl` and the part names in the record; at download the ZIP with `…-plate.stl` and `…-plate-text.stl` (appended, stored entries not recompressed) and `scene.glb` (base, parts, plate, colors, meters, Y up), both cached per model; nameplate files per project under `plates/<projectId>/` (`GET /api/projects/:id/plate/:fileName`); 5 model buttons in the generate section and 2 plate buttons in the nameplate section; `check:3mf` reads a base 3MF. Checked on a new model of "ATM - 10.19 km" (pentagon 150 mm): every file downloads, `check:3mf` and `check:stl` NoError, the GLB reloads with the parts in place. Not yet opened in Blender or a slicer.
- N6 done 2026-11-30: the 3D preview shows the nameplate on the rim in the plate and text colors, loaded from `plate-board.stl` and `plate-text.stl` of the project's saved text (only when the model has the project's shape and size). The canvas could not be checked in headless Chrome (no WebGL drawing); to be checked in the browser.
- N7 done 2026-11-30: root `CLAUDE.md` (requirement 11, the nameplate product decisions, the slots, the color limit, the preview and the downloads) and the service and frontend `CLAUDE.md` files. Still open: the glyph test print (Q6), the GLB in Blender and `piece.stl` in a slicer (N5 "done when").

## 9. Questions and answers

All answered by the user on 2026-11-30.

| # | Question | Answer |
|---|---|---|
| Q1 | Default filaments of the plate and plate text slots (PLA and PETG)? | Plate Black, text White (section 5). |
| Q2 | Which symbols besides letters, digits and space? | `. , : - / & ' ! ( ) #` |
| Q3 | A shape or size change puts the text over the new limit (or a 150 mm project with 2 lines moves to 100 mm): reject the change, cut the text, or keep it and block the plate until it is edited? | Keep the text, show it as over the limit, hide the plate buttons until it fits. |
| Q4 | Show the plate in the 3D preview? | Yes. |
| Q5 | ZIP: the plate as two STLs (one per filament) or one STL with both parts? | Two STLs, like the other parts. |
| Q6 | Glyph test print before the plate work? | Yes. |
| Q7 | Plate inset 0.2 mm from both rim edges? | Yes. |
| Q8 | Smallest gap between strokes 0.5 mm? | Yes, checked by the Q6 print. |
| Q9 | New projects start with no plate text? | Yes. |
