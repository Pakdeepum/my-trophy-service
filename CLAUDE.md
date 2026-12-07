# MyTrophyService (backend)

NestJS monorepo (Nest CLI monorepo mode, one `package.json`, npm) for MyTrophy. Read the root `../CLAUDE.md` first for product decisions and coding rules.

## Layout

| Path | Type | Role | Port |
|---|---|---|---|
| `apps/api-gateway` | HTTP | The only HTTP entry point. REST, upload, download, orchestrates generation. | 4000 |
| `apps/project-service` | TCP | Projects, GPX parsing, filament catalog, wordings. Owner of the `mst_*`, `trn_*` and `form_*` tables. | 4001 |
| `apps/terrain-service` | TCP | Elevation tiles, land cover (ESA WorldCover), height and class grids, OSM building, road and waterway layers (Overpass). | 4002 |
| `apps/model-service` | TCP | Mesh generation (body with magnet holes, color caps, roads, buildings, route, base tray), 3MF and STL export. | 4003 |
| `apps/file-service` | TCP | Files in Cloudflare R2 and the `docs_*` tables: list, presigned URLs, register, delete, move to history, migration of local files (`docs/database-spec.md`). | 4004 |
| `libs/contracts` | lib | Message-pattern constants, DTOs, enums (`FrameShape`, `TerrainType`, `ColorSlot`, `RoadClass`, `FrameSizeMm`). | — |
| `libs/common` | lib | Local projection math, `StorageService` for paths under `storage/`, print color counting, config hash, manifold-3d helpers (`ManifoldService`, `WasmScope`, safe decompose), route and line footprints, route file reading, STL reading (`ParseStl`, `StlToManifold`). | — |

Ports and hosts are set in `.env`, loaded with `@nestjs/config`.

## Transport rules

- Services talk over TCP (`@nestjs/microservices`), with no broker. Use constants from `libs/contracts`, not string literals.
- Never send large data over TCP. Height grids, class grids and meshes are written to `storage/`, and messages carry only ids and paths.
- All services share the local filesystem for the POC. Later it becomes object storage.
- The gateway applies an RxJS `timeout` to every client call (300 s for generation).

## Folders

**Gitignored:**
- `db/` (`DB_DIR`): held the JSON collections before Neon. Emptied in step 7 (2026-12-01); only the `migrate:*` scripts read it.
- `storage/` (`STORAGE_DIR`): local caches `buildings`, `grids`, `roads`, `tile-cache`, `waterways`, `wikidata`. Uploaded and generated files are in R2. `bases` and `plates` are written again only by the `build:bases`, `build:glyph-sheet` and `build:plate-samples` scripts.

**Committed:**
- `database/migrations/`: numbered SQL files of the Neon schema (`docs/database-spec.md`).
- `seed/wordings.json` (`WORDINGS_SEED_PATH`): source of wording keys.
- `seed/filaments.json` (`FILAMENTS_SEED_PATH`): source of the filament catalog.
- `test/fixtures/`: sample GPX files for tests and manual checks.

Paths in env are resolved from the working directory (`MyTrophyService/`).

**Terrain env:**
- `TERRAIN_TILE_URL`: default is AWS Terrarium.
- `TERRAIN_TILE_TIMEOUT_MS`: default 15000.
- `TERRAIN_TILE_CONCURRENCY`: default 6.

**Land cover env (terrain-service):**
- `WORLDCOVER_URL`: default is the ESA WorldCover 10 m v200 COG on S3, with a `{tile}` placeholder (for example `N18E099`).
- `WORLDCOVER_TIMEOUT_MS`: default 20000. One budget for all block reads of one class grid.
- `WORLDCOVER_CONCURRENCY`: default 4.

**Buildings and roads env (terrain-service):**
- `OVERPASS_URL`: default `https://overpass-api.de/api/interpreter`.
- `OVERPASS_TIMEOUT_MS`: default 60000. One budget for a whole download, retry included.
- `OVERPASS_MIN_INTERVAL_MS`: default 1000, the shortest time between two request starts.
- `OVERPASS_RETRY_DELAY_MS`: default 2000.
- `BUILDINGS_CACHE_DAYS`: default 30. Applies to the buildings, roads-only and waterways-only caches, and to the Wikidata sitelink counts.
- `WIKIDATA_URL`: default `https://www.wikidata.org/w/api.php`.
- `WIKIDATA_TIMEOUT_MS`: default 15000. One budget for all requests of one layer.

**Storage layout:**
- `gpx/<uuid>.gpx`: uploaded GPX files until step 5b. Since then they are in R2 (`Model/Current/<projectId>/<uuid>.gpx`, a `docs_file` row of type `GPX`); this folder is no longer read.
- `tile-cache/terrarium/<z>/<x>/<y>.png`: downloaded elevation tiles.
- `tile-cache/worldcover/v200/<tile>/<width>/<bx>_<by>.bin`: WorldCover blocks (1024 px, deflated) at one overview width. A tile that does not exist (open ocean, HTTP 404) gets a `<tile>.missing` marker and reads as no data.
- `grids/<gridId>.json` + `grids/<gridId>.f32`: height grids. The id comes from the grid layout, so the same area reuses the grid.
- `grids/<gridId>.lc1.u8`: land-cover class grid, one byte per height-grid node in the same layout: an index into `terrainTypes`, or 255 for no data. The `lc1` tag covers the WorldCover version, the class mapping and the resample method; change it when any of those change.
- `routes/<gpxFileId>.json`: route points for model-service until step 5b. Since then the route file is the R2 object `Model/Current/<projectId>/route.json`, written once by project-service (`project.exportRoute`) and read by terrain-service and model-service; this folder is no longer read.
- `buildings/osm/<queryId>.json`: parsed OSM buildings, roads, waterways and water areas of one Overpass query (snapped bbox + perimeter filter + road classes + waterway classes + water area types; `StoredOsmData` version 5, with the fame places of the buildings query). Reused for `BUILDINGS_CACHE_DAYS`; a stale copy is used when a refetch fails.
- `buildings/layers/<layerId>.geojson`: printable building layer for one area, shape, size, mode, nozzle, OSM fetch, route file and route width (`BuildingLayer` v6; in landmarks mode also the roads toggle and the Wikidata counts; the landmark models inside the outline). Immutable. The map and model-service read this same file.
- `wikidata/sitelinks.json`: Wikidata id -> Wikipedia sitelink count and when it was fetched, shared by every building layer.
- `buildings/nearby/<fileId>.geojson`: the OSM buildings near a point for the landmark model picker (`NearbyBuildings`: osmId, height, name, wikidata, and the name and wikidata of the place each stands in). The id hashes the nearby query and its fetch time. The query itself is cached in `buildings/osm` like the area queries.
- Landmark models are in R2 since step 5a: `Base/landmark-models/<uuid>.stl` (`landmarkModelPathPattern`). The gateway uploads them (`ObjectStorageService`), registers them (`file.register`) and has model-service check them before the record is saved; model-service and terrain-service read them from R2. Never the client file name. The old local `landmark-models/` folder is no longer read.
- `roads/osm/<queryId>.json`: parsed OSM roads, waterways and water areas of one roads-only Overpass query (buildings off, or an area wider than 40 km). Same cache rules.
- `roads/layers/<layerId>.geojson`: printable road layer (`RoadLayer` v3, LineString features with `osmId`, `roadClass` and `bridge`; the meta has `minorRoads` and `minorCoverage`). Immutable. Only model-service reads it.
- `waterways/osm/<queryId>.json`: parsed OSM waterways and water areas of one water-only Overpass query (buildings and roads off). Same cache rules.
- `waterways/layers/<layerId>.geojson`: printable waterway layer (`WaterwayLayer` v2: LineString features with `osmId` and `waterwayClass`, Polygon features with `osmId` and `waterType`). Immutable. Only model-service reads it.
- `models/<modelId>/`: generated files until step 5c. One `<role>.stl` per part (for example `body.stl`, `water.stl`, `roads.stl`, `buildings.stl`, `route.stl`), `base.stl` (from P6 on), plus `model.3mf` and `parts.zip` (with `ATTRIBUTION.txt`). A merged part is stored under the role of its first member. Since 5c the same files are R2 objects `Model/Current/<projectId>/<modelId>/<role>.<format>` (each a `docs_file` row), moved to `Model/History/` when a newer model of the project is saved; the ZIP and GLB built at download sit next to them. This folder is no longer read.
  - From nameplate N5 on also `base.3mf` (the base alone) and `piece.stl` (every part STL in one file); `model.3mf` no longer holds the base.
  - Built at download and cached (only the latest of each kind is kept): `parts-<key>.zip` (the stored ZIP plus the nameplate STLs) and `scene-<key>.glb` (the assembled scene). Not in the model record.
- `bases/mytrophy-base-<shape>-<size>mm.stl` + `bases/bases.json`: the 15 standalone base trays, written by `npm run build:bases`. Not committed; rebuild them after a base constant changes.
- `plates/mytrophy-glyph-sheet.3mf` + `plates/mytrophy-glyph-sheet-plate.stl` / `-letters.stl`: the nameplate glyph test sheet (every plate character at real size, black plate and white letters), written by `npm run build:glyph-sheet`. Not committed.
- `plates/samples/mytrophy-plate-<shape>-<size>mm.3mf` + `.stl`: one sample nameplate per shape and size with every line full, written by `npm run build:plate-samples`. Not committed.
- `plates/<projectId>/<key>-<file>`: the nameplate files of a project's current text and colors (`plate.3mf`, `plate.stl`, `plate-board.stl`, `plate-text.stl`), built by model-service on the first download, until step 5b. Since then they are R2 objects `Model/Current/<projectId>/plate/<key>-<file>` (no `docs_file` rows); only the latest variant per project is kept. The glyph sheet and the samples above stay local.

**Model files:** `libs/common/src/model-files.ts` holds the path, role/format and download-name rules. Part roles go with `stl`, `base` (`modelBaseRole`) with `stl` and `3mf`, `model` with `3mf`, `parts` with `zip`, `piece` with `stl` and `scene` with `glb` (`modelFileFormatsByRole`). The base is not a part role: it is not in the colored object and never counts as a color. Nameplate file names (`plateFileNames`) are checked by `ParsePlateFileName` and named for download by `PlateDownloadName`. Downloads are named `mytrophy-<project name>` (`DownloadStem`: spaces and characters a file name cannot hold removed, at most 150 UTF-8 bytes) plus a suffix; `AttachmentDisposition` sends it as `filename*` with the ASCII `mytrophy-<id8>` name as `filename`.

**Frame geometry:** `libs/common/src/frame-outline.ts` is the single source of the outline math, shared by project-service (map GeoJSON), the gateway (grid extent) and model-service (mesh). Never duplicate it in the backend.

**Generation limits:** `generationLimits` in `libs/contracts/src/generation.ts`:
- at most 300 cells per side
- at most 64 tiles
- triangles: over 1.5M (`warnTriangles`) the model is made with `stats.manyTriangles`; over 2M (`maxTriangles`) it fails with `TOO_MANY_TRIANGLES`
- auto exaggeration capped at 10×, and at the noise cap of `terrainSmoothing`
- minimum thickness 7.4 mm under the lowest point (magnet hole 5.2 + roof 1 + deepest top cut: a 1 mm water cap recessed 0.2); stored project values below it are lifted
- minimum feature 0.8 mm (two nozzle lines): the gap-fill size and the cap for edge-piece removal, not the route width. Inlays and the route use it with every nozzle; the parts that stand up use `nozzleProfiles`
- part gap 0.001 mm (`partGapMm`): parts never touch exactly, so they stay disjoint after export rounding

**Route geometry:** `routeGeometry` in the same file (simplify 0.2 mm, height 0.6 mm (a constant, not a project setting), embed 0.6 mm, 16 circle segments, 0.1 mm edge overshoot, opening ratio 0.8).

**Nozzle profiles:** `nozzleProfiles` in the same file, per `nozzleSizesMm` (`domain.ts`: 0.4, 0.2; the project's `print.nozzleMm`, default 0.4). Only the parts that stand up from the terrain (buildings, landmark models) follow it:
- 0.4 mm: `minWidthMm` 0.9, `minAreaMm2` 1.3, `enlargeWidthMm` 0.92, `enlargeAreaMm2` 1.35, `thickenMm` 0.9, `landmarkModelBaseMm` 12 / 15 / 18.
- 0.2 mm: 0.5, 0.4, 0.52, 0.42, 0.5, and 10.4 / 13 / 15.6.
- `minWidthMm` / `minAreaMm2`: the smallest footprint, landmark cut piece, terrace tile piece and kept hole. City blocks close by half `minWidthMm` (buildings closer than it merge); landmarks stay `minWidthMm` apart; the cut and block openings and the model-side opening next to the obstacles use `RouteCleanupRadii(minWidthMm)` (0.36 / 0.2 mm).
- The building layer records `nozzleMm` in its meta (v5); model-service builds the solids and the landmark models with that profile.

**Buildings:** in the same file.
- `buildingHeights`: default 6 m, 3 m per level, tag values over 1000 m or 200 levels are invalid.
- `buildingLimits`: simplify 0.05 mm, at most 5000 buildings / 60k vertices, no buildings above 40 km (the minimum size is the nozzle's).
- `landmarkLimits`: 50 landmarks from at most 150 candidates, 2 mm short side (stretch at most 3×), shrink steps 1.6 / 1.2 mm then the nozzle's `enlargeWidthMm`, nudge rings ¼–1 × the short side (8/16/16/16 directions), 0.4 mm from the route, the nozzle's `minWidthMm` apart, collision over 0.01 mm², bonus cap 5, utility factor 0.3, at most 1000 Wikidata ids per layer. `buildingModes` (`domain.ts`): `landmarks`, `cityBlocks`.
- `cityBlockLimits`: floor 0.4 mm wide and 0.16 mm² (smaller pieces dropped; the Overpass perimeter filter uses it for both modes and nozzles), 0.4 mm from the route, towers at max(1.5 × plinth, plinth + 6 m). Merge distance and enlarged size come from the nozzle.
- `landmarkModelLimits`: at most 15 mm tall (was 20; building layer v6), sliced every 0.2 mm (size and thin-part width from the nozzle; pieces whose lowest point is above the first half layer float and are left out), simplify 0.01 mm, footprint simplify 0.01 mm and solid kept inside the footprint + 0.02 mm, 0.4 mm from the route, from each other and from other buildings, nudge rings ¼–1 × the model's longest side (8/16/16/16 directions), collision over 0.01 mm², at most 20 per layer. `libs/common/src/geometry/landmark-solid.ts` (`PrepareLandmarkSolid`, `CleanLandmarkModel`, `NormalizeShells`, `LandmarkModelScale`, `ThickenThinParts`) is shared by terrain-service (footprint) and model-service (solid and upload check).
- `buildingGeometry`: embed 0.6 mm, roof at least 0.4 mm above the highest ground, at most 15 mm tall (was 20), 0.02 mm short of the route footprint (`routeMarginMm`), terrace tiles of 4 mm for blocks whose ground range is over 0.4 mm.
- `libs/common/src/building-files.ts` holds the layer and cache paths and `buildingLayerPathPattern`.

**Roads:** `roadLimits` in the same file: width per class (motorway and trunk 1.2, primary 1.0, every other class 0.8 mm), only motorway, trunk and primary above 40 km, minor classes (`unclassified`, `residential`) only at 50 m/mm or less and dropped when they would cover more than 25 % of the outline, simplify 0.2 mm, pieces under 2 mm dropped, at most 100k vertices. Roads in a tunnel or culvert are left out; bridges print flush. `minorRoadStatuses` (`domain.ts`): `included`, `tooCoarse`, `tooDense`. `libs/common/src/road-files.ts` holds the layer and cache paths and `roadLayerPathPattern`.

**Waterways:** `waterwayLimits` in the same file: rivers 1.0 mm, canals and streams 0.8 mm wide, rivers up to 400 m/mm, canals and streams up to 100 m/mm, simplify 0.2 mm, pieces under 2 mm dropped, at most 50k vertices; water areas up to 400 m/mm, simplify 0.05 mm, areas and islands under 2 mm² dropped or filled, at most 50k vertices; bridges lengthened 0.5 mm at each end. `waterwayClasses` (`domain.ts`): `river`, `canal`, `stream` (named only). `waterAreaTypes`: `moat`, `river`, `canal`, `lake`. `libs/common/src/waterway-files.ts` holds the layer and cache paths and `waterwayLayerPathPattern`.

**Terrain colors:** `landCoverGeometry` in the same file: cap depth 1 mm, smallest patch 2 mm², narrowest strip 0.8 mm, water flat range 10 m, region simplify 0.01 mm, cap floor 20 part gaps above the pocket floor (holds the gap on slopes up to 19:1), levels water −0.2 mm and roads −0.1 mm, route inset 0.05 mm. `modelPartOrder` is the part order (body, water, forest, green, urban, snow, roads, buildings, route); a merged part takes the first role of its members.

**Terrain smoothing:** `terrainSmoothing` in the same file: heights smoothed over a 60 m footprint (added sigma √(60² − cell²), skipped under 0.5 cell), wider above 4× exaggeration (60 m × exaggeration / 4, at most 150 m), shrunk in proportion where 3 m of noise prints under 0.4 mm (`fullNoiseMm`; steep terrain at a low exaggeration keeps its ridges), and auto exaggeration keeps 3 m of noise at or below 0.8 mm on the print (never below 1×).

**Magnets and base:** `magnetGeometry` (holes Ø5.2 × 5.2 mm for Ø5 × 5 mm magnets, 48 segments drawn outside the circle, 1 mm roof, rays at 90/210/330°, 0.65 of the way to the outline) and `baseGeometry` (clearance 0.3 mm, chamfer 0.6 mm, rim 8/14.5/14.5 mm per size (room for the nameplate, `docs/plan-nameplate.md`), pocket 4 mm, 1.2 mm under the holes, engrave 1 mm, text "My Trophy" at 6 % of the size with a stroke of 15 % of the cap height) in the same file. The 10 mm gap between the piece and the base in the model 3MF went away with nameplate N5 (the base has its own 3MF).

**Nameplate** (`docs/plan-nameplate.md`): `plateFont` (stroke 0.8 mm, smallest gap 0.5 mm, cap 3.9, x-height 2.6, descender 1.3 mm as centerlines, 4 mm monospace cells, 0.5 mm between lines, 48-segment stroke ends), `plateCharacters` (A–Z, a–z, 0–9, space, `. , : - / & ' ! ( ) #`), `plateLineHeightMm` (6 mm of ink per line) and `plateGeometry` (plate 1.6 mm, letters 0.6 mm, 0.2 mm inset from both rim edges, 0.5 mm margin around the ink, 1 line at 100 mm and 2 at 150 and 200 mm) in the same file. `libs/common/src/plate-layout.ts` holds the band offsets, the line paths, `PlateLineLimits` and `FindPlateTextProblem` (pure math, shared by model-service, project-service and the gateway).

**Print colors** (`libs/common/src/print-colors.ts`): `PrintSlots` (the 6 terrain slots, the route, and buildings and roads while on), `CountPrintColors` (distinct filaments), and `ExcessPrintColors`. The frontend has a copy in `src/lib/printColors.ts`.

**Config hash** (`libs/common/src/model-plan.ts`): `ComputeModelConfigHash` and `modelPipelineVersion` (23). The hash also counts the landmark models near the area (their print fields) and the nozzle while buildings are on (the nozzle key is left out otherwise, so models without buildings kept their hash). Bump the version when the mesh pipeline changes output for the same settings; every older model then shows as outdated.

**Storage rules:**
- Stored paths are POSIX paths relative to the storage root (`gpx/<uuid>.gpx`). Resolve them only through `StorageService` (`@app/common`), which blocks path traversal.
- Never use the client file name on disk.

## Errors

- A TCP service throws `CreateRpcError(code, message, details?)` (`@app/common`).
- The gateway maps errors with `MapRpcError`:

| Error | HTTP status |
|---|---|
| NOT_FOUND | 404 |
| INVALID_GPX | 422 |
| INVALID_PAYLOAD / INVALID_FILE | 400 |
| TOO_MANY_COLORS | 400 |
| INVALID_PLATE_TEXT | 400 |
| TOO_MANY_TRIANGLES | 422 |
| TERRAIN_UNAVAILABLE | 502 |
| LANDCOVER_UNAVAILABLE | 502 |
| BUILDINGS_UNAVAILABLE | 502 |
| ROADS_UNAVAILABLE | 502 |
| WATERWAYS_UNAVAILABLE | 502 |
| MODEL_FAILED | 500 |
| STORAGE_UNAVAILABLE | 503 |
| timeout | 504 |
| connection refused | 503 |
| other upstream error | 502 |

- Every HTTP error body is `{ statusCode, code?, message, details? }`.
- Call TCP services from the gateway with `SendRpc()`, which applies the timeout and the error mapping.

## Database

- Moving from JSON files to Neon PostgreSQL (TypeORM entities in `libs/common/src/entities/`, `synchronize` off) and Cloudflare R2. Since step 5a, filaments, wordings and landmark models (STL in R2) are in Neon; since step 5b, projects and GPX uploads too (GPX, route file and nameplate files in R2); since step 5c, models too (model files in R2, older models moved to `Model/History/`, `expired` models answer 410 `MODEL_EXPIRED`). Steps 6–7 done 2026-12-01: data checked against Neon and R2, `db/` and the migrated `storage/` folders backed up in `D:\Pakdeepum\MyTrophy-backup\mytrophy-local-2026-12-01.zip` and deleted. The `migrate:*` scripts need those files back to run again. Specified in `docs/database-spec.md`: table prefixes (`mst_`, `trn_`, `order_`, `payment_`, `u_`, `form_`, `docs_`, `logs_`), base columns, soft delete, uuid ids, the R2 folders and keys, and the order of the data move. Read it before changing the schema, the migrations or file storage.
- Schema changes are new numbered files in `database/migrations/`, applied by `npm run db:migrate`. Never edit a file that already ran.
- Access data only through the `Repository<T>` interface: `FindById`, `FindAll(filter)`, `Create`, `Update`, `Delete`.
- Repositories bind to DI tokens (`projectRepository` and so on). The PostgreSQL move adds new repository classes and changes only the provider binding.

## Validation

- Use `class-validator` DTOs with `ValidationPipe` at the gateway.
- Rules: size in {100, 150, 200}, shape in the 5 allowed shapes, route width 0.4–2.0 mm in 0.1 mm steps, nozzle 0.4 or 0.2 mm, material `pla` or `petg`, color limit 4 or 7, filament ids shaped like `<brand>-<group>-<color>`, nameplate lines at most 2 strings of at most 200 characters.
- project-service checks the rest against the catalog and the project: a filament must exist, match the material and still be sold (or already be the slot's filament), a change must not put the project further over its color limit (`TOO_MANY_COLORS`), and sent nameplate lines must fit the shape and size (`INVALID_PLATE_TEXT`).

## Toolchain notes

- NestJS 12, ESM only (`"type": "module"`). Relative imports end in `.js`. Use `import.meta.dirname`, not `__dirname`.
- Import shared code through the aliases `@app/contracts` and `@app/common`.
- Import interfaces used in decorated signatures with `import type` (required by `isolatedModules` + `emitDecoratorMetadata`).
- Builder is `tsc` (`nest-cli.json`). The default `rspack` builder is blocked on this machine by Windows Application Control, so do not switch back.
- Build output keeps the source tree: `dist/apps/<app>/apps/<app>/src/main.js`.
- Tests: Vitest (`vi.fn()`, not `jest.fn()`). Lint: oxlint.
- `.npmrc` sets `legacy-peer-deps=true` because npm 10.9.x crashes on vitest's peer set. List needed peer deps explicitly in `package.json`.
- Every TCP service root module imports `ConfigModule.forRoot({ isGlobal: true })`. `StartTcpService()` (`@app/common`) waits for `.env`, then listens.
- Constants and DI tokens use lowerCamelCase names, for example `healthPatterns`, `serviceClients`.

## Commands

Run from `MyTrophyService/`. Copy `.env.example` to `.env` first.

| Command | Purpose |
|---|---|
| `npm run dev:gateway` | api-gateway in watch mode (HTTP 4000) |
| `npm run dev:project` | project-service in watch mode (TCP 4001) |
| `npm run dev:terrain` | terrain-service in watch mode (TCP 4002) |
| `npm run dev:model` | model-service in watch mode (TCP 4003) |
| `npm run dev:file` | file-service in watch mode (TCP 4004) |
| `npm run build` | Build all 5 apps |
| `npm run typecheck` | `tsc` over apps and libs, including specs |
| `npm run lint` | oxlint (type-aware) |
| `npm test` | Vitest unit tests |
| `npm run format` | Prettier |
| `npm run db:migrate` | Apply the SQL files in `database/migrations/` that have not run yet (`DATABASE_DIRECT_URL`, else `DATABASE_URL`) |
| `npm run migrate:master` | Build project-service, then copy `db/filaments.json` and `db/wordings.json` into `mst_filament` and `form_wording` (rows already there are skipped). Stop `dev:project` first: the build clears its `dist` folder. |
| `npm run migrate:master-files` | Build project-service, then upload the base and landmark STLs through file-service (must be running) and write `mst_base` and `mst_landmark_model`. Same rules as above. |
| `npm run migrate:transactions` | Build project-service, then upload the GPX files and the newest model of each project through file-service (must be running) and write the `trn_*` tables; older models become `expired`. Same rules as above. |
| `npm run check:stl -- <file.stl>` | Check an STL with manifold-3d (status, genus, size, triangles) |
| `npm run check:3mf -- <file.3mf>` | Check a 3MF: entries, parent object, colors, each mesh object with manifold-3d, overlap between the parts of the parent, and the placement of separate objects (the base in model 3MFs from before nameplate N5). A file with no parent (`base.3mf`) has its objects checked alone. |
| `npm run build:bases` | Build model-service, then write the 15 standalone base STLs to `storage/bases/`. Stop `dev:model` first: the build clears its `dist` folder. |
| `npm run build:glyph-sheet` | Build model-service, then write the nameplate glyph test sheet (3MF + 2 STLs) to `storage/plates/`. Stop `dev:model` first, as above. |
| `npm run build:plate-samples` | Build model-service, then write 15 sample nameplates (every shape and size, lines full) to `storage/plates/samples/`. Stop `dev:model` first, as above. |

Run each `dev:*` script in its own terminal. Check with `curl http://localhost:4000/api/health`.

**Pre-commit check:** `npm run typecheck && npm run lint && npm test`
