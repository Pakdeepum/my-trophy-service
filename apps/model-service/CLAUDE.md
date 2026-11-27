# model-service

TCP microservice (port 4003). Turns grids and project settings into printable mesh files. CPU-heavy, so it is kept separate. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message pattern

- `model.generate { modelId, project: { projectId, area, frame, terrain, route, buildings, colors }, grid: BuildGridResult, route: RouteFileRef, buildings: BuildingLayerRef | null }` returns `{ modelId, files[], parts[], triangleCount, stats }`.
  - With `project.buildings.enabled`, `buildings` must be a layer ref and `colors.buildingColor` a hex color; with it off, `buildings` must be null.

## Implemented (P4.5, buildings)

**Layer** (`buildings/building-layer-reader.ts`):
- `ReadBuildingLayer` reads `buildings/layers/<layerId>.geojson`. It checks the version, the id, the count, every feature, and that the layer was built for this project's area, shape and size.
- `ProjectBuildingsMm` projects the rings with `ToLocalMeters` around the area center (the same frame as the outline, grid and route).

**Solids** (`buildings/building-solids.ts`, `BuildBuildingsCutter`):
- One flat-roofed prism per building. `SampleGroundRange` samples the ground at the vertices, along the edges and on an interior lattice (at most 32 per side).
- Bottom: lowest ground − 0.6 mm. Roof: lowest ground + height × `zScale` (the terrain's exaggeration), at most 20 mm, and at least 0.4 mm above the highest ground.
- The prisms are unioned. Then the route footprint is cleared, with an opening (Miter, ±0.4 mm) next to the route only, which removes the slivers the cut leaves; farther away footprints stay as on the map.
- It also returns the pocket: the same shape from 2D footprints offset by `partGapMm`, extruded from one gap below the bottom. The body gives up the pocket, not the buildings.

**Parts:** claims are `[buildings, route]`, so the priority is route > buildings > body. The body keeps genus 0 (pockets open at the top). The buildings part is many pieces, so its genus is not checked. `buildingCount` counts the extruded buildings.

**Part gap** (`parts/part-assembler.ts`): earlier parts give up each claim's clearance, not its cutter. Without the gap, touching faces have T-junctions, and export rounding (3MF 4 decimals, STL float32) turns them into overlap.
- A claim can bring its own exact clearance (the buildings pocket).
- Otherwise `BuildClearance` unions the cutter with copies moved diagonally by the gap and down 5 gaps. The copies reuse the same vertices, so the gap does not depend on meshing. The drop covers the downhill bottom edge on slopes up to 4:1; the ribbon floor ends about 0.005 mm above the groove floor.
- Pieces under 0.001 mm³ are dropped from every part (booleans can leave sub-micron slivers where two clearances almost meet).
- The trim prism covers the body and every cutter. Before, it stopped 15 mm above the body top and cut tall buildings silently.

**Export:** the 3MF gets a `Description` with the data attribution, and the ZIP an `ATTRIBUTION.txt` (OSM ODbL only when there is a buildings part).

## Implemented (P4)

**Route path** (`route/route-path.ts`):
- `ReadStoredRoute` reads `routes/<gpxFileId>.json`. It checks the path, the version, the point count and every point.
- `ProjectRouteMm` simplifies with Douglas–Peucker (0.2 mm on the model), projects with `ToLocalMeters` around the area center (the same frame as the outline and the grid), and drops points closer than 0.01 mm.

**Route footprint** (`route/route-footprint.ts`, `BuildRouteFootprint`):
- Stroke: `CrossSection.hull` of the two end circles of each segment, then `CrossSection.union`.
- `RouteCleanupRadii(widthMm)` gives the radii. Closing (offset +0.4, then −0.4) fills gaps narrower than 0.8 mm at every width.
- Clip to the outline offset by 0.1 mm.
- Opening (offset −r, then +r, r = min(0.8, 0.8 × width) / 2) removes slivers narrower than 2r, measured before the flush trim. At 1.2 mm and wider r = 0.4; at 0.4 mm r = 0.16, so the ribbon itself survives.
- The footprint is simplified at 0.001 mm and the cutter at 0.005 mm. The body's 0.02 mm made a 0.4 mm ribbon about 0.37 mm wide.
- Returns null when nothing is left. The model then has no route part.

**Surface cutter** (`mesh/surface-cutter.ts`): extrude a 2D region, `refineToLength(cellMm)`, then shift each vertical column by the surface height. The route uses −0.6 mm to +0.8 mm. `mesh/surface-sampler.ts` gives the body and the cutter the same height math.

**Parts** (`parts/part-assembler.ts`, `AssembleParts`):
- Each claim's part is its cutter trimmed flush to the outline (intersect with a tall outline prism). The claim's clearance (see "Part gap") is subtracted from every earlier part.
- Parts are disjoint with a hairline gap. P5 adds terrain-type claims before the buildings.
- Booleans may move the body surface next to the groove by up to the 0.02 mm tolerance.

**Checks:** every part has status `NoError` and no open edges. The body must have genus 0; a route loop is a ring and the buildings are many pieces, so they may not. The total triangle count must stay at or under 1M.

**Export:**
- One binary STL per part.
- `export/threemf-writer.ts`: 3MF core, one mesh object per part with a `basematerials` color, one parent object made of components, and only the parent as a build item. Coordinates use 4 decimals.
- `export/stl-zip.ts`: the part STLs in one ZIP, named like the downloads.
- If a write fails, the model folder is removed.

`manifold/wasm-scope.ts` (`WasmScope`) tracks WASM objects so each one is deleted once.

## Implemented (P2–P3)

- All 5 frame shapes.
- **Outline:**
  - `BuildFrameOutlineMm(shape, sizeMm)` from `@app/common` gives a counter-clockwise convex polygon.
  - `CrossSection.ofPolygons` needs it counter-clockwise; a clockwise ring comes back empty.
  - After building, the solid's footprint must match the outline bounds within 0.01 mm and its bottom must sit at z = 0.
- **Height range:** `mesh/outline-heights.ts` uses only grid nodes inside the outline, plus a 1.5-cell margin, for min/max height and auto exaggeration.
- **Stats** include `shape`, `widthMm` and `depthMm`, taken from the solid's bounding box.
- `manifold/manifold.service.ts`: `LoadManifold()` loads the WASM once (`Module()` then `setup()`).
- `mesh/vertical-scale.ts`:
  - `scale = sizeMm / area.sizeMeters`
  - auto exaggeration = `targetReliefMm / natural relief`, capped at 10×
  - base = `max(minThicknessMm, 5.5)` mm under the lowest point
- `mesh/terrain-solid.ts` (`BuildTerrainManifold` returns a live manifold for part assembly; `BuildTerrainSolid` returns a plain mesh):
  - `CrossSection.ofPolygons([outline])` → `extrude(1)` → `refineToLength(cellMm)`
  - `warpBatch` sets top z = `z * TopZ(height)`, so the bottom stays at 0 and the walls stay vertical
  - then `simplify(0.02)`
  - checks: status `NoError`, genus 0, triangle cap
  - Do not call manifold APIs inside the `warpBatch` callback.
- `export/stl-writer.ts`: binary STL. `export/mesh-check.ts`: edge check after generation.
- Generation blocks the event loop (about 1–5 s), so health pings to model-service can time out during it.

Input grids are read from `storage/grids`. Output files are written to `storage/models`.

## Pipeline (manifold-3d)

1. **Scale:** `scale = sizeMm / areaMeters`. Mesh units are mm. Sizes are 100, 150 or 200 mm.
2. **Exaggeration:** auto mode fits the relief to about 20 mm. Manual mode uses the project value.
3. **Thickness:** the solid under the lowest point must be at least socket depth (4 mm) + 1.5 mm.
4. **Frame solid:**
   - Build the outline with `CrossSection`: pentagon (point-up), square, hexagon (flat-top), circle, ellipse (4:3, a scaled circle).
   - Extrude it, run `refineToLength(cell)`, then `warp()` the top vertices to the terrain height.
   - The result is a watertight solid. Cut outline only, no rim.
5. **Route:**
   - Clip the GPX path to the frame. Simplify it with Douglas–Peucker (about 0.2 mm tolerance).
   - Build a stroke from the `hull` of circles at consecutive points, then union.
   - Make a raised ribbon of the project's width (0.4–2.0 mm), 0.8 mm high, that follows the terrain surface. It is a separate part.
6. **Terrain colors:**
   - Turn class masks into polygons (marching squares, custom code).
   - Each non-default type becomes a cap part: region prism ∩ top skin (about 1.0 mm). Subtract the cap from the body.
   - Priority: route > buildings > terrain types > body.
   - At most 4 terrain colors.
7. **Sockets:** subtract 3 sockets, Ø5 mm × 4 mm deep, from the underside, with 0.2 mm clearance.
8. **Export:**
   - **3MF:** one object per color part, grouped as components of one parent object, with `basematerials` display colors. Written by hand (XML plus `fflate` zip).
   - **ZIP:** one binary STL per color part (`fflate`).

## Rules

- Call `delete()` on every manifold-3d WASM object when done, or memory leaks.
- Nothing is built narrower than one 0.4 mm nozzle line: route width is 0.4–2.0 mm. Gaps narrower than `minFeatureMm` (0.8 mm, two nozzle lines) are filled. The opening must stay below the ribbon's own width (16-segment caps are about 0.98 × width). Do not lower `minFeatureMm`.
- Default cell size is 0.4 mm. Cap the cell count to bound memory and triangle count.
