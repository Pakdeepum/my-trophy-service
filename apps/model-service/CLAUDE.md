# model-service

TCP microservice (port 4003). Turns grids and project settings into printable mesh files. CPU-heavy, so it is kept separate. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message pattern

- `model.generate { modelId, project: { projectId, area, frame, terrain, route, buildings, roads, colors, palette }, grid: BuildGridResult, route: RouteFileRef, buildings: BuildingLayerRef | null, roads: RoadLayerRef | null, waterways: WaterwayLayerRef }` returns `{ modelId, files[], parts[], triangleCount, stats }`.
  - `palette` holds the catalog filament of every color slot. Each must have the slot's id, the project's material and a hex color.
  - With `project.buildings.enabled`, `buildings` must be a layer ref; with it off, null. The same for `roads`. `waterways` is always a layer ref (it may have no features).
  - `grid.classPath` must always point at the class grid (water is always its own region).
  - More distinct print filaments than `colors.maxColors` throws `TOO_MANY_COLORS`.
- `model.inspectLandmark { path }` returns `{ triangleCount, sizeUnits }` for an uploaded landmark model (see D7.1).
- `model.buildPlate { projectId, plate: PlateSpec }` returns `{ files: { 'plate.3mf', 'plate.stl', 'plate-board.stl', 'plate-text.stl' } }` (R2 keys since step 5b). `PlateSpec` is `{ shape, sizeMm, lines, plate, plateText }` (the two catalog filaments). Text that does not fit is `INVALID_PLATE_TEXT`, no text `INVALID_PAYLOAD`.
- `model.bundle { modelId, projectId, kind: 'zip' | 'glb', downloadStem, parts[{ role, name, color }], base: { pocketFloorMm, heightMm, filament } | null, plate: PlateSpec | null, files: ModelFile[] }` returns `{ path, bytes }` (`path` is an R2 key since step 5c; `files` are the model's stored files, all in one folder of the model). `downloadStem` is `mytrophy-<project name>` (`DownloadStem`). A `glb` needs the base and parts. A stored model file that is gone is `NOT_FOUND`.

## Implemented (step 5c: model files in R2)

- **Generation** (`StoreFiles` in `ModelGeneratorService`): the files `WriteFiles` encodes go to R2 as `Model/Current/<projectId>/<modelId>/<role>.<format>`. Each key comes from `file.resolveKey` with the file's docs type (`ModelFileDocsType`: `MODEL_PART_STL`, `MODEL_BASE_STL`, `MODEL_BASE_3MF`, `MODEL_PIECE_STL`, `MODEL_3MF`, `MODEL_PARTS_ZIP`) and must be a key of this model in `Current` (`IsModelFileKey`). At most 4 uploads run at once (`MapLimited`); each object is registered with its SHA-256 (`FileClientService.Register`), so the result's files carry `path` (the key) and `fileId`. On a failure every object put so far is deleted with its row (`DeleteByKey`). Nothing is written to `storage/models` any more. Measured on "Moat" (square 100 mm, 9 files, 16 MB): `elapsedMs` 12.2 s with the upload, against 3.8 s with local writes.
- **Bundles** (`ModelBundleService`): read the stored files from R2 by the keys in `payload.files` (missing: `NOT_FOUND`) and put `parts-<key>.zip` / `scene-<key>.glb` in the same folder (`ModelFolderOf`), so a model in `Model/History/` gets them there; older variants of the same role are deleted from that folder. R2 failures are `STORAGE_UNAVAILABLE` (`CallObjectStorage`).
- The module registers `FileClientService` (file-service client, also used for the nameplate keys).

## Implemented (nameplate N5: downloads)

- **At generation** (`WriteFiles`): `model.3mf` holds the terrain parts only (no base object, no 10 mm gap any more); `base.3mf` is the base alone (`EncodeThreeMf` with no parts: no color list, no parent, one uncolored build item); `piece.stl` is every part STL joined (`ConcatBinaryStl`: the triangles in part order, each part its own shell, no color). The ZIP is unchanged (parts, base STL, `ATTRIBUTION.txt`). `parts[].name` carries the 3MF part name. Measured on "ATM - 10.19 km" (pentagon 150 mm, 847k triangles): 21.8 s through the API; `piece.stl` 42.3 MB (the sum of the part STLs), `base.3mf` 30 kB.
- **Nameplate files** (`plate/plate-files.service.ts`, `PlateFilesService`): `Build` checks the payload, then `Ensure` returns the stored files of the key or builds them (`BuildPlateSolids`; 3MF with part names `Plate - <filament>` and `Plate text - <filament>`; the merged STL; one STL per part). Key (`PlateKey`): sha256 of `plateFilesVersion` (raise it when the font or the plate geometry changes), shape, size, lines, and both filaments' id, hex and label. Files are `plates/<projectId>/<key>-<file>`; a new variant removes the project's older files. Work for one project runs one at a time (`RunSerialized`, in memory).
- **R2 since step 5b:** the nameplate files are `Model/Current/<projectId>/plate/<key>-<file>` in R2 (`PLATE_3MF`, `PLATE_STL`; keys from `file.resolveKey` through `FileClientService`, checked with `IsProjectPlateKey`, all in one folder). `Ensure` lists the folder once: all four present means reuse; otherwise it builds, puts the four objects (`model/3mf`, `model/stl`) and deletes the other variants' objects. No `docs_file` rows (computed files). `ReadFile` reads one back for the ZIP and the GLB (missing: `NOT_FOUND`); R2 failures are `STORAGE_UNAVAILABLE` (`CallObjectStorage`). The module registers the file-service client. The route file is read from R2 too (`ReadStoredRoute` with `ObjectStorageService`).
- **Bundles** (`models/model-bundle.service.ts`, `ModelBundleService`), in the project's queue:
  - `zip`: `parts-<key>.zip` = the stored `parts.zip` with its entries renamed from `mytrophy-<model id8>-…` to `<downloadStem>-…` (`RenameZipEntries`: compressed data copied as it is, new headers, UTF-8 flag for non-ASCII names, extra fields dropped), plus `<stem>-plate.stl` (the plate) and `<stem>-plate-text.stl` (the letters) when there is a nameplate, added by `AppendZipEntries` (`export/zip-append.ts`: the entries before are copied byte for byte, the new ones deflated by fflate, one central directory for both). No ZIP64 (refused). Every model's ZIP goes through it, older ones without the nameplate.
  - `glb`: `scene-<key>.glb` from `EncodeGlb` (`export/glb-writer.ts`, glTF 2.0 binary written by hand): one node and material per mesh (base `Base - <filament>`, each part by its 3MF name, the plate and the letters), base color in linear RGB from the filament hex, metallic 0; meters, Y up (the model's y points to −z); positions and uint32 indices only (no normals: flat shading). Assembled: base at the origin, parts moved up `pocketFloorMm`, nameplate moved up `heightMm` (the rim top). The part STLs are read with `ParseBinaryStlIndexed` (an open-addressing table on the float32 bit patterns; the string-key map was too slow for a million triangles).
  - The key covers `bundleVersion` and everything the file depends on; a new file removes the model's older file of the same kind.
- Checked on that model: `check:3mf` of `model.3mf` shows only the parent object (overlap as before), `base.3mf` one object alone; `piece.stl` NoError, 846,900 triangles, the parts' total volume; the ZIP has 8 entries; the GLB reloads with 7 meshes NoError, the body bottom at 6.4 mm, the plate from 10.4 to 12.0 mm, signed volumes equal to the STLs.

## Implemented (nameplate N3: plate geometry)

- `libs/common/src/plate-layout.ts` (pure math, no WASM, so project-service can use it): `IsRingPlate` (circle, ellipse), `PlateBandOffsetsMm` (band from the chamfer edge + 0.2 mm to the rim edge − 0.2 mm: 1.1 to 8.1 / 14.6 / 14.6 mm from the cut outline), `PlateLineTopOffsetMm` (ink top of line 0 at 1.6 mm, then 6.5 mm per line), `BottomEdgeAtOffsetMm` (the bottom edge moved out with miter corners), `BuildPlateLinePath` / `PlatePathAt` (a line's top curve: the bottom edge west to east for polygons; for rings the parallel curve of the circle or ellipse, 4096 samples counter-clockwise from 6 o'clock), `PlateLineLimits`.
- Limits: polygons take the edge at the line's top less a 0.5 mm margin square to each corner bisector (0.5 / sin(half the interior angle)), in whole 4 mm cells; rings the top curve in whole cells less one empty cell where the ends meet. Pentagon 15 / 23, 25 / 31, 33; square 25 / 37, 41 / 50, 53; hexagon 12 / 18, 20 / 25, 27; circle 80 / 119, 129 / 158, 168; ellipse 70 / 105, 115 / 139, 149 (100 / 150 / 200 mm).
- `plate/plate-solid.ts`: `CheckPlateText` (lines, characters, limits, some text; INVALID_PAYLOAD) and `BuildPlateSolids(wasm, { shape, sizeMm, lines })`. Each line is laid out in the plate font, centered on its path; glyph x runs along the top curve and glyph y inward from the baseline, so letter tops touch the top curve and point to the terrain. On a ring the strokes are split to 0.5 mm first, then bent; the 0.8 mm stroke is applied after. The band is a trapezoid ending on the corner bisectors (polygons) or the outline offset ring (Miter, like the base). Plate z 0–1.6 mm, letters one part gap above, 0.6 mm tall. Coordinates are the base tray's.
- `plate/plate-files.ts`: `EncodePlateThreeMf` (one object, plate and letters as two colored parts), `EncodeMergedStl` / `EncodePlateStl` (solids as separate shells of one STL).
- `plate/write-plate-samples.ts` (`npm run build:plate-samples`): one plate per shape and size with every line full, to `storage/plates/samples/`. All 15: both parts NoError, plate genus 0 (polygons) or 1 (rings), `check:3mf` overlap 0. Build time 0.1–2.5 s (circle 200 mm with 158 + 168 characters: 78k letter triangles).

## Implemented (nameplate N2: plate font)

- `plate/plate-font.ts`: `plateGlyphs`, hand-made single-stroke glyphs in mm for exactly `plateCharacters` (no font package), drawn for the 0.8 mm stroke: strokes that do not join keep their centerlines at least 1.3 mm apart (0.5 mm gap). Caps and digits 3.9 mm, lower case 2.6 mm (3 bars fit: e, s), ascenders 3.9, descenders −1.3 mm. At most 2.6 mm wide (m, w, M, W have 3 stems), so 0.6 mm stays between the widest glyphs in the 4 mm cells. Sans-serif (no serifs), double-story a. O (2.6 mm) is wider than 0 (1.8 mm); I is a plain bar, l has a tail to the right, 1 a flag, so the three read apart.
- `LayoutPlateLine(text)`: one 4 mm cell per character (code points), each glyph's centerline box centered in its cell, baseline at y = 0; throws for a character without a glyph.
- `plate/plate-text.ts`: `BuildStrokeInk(wasm, strokes, strokeMm, closeMm)` (one capsule per segment, 48 segments per circle; a one-point stroke is a dot; Positive union; closing; simplify 0.005 mm) and `BuildPlateTextSection` (0.8 mm strokes, closing by 0.24 mm: fills only the wedges where strokes meet, under the 0.5 mm gap).
- The base engraving keeps its own glyphs (`base/stroke-glyphs.ts`), so the base files did not change.
- Tests (`plate-font.spec.ts`): exactly the plate characters; every glyph inside its cell and the line height; an opening just under the stroke radius loses under 0.03 mm² (no part under 0.8 mm); the closing keeps the pieces and counters of every glyph and adds under 0.6 mm² (W 0.52, M 0.47, # 0.44 are the most).
- `plate/write-glyph-sheet.ts` (`npm run build:glyph-sheet`): 124 × 55.5 × 2.2 mm test sheet, 8 lines (every character, the sample text "Amazing thailand marathon 2026" / "21Km Finisher / 28 Nov 2026", and I l 1 O 0 r n m). `check:3mf`: both parts NoError, overlap 0.

## Implemented (pipeline 21: wider base rim, nameplate N1)

- `baseGeometry.rimWidthMm` 8 / 14.5 / 14.5 mm (was 6 / 8 / 10), so the nameplate fits the flat top of the rim (rim minus the 0.6 mm chamfer: 7.4 / 13.9 / 13.9 mm). Pocket, floor, height, holes and engraving are unchanged. Plan: `../../docs/plan-nameplate.md`.
- Square trays: 116.6 / 179.6 / 229.6 mm. The miter corners make the pentagon the widest: 119.5 / 184.8 / 234.8 mm (side corners add 1.18 × the grow per side). All 15 standalone bases rebuilt: `check:stl` NoError, genus 0.

## Implemented (pipeline 23: lower height limits)

- Buildings are clamped to 15 mm above the lowest ground under them (`buildingGeometry.maxPrintHeightMm`, was 20) and landmark models to 15 mm tall (`landmarkModelLimits.maxHeightMm`, was 20; a taller model is scaled down as a whole, so it also prints narrower).
- `ReadBuildingLayer` reads layer version 6 only (the model scale, footprint and `heightMm` change with the limit); `IsModelPlacement` accepts `heightMm` up to 15 mm.

## Implemented (nozzle profiles)

- `ReadBuildingLayer` reads layer version 5 only (6 since pipeline 23); `meta.nozzleMm` must be a known nozzle. It returns `{ features, nozzleMm }`, and the generator builds the solids with that profile (`nozzleProfiles`). Without a building layer nothing uses it.
- `BuildBuildingsCutter` option `profile`: terrace tile pieces smaller than its `minWidthMm` / `minAreaMm2` join a neighbor; next to the obstacles the opening is `RouteCleanupRadii(minWidthMm)` (0.36 / 0.2 mm) inside a band of `minWidthMm`.
- `BuildLandmarkModelsCutter` option `nozzleMm`: `PrepareLandmarkSolid` sizes the model (12 / 15 / 18 or 10.4 / 13 / 15.6 mm) and grows thin parts to 0.9 or 0.5 mm.
- `InspectLandmarkModel` cleans at the largest frame size with the nozzle that prints the model largest (0.4 mm: 18 mm), the strictest floating test.
- Inlays (color caps, water, roads, rivers), level strips and the route keep `minFeatureMm` (0.8 mm) with every nozzle.
- Measured on Bangkok 9.6 km at 200 mm (in-process): 0.4 mm 1,397,508 triangles (body + buildings 832k, 913 building features), 66–70 s, peak RSS 2.3 GB; 0.2 mm 1,454,488 (888k, 1672 features). At 150 mm through the API: 681,200 (30 s) and 737,686 (35 s). `check:3mf`: every part NoError; the known body × roads overlap (0.0035 mm³) is unchanged.

## Implemented (pipeline 20: landmark shells, wider smoothing in flat areas, triangle limits)

- **Landmark shells** (`libs/common/src/geometry/landmark-solid.ts`): `NormalizeShells` splits the model into shells (`DecomposeSolid`), turns a shell with negative volume outward (triangle order reversed) and unions all shells as separate operands. A single outward shell is copied. `CleanLandmarkModel(wasm, raw, sizeMm)` then leaves out the pieces whose lowest point is above the bottom slice (half of `layerMm` at the model's scale for that size) and specks under 1e-6 of the volume, and returns `floatingCount` and the cleaned box size. `PrepareLandmarkSolid` runs it first, so the scale comes from the cleaned model.
  - Seen on the user's uploads: Golden Mountain had an inward terrace (volume −29.8), so its chedi floated 0.24 mm over the hill; the Grand Palace's side spires were separate overlapping shells and were cut to 0.01 mm stubs. Both are one piece now.
- `InspectLandmarkModel` cleans at the largest frame size (the strictest floating test) and rejects `floatingParts`; `sizeUnits` is the cleaned box.
- `landmarkModelLimits`: base 12 / 15 / 18 mm, `thickenMm` 0.5 (thin parts end 0.5–0.75 mm). The Grand Palace grows 27 % in volume instead of 50 %. (Both moved to `nozzleProfiles` later, see above.)
- **Smoothing** (`mesh/terrain-smooth.ts`): `SmoothHeightsForExaggeration(grid, scaleMmPerMeter, ExaggerationOf)` smooths at 60 m, asks the generator for the exaggeration of those heights (outline height range + `ComputeVerticalScale`), and when `SmoothingFootprintMeters(exaggeration, scaleMmPerMeter)` differs, smooths the original heights again with it, once. The footprint is 60 m × exaggeration / 4 (at least 60, at most 150 m), times min(1, noise / 0.4 mm), where noise is 3 m at the print scale and exaggeration (pipeline 22). A footprint under the cell size leaves the heights as they are (Phu Soi Dao, 8.8 km at 100 mm, 1.1×). `SmoothHeights` and `SmoothingSigmaMeters` take the footprint.
- **Triangles:** over `generationLimits.warnTriangles` (1.5M) the model is made with `stats.manyTriangles: true` (false otherwise); over `maxTriangles` (2M) the generator and `BuildTerrainSolid` throw `TOO_MANY_TRIANGLES` with `details { triangleCount, limit }`.
- Measured on "AMAZING THAILAND MARATHON BANGKOK 2026 - 21K" (hexagon 200 mm, 9.6 km, city blocks, roads with minor roads, 2 landmark models) before these changes: 51 s, 54 s CPU, peak RSS 2.6 GB, 1,631,550 triangles (body + buildings 947k, roads 491k, water 179k, route 15k); assemble 19 s, holesAndChecks 6.4 s, waterRoadCaps 6.2 s, levelStrips 5.8 s, buildings 4.7 s, toMesh 3.7 s, write 3.0 s. 3MF 19.8 MB, ZIP 35.8 MB, model folder 134 MB.

## Implemented (D7.2, landmark models print)

- `building-layer-reader.ts`: layer v4; `model` features need valid print facts (`IsModelPlacement`: uuid, stored STL path, scale, rotation 0–359, center, height up to 20 mm); the ref count may be 5000 + 20.
  - A `model` feature's `heightM` (printed height on the ground scale) is only checked positive, not against `buildingHeights.maxHeightM`: on a wide area it is over 1000 m (15.8 mm on 11.6 km at 150 mm is 1224 m), which rejected the whole layer with "is not valid for this project". The print uses `model.heightMm`. `ProjectBuildingsMm` leaves models out; `ProjectLandmarkModelsMm` groups their pieces by model id, with the center in mm.
- The generator reads each model's STL (a missing file is `MODEL_FAILED`) and builds `BuildLandmarkModelsCutter` (`buildings/landmark-model-solids.ts`) right after the route footprint:
  - `PrepareLandmarkSolid` (same shape as the layer footprint), placed on the center with its bottom on the highest ground under its footprint pieces (`SampleGroundRange`), plus a plinth of its bottom slice from `embedMm` below the lowest ground to 0.1 mm into the model, kept inside the layer footprint + `columnGrowMm` (so it is cut where the layer cut it).
  - `clearance`: each plinth (inside the column) grown by `partGapMm`, from 2D offsets. Nothing below the ground reaches above a model's bottom, so the plinths are all the body and the caps meet. (`BuildClearance` on the model mesh, a union of 6 near-coincident copies, took about 8 s on the moat.)
  - `footprint`: water, roads and bridges give it up before `CleanLevelStrips`, which gets the route footprint plus the model footprint grown by `routeInsetMm + columnGrowMm + 2 × partGapMm` (so water and roads end a hairline outside the model column).
- Claim order: after the water and road caps, before the route; role `buildings` with `skipRoles: ['water', 'roads', 'buildings']` (`PartClaim.skipRoles`: those parts are already clear, so the large booleans are skipped). `CombineSameRole` composes the two `buildings` parts before `MergePartsByFilament`.
- Stats: `landmarkModelCount` (while buildings are on). Pipeline 19.
- Cost (moat 1.9 km @100 mm, one 744-triangle model): about +1 s in assembly, +0.8 s to prepare the model. 0 overlap, body genus 0; same on the moat loop @200 mm.

## Implemented (D7.1, landmark model check)

- `landmarks/landmark-model.controller.ts`: the path must match `landmarkModelPathPattern` (`INVALID_PAYLOAD`), a missing file is `NOT_FOUND`.
- `landmarks/landmark-inspect.ts` `InspectLandmarkModel`: a binary STL over 500k triangles is rejected from its header before parsing; then `ParseStl` (binary or ASCII; corners with the same float32 position share a vertex) and `StlToManifold` (`Mesh.merge`, then manifold-3d must accept it with status `NoError` and some volume). No repair. A rejection is `INVALID_FILE` with `details.reason`: `notStl`, `empty`, `notManifold` or `tooManyTriangles`.

## Implemented (D6, city blocks)

- `ReadBuildingLayer` reads layer version 3 only. It checks `meta.mode`, and `meta.routeWidthMm` in both modes (blocks avoid the route too); `meta.withRoads` only in landmarks mode. A layer skipped for its size has neither and is not checked for them. Every feature needs `kind` (`landmark`, `block` or `tower`); `BuildingMm` carries it.
- Terraces (`BuildBuildingsCutter`): a `block` whose ground range (`SampleGroundRange`) is over `buildingGeometry.terraceGroundRangeMm` (0.4 mm) is cut into 4 mm squares on a grid fixed to the model origin (`BuildTerraceTiles`). Each piece is its own prism and pocket prism, with the ground under it (`SampleSectionGround`), so the roof steps down the slope. A piece under 1 mm² or nowhere 0.8 mm wide joins the neighbor it shares the longest edge with (largest overlap when grown by 0.01 mm), so no thin roof fin is left. Towers, landmarks and flat blocks stay one prism. `count` counts features, not tiles.
- A tower overlaps its block; the prisms and pockets are unioned as before.
- Cost on the Chiang Mai moat loop (200 mm, 837 features, about 9000 mm² of buildings): 29 s and 1.4 GB peak RSS in-process, against 22 s and 0.77 GB with the 1716 single buildings of the old layer. Most of it is the larger building area in the body boolean (`holesAndChecks`); terraces add about 150–230 MB.

## Implemented (D5, building modes)

- `ReadBuildingLayer` read layer version 2 (version 3 since D6). It checks `meta.mode` against `project.buildings.mode`, and in landmarks mode `meta.routeWidthMm` and `meta.withRoads` against the project (the landmarks avoided that route and those roads).
- Landmarks are ordinary footprints for the model: the same prisms, heights and clearing (`BuildBuildingsCutter`). A cut landmark is several features, so `stats.buildingCount` counts pieces.

## Shared geometry (D4)

These moved to `libs/common` so terrain-service can build the same 2D footprints for its layers (D5). Import them from `@app/common`. The output did not change: 4 projects regenerated with byte-identical STL files.
- `libs/common/src/geometry/manifold.service.ts`: `LoadManifold`, `ManifoldService`.
- `libs/common/src/geometry/wasm-scope.ts`: `WasmScope`.
- `libs/common/src/geometry/decompose.ts`: `DecomposeSection`, `DecomposeSolid`.
- `libs/common/src/geometry/route-footprint.ts`: `CirclePoints`, `RouteCleanupRadii`, `BuildRouteFootprint`.
- `libs/common/src/geometry/line-footprint.ts`: `CapsulePoints`, `StrokeLine`, `BuildLineFootprint`.
- `libs/common/src/route-path.ts`: `IsRouteFileRef`, `ReadStoredRoute`, `ProjectRouteMm`, `PathLengthMm`.
- `roads/road-footprint.ts` keeps the road parts: `BuildRoadFootprint`, `ExtendLineEnds`, `BuildBridgeFootprint`.

## Safe decompose (`libs/common/src/geometry/decompose.ts`)

manifold-3d's own `decompose()` fails on many pieces: the 2D one recurses once per outline and overflows the WASM stack between 4000 and 8000 pieces ("memory access out of bounds"); the 3D one aborts the module between 5000 and 8000. Either failure corrupts the WASM module, so every later request fails at once ("Internal server error", HTTP 502) until model-service restarts. Seen on the Chiang Mai moat at 200 mm (dense roads and 1716 buildings): the fill step of `CleanLevelStrips` had thousands of pieces.
- Always use `DecomposeSection` (2D) and `DecomposeSolid` (3D), never `.decompose()`.
- Up to `nativeDecomposeMaxPieces` (1000) pieces they call the native `decompose()`, so normal models keep the same output.
- More pieces: `DecomposeSection` builds the pieces from `toPolygons()` (outlines counter-clockwise, each hole to the smallest outline around it); `DecomposeSolid` groups the mesh triangles by shared vertices (union-find, merge pairs included) and builds one manifold per group from its mesh.

## Implemented (D3, waterways and bridges)

- **Waterways** (`waterways/waterway-layer-reader.ts`): `ReadWaterwayLayer` checks the version (1), the id, the count, the area, shape and size, and every feature (`river` or `canal`). `ProjectWaterwaysMm` projects the pieces like the roads. `BuildWaterwayFootprint` strokes rivers 1.0 mm and canals 0.8 mm wide (`waterwayLimits.widthMm`).
- **Water areas** (since pipeline 15): `ReadWaterwayLayer` reads layer version 2 and accepts Polygon features (closed rings, `waterType` in `waterAreaTypes`). `ProjectWaterAreasMm` projects them; `BuildWaterAreaSection` fills all rings in one Positive pass (outer counter-clockwise, holes clockwise: overlapping areas join, islands stay open) and clips to the outline. `stats.waterAreaCount` counts them (0 without a water member).
- **Water region:** the cleaned WorldCover water region (`BuildRegionSection`) unioned with the waterway footprint and the water area region, before `CleanLevelStrips`. So the water cap exists even when WorldCover has no water, and rivers print in every model: as their own part, or as a groove in "Terrain + Water" when water shares the terrain filament. Rivers are not flattened (`FlattenWater` works on the grid labels only).
- **Line footprint** (`libs/common/src/geometry/line-footprint.ts` since D4): `BuildLineFootprint(lines[{ points, widthMm }], outline, cleanupWidthMm)` is the stroke, closing, clip, opening and simplify that roads used; `BuildRoadFootprint`, `BuildBridgeFootprint` and `BuildWaterwayFootprint` call it.
- **Bridges:** road layer version 3 has `bridge` on every feature (`ReadRoadLayer` rejects version 2). `BuildBridgeFootprint` strokes the bridge pieces, each lengthened 0.5 mm at both ends (`ExtendLineEnds`, `waterwayLimits.bridgeExtendMm`), so the deck reaches over the water edge. Bridges print flush (level 0), in the road filament.
- **Level strips:** `CleanLevelStrips` takes `{ water, roads, bridges }`. Bridges are cut back from the route core and opened first; then water and roads are cut back from the route core and from the bridges, then opened. The bridges join the closing union of step 2, and are finished like the roads.
- **Road claim:** the road cap (−0.1 mm) and the bridge cap (flush) are built separately and their cutters and clearances unioned into one `roads` claim (`ClaimCaps`), so they stay one part. Buildings are also cleared from the bridges.
- `stats.waterwayCount`: waterway pieces when the model has a water member (0 otherwise). The OSM attribution line is added when there is a buildings or roads part or any waterway.

## Implemented (D2, minor roads)

- `ReadRoadLayer` reads layer version 2 and returns the whole layer: it checks `meta.minorRoads` against `minorRoadStatuses`. Version 1 layers are rejected (the gateway always asks terrain-service for a fresh ref).
- `stats.minorRoads` (`included`, `tooCoarse`, `tooDense`) is set only when roads were on. The road footprint itself is unchanged: the minor classes use the 0.8 mm width.
- **Body rebuild:** after the magnet holes, a body whose genus is not 0 is rebuilt from its own mesh (`RebuildFromMesh` in `parts/part-assembler.ts`). Building a manifold from a mesh collapses degenerate triangles, which removes sub-micron handles that booleans leave where several clearances meet on steep slopes (seen on CM6 at 150 mm with a 0.4 mm route: genus 2 by index, 0 after the rebuild, 642 degenerate triangles gone, same volume). A real tunnel survives the rebuild and still fails the genus check.

## Implemented (D1, surface levels and priority)

**Levels:** water sits 0.2 mm and roads 0.1 mm below the terrain surface (`landCoverGeometry.levelMm`); the other color caps are flush.
- `BuildColorCap(region, body, floor, { levelMm, clearanceTopZ })`: the level floor is the cap floor moved by `levelMm` (the same triangles, so pocket and cap floors still match). The pocket is everything above the level floor inside the region grown by one gap, up to `clearanceTopZ` (above the buildings), so a recessed cap leaves air above itself. The cap is the body moved down by `levelMm`, inside the region, above the level floor plus `capLiftGaps` (20) gaps.
- `capLiftGaps` 20 keeps cap and pocket floors one gap apart across slopes up to 19:1 (5 gaps left overlaps after export rounding at 15× exaggeration on coastal cliffs).

**Water is always a region:** `GroupTerrainTypes` gives water its own group whatever its filament (never shared with another type), so the class grid is always read, lakes are always flattened, and with the `terrain` filament the water part merges into the body (`Terrain + Water`) and shows as a groove. The attribution always names ESA WorldCover.

**Level strips** (`landcover/level-strips.ts`, `CleanLevelStrips`): runs on the water region and the road footprint before any cap.
1. Cut both back from the route footprint shrunk by `routeInsetMm` (0.05 mm), so their pocket walls stay under the ribbon, then open them (Miter, 0.32 mm): recessed strips under about 0.64 mm beside the ribbon (a road under a route along it) go back to terrain.
2. Fill terrain strips under 0.8 mm between water, roads, the route and the frame edge (Round closing of their union plus a ring outside the outline). A fill piece touching water joins water, else one touching a road joins roads; pieces under 0.01 mm wide are ignored.
3. Remove tails under 0.01 mm (Miter opening by 0.005 mm) and water pieces under 2 mm². No second simplify: it drifted edges along the outline into micron tails that turned into overlap after export rounding.

**Priority:** claims are `[other color caps…, buildings, water, roads, route]`, so route > roads > water > buildings > other caps > body. Buildings are cleared in 2D from the route, water and roads (`BuildBuildingsCutter` option `obstacles`; the opening next to them is 0.32 mm, so 0.8 mm pieces survive).
- **Route margin** (since pipeline 16): the route obstacle is the footprint grown by `buildingGeometry.routeMarginMm` (0.02 mm). The route cutter is simplified at 0.005 mm, so its walls lean by a few microns, while the building pocket walls are exactly vertical. A building flush with the footprint left a body sheet about 0.001 mm thick between the pocket and the route clearance; where the cutter wall leaned in lower down, the sheet had a window under it, a real tunnel that `RebuildFromMesh` keeps (project "Moat", 100 mm: body genus 1). With the margin the body between keeps 0.01–0.02 mm everywhere. Water and roads do not need it: their pockets reach 0.05 mm under the ribbon (route inset).

**Route:** `routeGeometry.heightMm` 0.6 (a constant; `project.route` has only `widthMm`), embed 0.6 mm: at least 0.4 mm from every top and floor (0, −0.1, −0.2, −1.0, −1.1, −1.2 mm). The ribbon stays at terrain + 0.6 over water and roads.

**Body fragments:** `AssembleParts` keeps only the body's largest piece (`KeepLargestPiece`). On very steep slopes the body's own tessellation can rise above the ribbon top, and the claims cut small fragments loose. (A taller route clearance was tried: built from a separate cutter it broke the hairline gap; a raised or stacked copy of the ribbon made tunnels in the body on steep slopes.)

**Thickness:** `minThicknessMm` 7.4 = hole 5.2 + roof 1 + 1 mm water cap recessed 0.2. Lowest points at the minimum: water cap about 6.22, road cap 6.32, route groove 6.8 mm.

## Implemented (terrain smoothing)

**Smoothing** (`mesh/terrain-smooth.ts`, `SmoothHeights`): runs right after `ReadHeightGrid`, before the land cover, so water flattening, labels, the height range and every part see the same surface.
- Gaussian with sigma `SmoothingSigmaMeters` = √(60² − cell²) m: the cell already covers part of the 60 m footprint. Skipped under 0.5 cell, so wide areas (cells of about 60 m or more) are not changed. Since pipeline 20 the footprint grows above 4× exaggeration; since pipeline 22 it shrinks where the noise prints under 0.4 mm (see above).
- Separable blur, edge nodes repeated.
- Sea nodes (height 0 or below) stay as they are. Land nodes take a weighted mean of land nodes only (normalized convolution), so the coast is not pulled toward 0.
- Updates `grid.minHeight` and `grid.maxHeight`. The sigma used is in the generation log.

**Noise cap** (`mesh/vertical-scale.ts`, `NoiseExaggerationCap`): auto exaggeration is also capped at max(1, 0.8 mm / (3 m × scaleMmPerMeter)), so data noise stays small on the print. Manual mode has no noise cap.

## Implemented (P6, magnet holes and base tray)

**Layout** (`base/base-layout.ts`, `BuildBaseLayout(shape, sizeMm)`): the one source of hole and text positions for the terrain piece and the base. Center = average of the outline vertices ((0, 0) except the point-up pentagon). One ray per `magnetGeometry.holeAnglesDeg` (90, 210, 330); each hole sits at `ringRatio` (0.65) of the distance to the outline along its ray.

**Magnet holes** (`base/magnet-holes.ts`):
- `MagnetHolePoints`: 48-segment polygon drawn outside the circle, so the hole is never under Ø5.2.
- `CutMagnetHoles`: after `AssembleParts`, the body (only) loses 3 blind holes from z = −1 to 5.2. The body keeps genus 0.
- `CheckMagnetRoof`: every other part must stay at or above 5.2 + 1 − 0.01 mm, else MODEL_FAILED. Holds by construction with the minimum thickness (7.4 mm since D1; caps reach down to about 6.22 mm).

**Base tray** (`base/base-solid.ts`):
- `BuildBaseManifold(shape, sizeMm)`: tray = outline grown by clearance + rim (Miter), 10.4 mm tall; minus the pocket (outline grown by 0.3 mm, from the 6.4 mm floor up, plus a 45° lead-in: the hull of a thin slab at the wall top and a wider slab above the tray; a hull with the whole wall would slope from the floor), the text and the magnet holes. Checks: NoError, genus 0, bounds, no bad edges.
- `BuildBaseMesh` copies it out with `ModelBase` facts; `BaseMeshCache` (in `ModelGeneratorService`) builds each shape and size once per process. The output is deterministic, so a model's `base.stl` has the same bytes as the standalone file.
- Text (`base/stroke-glyphs.ts`, `base/base-text.ts`): hand-made single-stroke glyphs for exactly `M y T r o p h` and space (any other character throws). `BuildTextSection` strokes each segment as a capsule (`CapsulePoints`), joins them (Positive), closes ±0.4 mm (fills material wedges under 0.8 mm at sharp joints) and simplifies. Engraved 1 mm into the pocket floor, centered on the layout center.

**Export:** `base.stl`; the ZIP gets `…-base.stl`; the 3MF gets the base as a separate mesh object with no `pid`/`pindex` (no color) and its own build item with a translate transform, `plateGapMm` (10 mm) to the +x side of the terrain piece. `GenerateModelResult.base` carries the facts.

**Standalone files** (`base/write-base-files.ts`, `npm run build:bases`): all 15 shape × size bases to `storage/bases/mytrophy-base-<shape>-<size>mm.stl` plus `bases.json`.

## Implemented (P5, colors, terrain color parts, roads)

**Part colors and names:** every part takes its filament from `palette`: the body prints in the `terrain` slot, every other part in the slot of the same name. The 3MF part name is the member names joined with ` + `, then ` - ` and the full filament label, for example `Green + Urban - Bambu Lab PLA Basic Beige (10201)`.

**Land cover** (`landcover/`, `PrepareLandCover` in the generator), for every model since D1:
- `class-grid-reader.ts`: `ReadClassGrid` checks the path, the size and every value.
- `color-labels.ts`: `GroupTerrainTypes` groups the terrain types by filament. Types with the `terrain` filament stay in the body (label 0); each other filament gets one label, so types that share a filament form one region. `BuildColorLabels`: no data becomes water at height 0 or below (open sea), terrain elsewhere.
- `class-cleanup.ts` (`CleanLabels`): opening of each label with a square of max(2, ceil(0.8 × √2 / cellMm)) nodes (padded with repeated edge nodes, so both grid edges behave alike), then 4-connected patches under 2 mm² are removed, then removed nodes take the nearest kept label (multi-source BFS, higher priority on ties).
- `water-flatten.ts` (`FlattenWater`): a water patch whose heights span at most 10 m (10th to 90th percentile) is set to its 10th percentile. Runs before the height range, so exaggeration sees the flat water.
- `region-polygons.ts`: `BuildLabelPolygons` is multi-label marching squares (edge midpoints, saddles go to the higher priority label, runs of whole cells become one rectangle). `BuildRegionSection` unions a label's polygons, clips to the outline, opens by half of 0.8 mm (removes strips along the frame edge), simplifies at 0.01 mm and drops pieces under 2 mm².

**Color caps** (`landcover/color-caps.ts`):
- `BuildCapFloor`: a second terrain solid on the outline grown by 1 mm, not simplified, moved down by `capDepthMm` (1 mm). Built once when there are regions or roads.
- `BuildColorCap(region, body, floor)`: the pocket (clearance) is everything above the floor inside the region grown by `partGapMm`. The cap is the body inside the region, above the floor moved up by 5 part gaps. The cap walls stay one gap inside the pocket walls and its floor 5 gaps above the pocket floor, so cap and body never touch.
- Why a separate floor: Manifold `simplify` can move and fold any surface, walls included, and booleans on a folded body gave overlaps. Floor walls that line up with the body walls left slivers, hence the 1 mm margin.

**Roads** (`roads/`):
- `road-layer-reader.ts`: `ReadRoadLayer` checks the version, the id, the count, the area, shape and size, and every feature. `ProjectRoadsMm` projects the pieces with `ToLocalMeters` around the area center.
- `road-footprint.ts` (`BuildRoadFootprint`): one capsule per segment at the class width, all unioned in one pass (Positive fill rule); closing ±0.4 mm (fills gaps under 0.8 mm, for example between the two halves of a dual carriageway); clip to the outline; opening at `RouteCleanupRadii` of the narrowest road; simplify. Null when nothing is left.
- The road part is a color cap of that footprint (`BuildColorCap`), 1 mm thick, recessed 0.1 mm since D1.
- `roadCount` counts the road pieces; it is set only when roads were on (0 means no road part).

**Parts:** (before D1) claims were `[color caps…, roads, buildings, route]`, so the priority was route > buildings > roads > color caps > body. Every part is checked on its own first (`CheckPart`), then `parts/part-merge.ts` (`MergePartsByFilament`) joins parts that share a filament with `Manifold.compose` (they are disjoint, so no union). Parts come out in `modelPartOrder`; a merged part takes the first role of its members and lists them all in `members`.

**Export:** the attribution names OSM (buildings, roads and, since D3, waterways) only when the model prints OSM data (ESA WorldCover always since D1).

## Implemented (P4.5, buildings)

**Layer** (`buildings/building-layer-reader.ts`):
- `ReadBuildingLayer` reads `buildings/layers/<layerId>.geojson`. It checks the version, the id, the count, every feature, and that the layer was built for this project's area, shape and size.
- `ProjectBuildingsMm` projects the rings with `ToLocalMeters` around the area center (the same frame as the outline, grid and route).

**Solids** (`buildings/building-solids.ts`, `BuildBuildingsCutter`):
- One flat-roofed prism per building. `SampleGroundRange` samples the ground at the vertices, along the edges and on an interior lattice (at most 32 per side).
- Bottom: lowest ground − 0.6 mm. Roof: lowest ground + height × `zScale` (the terrain's exaggeration), at most 15 mm (20 before pipeline 23), and at least 0.4 mm above the highest ground.
- The prisms are unioned. Then the route footprint is cleared, with an opening (Miter, ±0.4 mm) next to the route only, which removes the slivers the cut leaves; farther away footprints stay as on the map.
- It also returns the pocket: the same shape from 2D footprints offset by `partGapMm`, extruded from one gap below the bottom. The body gives up the pocket, not the buildings.

**Parts:** claims are `[buildings, route]`, so the priority is route > buildings > body (P5 adds color caps and roads before the buildings). The body keeps genus 0 (pockets open at the top). The buildings part is many pieces, so its genus is not checked. `buildingCount` counts the extruded buildings.

**Part gap** (`parts/part-assembler.ts`): earlier parts give up each claim's clearance, not its cutter. Without the gap, touching faces have T-junctions, and export rounding (3MF 4 decimals, STL float32) turns them into overlap.
- A claim can bring its own exact clearance (the buildings pocket).
- Otherwise `BuildClearance` unions the cutter with copies moved diagonally by the gap and down 5 gaps. The copies reuse the same vertices, so the gap does not depend on meshing. The drop covers the downhill bottom edge on slopes up to 4:1; the ribbon floor ends about 0.005 mm above the groove floor.
- Pieces under 0.001 mm³ are dropped from every part (booleans can leave sub-micron slivers where two clearances almost meet).
- The trim prism covers the body and every cutter. Before, it stopped 15 mm above the body top and cut tall buildings silently.

**Export:** the 3MF gets a `Description` with the data attribution, and the ZIP an `ATTRIBUTION.txt` (OSM ODbL only when there is a buildings part).

## Implemented (P4)

**Route path** (`libs/common/src/route-path.ts` since D4):
- `ReadStoredRoute` reads `routes/<gpxFileId>.json` (since step 5b the R2 object `Model/Current/<projectId>/route.json`; missing or bad: `MODEL_FAILED`, R2 failure: `STORAGE_UNAVAILABLE`). It checks the path, the version, the point count and every point.
- `ProjectRouteMm` simplifies with Douglas–Peucker (0.2 mm on the model), projects with `ToLocalMeters` around the area center (the same frame as the outline and the grid), and drops points closer than 0.01 mm.

**Route footprint** (`libs/common/src/geometry/route-footprint.ts` since D4, `BuildRouteFootprint`):
- Stroke: `CrossSection.hull` of the two end circles of each segment, then `CrossSection.union`.
- `RouteCleanupRadii(widthMm)` gives the radii. Closing (offset +0.4, then −0.4) fills gaps narrower than 0.8 mm at every width.
- Clip to the outline offset by 0.1 mm.
- Opening (offset −r, then +r, r = min(0.8, 0.8 × width) / 2) removes slivers narrower than 2r, measured before the flush trim. At 1.2 mm and wider r = 0.4; at 0.4 mm r = 0.16, so the ribbon itself survives.
- The footprint is simplified at 0.001 mm and the cutter at 0.005 mm. The body's 0.02 mm made a 0.4 mm ribbon about 0.37 mm wide.
- Returns null when nothing is left. The model then has no route part.

**Surface cutter** (`mesh/surface-cutter.ts`): extrude a 2D region, `refineToLength(cellMm)`, then shift each vertical column by the surface height. The route uses −0.6 mm to +0.8 mm. `mesh/surface-sampler.ts` gives the body and the cutter the same height math.

**Parts** (`parts/part-assembler.ts`, `AssembleParts`):
- Each claim's part is its cutter trimmed flush to the outline (intersect with a tall outline prism). The claim's clearance (see "Part gap") is subtracted from every earlier part.
- Parts are disjoint with a hairline gap. P5 adds color cap and road claims before the buildings.
- Booleans may move the body surface next to the groove by up to the 0.02 mm tolerance.

**Checks:** every part has status `NoError` and no open edges. The body must have genus 0; a route loop is a ring and the buildings are many pieces, so they may not. The total triangle count must stay at or under 1M (2M since pipeline 20, with a notice over 1.5M).

**Export:**
- One binary STL per part.
- `export/threemf-writer.ts`: 3MF core, one mesh object per part with a `basematerials` color, one parent object made of components, and only the parent as a build item. Coordinates use 4 decimals.
- `export/stl-zip.ts`: the part STLs in one ZIP, named like the downloads.
- If a write fails, the model folder is removed.

`WasmScope` (`libs/common/src/geometry/wasm-scope.ts`) tracks WASM objects so each one is deleted once.

## Implemented (P2–P3)

- All 5 frame shapes.
- **Outline:**
  - `BuildFrameOutlineMm(shape, sizeMm)` from `@app/common` gives a counter-clockwise convex polygon.
  - `CrossSection.ofPolygons` needs it counter-clockwise; a clockwise ring comes back empty.
  - After building, the solid's footprint must match the outline bounds within 0.01 mm and its bottom must sit at z = 0.
- **Height range:** `mesh/outline-heights.ts` uses only grid nodes inside the outline, plus a 1.5-cell margin, for min/max height and auto exaggeration.
- **Stats** include `shape`, `widthMm` and `depthMm`, taken from the solid's bounding box.
- `ManifoldService` (`libs/common/src/geometry/manifold.service.ts`): `LoadManifold()` loads the WASM once (`Module()` then `setup()`).
- `mesh/vertical-scale.ts`:
  - `scale = sizeMm / area.sizeMeters`
  - auto exaggeration = `targetReliefMm / natural relief`, capped at 10× and at the noise cap
  - base = `max(minThicknessMm, 5.5)` mm under the lowest point
- `mesh/terrain-solid.ts` (`BuildTerrainManifold` returns a live manifold for part assembly; `BuildTerrainSolid` returns a plain mesh):
  - `CrossSection.ofPolygons([outline])` → `extrude(1)` → `refineToLength(cellMm)`
  - `warpBatch` sets top z = `z * TopZ(height)`, so the bottom stays at 0 and the walls stay vertical
  - then `simplify(0.02)`
  - checks: status `NoError`, genus 0, triangle cap
  - Do not call manifold APIs inside the `warpBatch` callback.
- `export/stl-writer.ts`: binary STL. `export/mesh-check.ts`: edge check after generation.
- Generation blocks the event loop (about 1–5 s), so health pings to model-service can time out during it.

Input grids are read from `storage/grids`. Output files are written to R2 (`Model/Current/<projectId>/<modelId>/`).

## Pipeline (manifold-3d)

1. **Scale:** `scale = sizeMm / areaMeters`. Mesh units are mm. Sizes are 100, 150 or 200 mm.
2. **Exaggeration:** heights are smoothed first (small areas only). Auto mode fits the relief to about 20 mm, within the 10× and noise caps. Manual mode uses the project value.
3. **Thickness:** the solid under the lowest point must be at least 7.4 mm: magnet hole (5.2 mm) + roof (1 mm) + the deepest cut from the top (1 mm water cap recessed 0.2 mm).
4. **Frame solid:**
   - Build the outline with `CrossSection`: pentagon (point-up), square, hexagon (flat-top), circle, ellipse (4:3, a scaled circle).
   - Extrude it, run `refineToLength(cell)`, then `warp()` the top vertices to the terrain height.
   - The result is a watertight solid. Cut outline only, no rim.
5. **Route:**
   - Clip the GPX path to the frame. Simplify it with Douglas–Peucker (about 0.2 mm tolerance).
   - Build a stroke from the `hull` of circles at consecutive points, then union.
   - Make a raised ribbon of the project's width (0.4–2.0 mm), 0.6 mm high, that follows the terrain surface. It is a separate part.
6. **Terrain colors and roads (done in P5):**
   - Group terrain types by filament, clean the class grid, flatten lakes, turn the labels into polygons (multi-label marching squares, custom code).
   - Each terrain filament other than the `terrain` one becomes a cap part: the top 1 mm of the body inside its region. Roads are a cap of their stroked footprint.
   - Priority: route > roads > water > buildings > other color caps > body. Water and roads are recessed 0.2 / 0.1 mm.
   - Parts that share a filament merge into one part. The whole print has at most `colors.maxColors` (4 or 7) filaments.
7. **Magnet holes (done in P6):** subtract 3 holes, Ø5.2 × 5.2 mm, from the body's underside, at the layout shared with the base.
8. **Export:**
   - **3MF:** one object per color part, grouped as components of one parent object, with `basematerials` display colors. Written by hand (XML plus `fflate` zip). The base has its own uncolored 3MF (from nameplate N5 on; before, it was a second object in the same file).
   - **ZIP:** one binary STL per color part, plus the base STL (`fflate`). At download the nameplate STLs are appended.
   - **Piece STL:** every part STL in one file (nameplate N5).
   - **GLB:** built at download, the assembled scene for Blender (nameplate N5).

## Rules

- Call `delete()` on every manifold-3d WASM object when done, or memory leaks.
- Nothing is built narrower than one 0.4 mm nozzle line: route width is 0.4–2.0 mm. Gaps narrower than `minFeatureMm` (0.8 mm, two nozzle lines) are filled. The opening must stay below the ribbon's own width (16-segment caps are about 0.98 × width). Do not lower `minFeatureMm`.
- Default cell size is 0.4 mm. Cap the cell count to bound memory and triangle count.
- Never build a cap or pocket floor from the simplified body. Use `BuildCapFloor`.
