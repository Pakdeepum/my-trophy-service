# project-service

TCP microservice (port 4001). The only service that reads and writes `db/`. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Responsibilities

- Project CRUD.
- GPX parsing with `fast-xml-parser`: read track points, compute distance and bounding box, simplify the path for display.
- Compute the frame outline GeoJSON (area plus shape) for the frontend map.
- Store model records.
- Own the filament catalog.
- Serve wordings (th/en).
- Store landmark model records (the files are saved and checked by the gateway and model-service).

## Message patterns

- `project.create`, `project.findAll`, `project.findById`, `project.update`, `project.getRoute`
- Every project view includes `frameOutline` (a GeoJSON Polygon built with `BuildFrameOutlineFeature`), `palette` (the catalog filament of every color slot), `configHash` (the hash a model of these settings gets), `landmarkModels` (the landmark model refs whose point lies in the outline's bbox, oldest first; the hash counts them while buildings are on), `plateLimits` (`PlateLineLimits` of the shape and size: one entry per nameplate line) and `plateFits` (false when the stored text no longer fits them).
- `project.update { id, changes }`:
  - `changes` may hold `frame.shape`, `frame.sizeMm`, `area.paddingPct`, `terrain.exaggerationMode`, `terrain.exaggeration`, `route.widthMm` (0.4–2.0 mm on a 0.1 mm step, stored rounded to 0.1), `buildings.enabled`, `buildings.mode` (`landmarks` or `cityBlocks`), `roads.enabled` (booleans; never refit the area), `print.nozzleMm` (0.4 or 0.2; never refits the area), `colors` (`material`, `filaments.<slot>`, `maxColors`) and `plate.lines` (at most 2 strings of at most 200 characters; never refits the area).
  - New projects start with `route.widthMm` 0.8, buildings off in `landmarks` mode, roads off, the 0.4 mm nozzle, PLA, color limit 4, the default filaments (`project-defaults.ts`; the nameplate black with white letters) and no nameplate text.
  - `WithProjectDefaults` fills settings added later on every read: buildings on in `cityBlocks` mode, roads off, the 0.4 mm nozzle (also for an unknown stored value), PLA, limit 4, a catalog filament per slot (a slot whose stored id is not in the catalog with the project's material gets the slot's default, so rows with hex colors from before the catalog read as the defaults; the `plate` and `plateText` slots of older rows read as black and white) and no nameplate text.
  - Nameplate lines are stored without empty lines at the end (`NormalizePlateLines`). Sent lines must fit the shape and size after the change (`FindPlateTextProblem`), else `INVALID_PLATE_TEXT` with `details.reason` `tooManyLines`, `badCharacter` (with the line and character) or `tooLong` (with the line, length and limit). A shape or size change alone keeps the text even when it no longer fits; the view's `plateFits` marks it. The nameplate slots are not print slots: they never count toward the color limit or the config hash. It drops the old `route.heightMm` (the ribbon height is a constant now). An update writes the result back.
  - Validated by `ValidateProjectChanges`. Color changes go through `ApplyColorChanges`:
    - A material change moves every slot that was not sent to the matching available filament of the new material (`MatchFilament`: same color name, else the nearest color by redmean distance). Equal filaments map to equal matches, so the color count cannot grow.
    - A sent slot must name an available catalog filament of the resulting material, or keep the slot's current filament. Otherwise `INVALID_PAYLOAD` with the slot and the id.
  - `WorsensColorLimit`: a change that puts the project further over its color limit throws `TOO_MANY_COLORS`. A project already over its limit can still save other settings or reduce its colors.
  - The area is fitted again from the GPX bbox (`FitFrameArea`) when the shape or padding changes.
  - Updates to one project run one at a time (`RunSerialized`).
- `project.exportRoute { id }` returns `{ path, pointCount }`:
  - Writes `routes/<gpxFileId>.json` (`{ version: 1, gpxFileId, pointCount, coordinates }`, a copy of `routePath`) if it is missing.
  - A GPX upload never changes, so the file is reused. Writes for one upload run one at a time.
- `model.save`, `model.findByProject`, `model.findById`
  - `model.save` checks that every file is an allowed role/format pair stored at `models/<id>/<role>.<format>`, with no pair listed twice.
  - It also checks `parts`: unique part roles, a hex color, and a matching `<role>.stl` file. `members` is optional; when set it lists unique part roles and starts with the part's own role. `name` (from nameplate N5 on) is optional; when set it is a string of 1–300 characters.
  - `base` (from P6 on) and a `base.stl` file come together: with neither the record is valid (older flow); with a base, every number must be finite and positive. A `base.stl` without base facts is rejected, and `base` is never a part role.
- `filament.findAll`: the whole catalog, including filaments that are no longer sold.
- `landmarkModel.create`, `landmarkModel.findAll` (newest first), `landmarkModel.findById`, `landmarkModel.update { id, changes, file? }`, `landmarkModel.delete { id }` (returns the deleted record)
  - `landmark-model-validation.ts` checks every field: name 1–120 characters (trimmed), `wikidata` a QID or null, `osmId` `way/<id>` or `relation/<id>`, `point` [lon, lat], `rotationDeg` a whole number 0–359, and the file facts (path `landmark-models/<uuid>.stl`, bytes up to 30 MB, 1 to 500k triangles, three positive sizes). A bad field is `INVALID_PAYLOAD`.
  - An update with a new file removes the old file after the record is saved; a delete removes the file after the record. A failed removal is logged only. Updates and deletes of one model run one at a time (`RunSerialized`).
- `wording.findAll`

## Collections (`db/*.json`)

- **`projects.json`**:
  `{ id, name, gpxFileId, area{ centerLat, centerLon, sizeMeters, paddingPct }, frame{ shape, sizeMm }, terrain{ exaggerationMode, exaggeration, targetReliefMm, minThicknessMm, cellMm }, route{ widthMm }, buildings{ enabled, mode }, roads{ enabled }, print{ nozzleMm }, colors{ material, filaments{ terrain, water, forest, green, urban, snow, route, buildings, roads, base, plate, plateText }, maxColors }, plate{ lines }, createdAt, updatedAt }`
  - `shape` is one of: `pentagon`, `square`, `hexagon`, `circle`, `ellipse`.
  - `sizeMm` is one of: `100`, `150`, `200`.
  - `exaggerationMode` is `auto` or `manual`.
  - `nozzleMm` is `0.4` or `0.2` (`nozzleSizesMm`).
  - `material` is `pla` or `petg`. Each `filaments` value is a catalog filament id. `maxColors` is 4 or 7.
- **`filaments.json`**: `[{ id, brand, group, material, name, code?, hex, available? }]`
  - `id` is a kebab-case slug `<brand>-<group>-<color>`, at most 64 characters, and never changes once used. `group` is the product line, for example `PLA Basic`.
  - On start, `FilamentsService` merges `seed/filaments.json` into it: new ids are added, and a seed entry replaces a stored entry with the same id (so a corrected hex or name reaches every machine), unless it changes the material, which is refused. Ids only in the db stay, because projects may still use them.
  - `available: false` hides a filament from the picker; projects that use it keep it.
  - Invalid entries are skipped and logged, so one bad entry never blocks the service.
- **`gpx-files.json`**: `{ id, projectId, originalName, storedPath, bytes, source, segmentCount, pointCount, skippedPoints, distanceMeters, bbox, routePath, uploadedAt }`
  - `source` is `track` (trk/trkseg/trkpt) or `route` (rte/rtept fallback).
  - `bbox` is `[minLon, minLat, maxLon, maxLat]`. Coordinates are `[lon, lat]`.
  - `routePath` is simplified for display: Douglas–Peucker at 2 m, coarsened until it has at most 5000 points, with all segments joined. Distance and bbox use every valid point. The original GPX stays in `storage/gpx`.
- **`models.json`**: `{ id, projectId, configHash, files[{ role, format, path, bytes }], parts?[{ role, members?, name?, color, triangleCount, volumeMm3 }], base?{ widthMm, depthMm, heightMm, pocketFloorMm, triangleCount, volumeMm3 }, triangleCount, stats, status, error?, createdAt }`
  - `stats`: `{ shape, sizeMm, widthMm, depthMm, cellMm, exaggeration, reliefMm, heightMm, minElevationM, maxElevationM, elapsedMs, routeLengthMm?, routePointCount?, buildingCount?, roadCount?, minorRoads? }`. `buildingCount` is set only when buildings were on, `roadCount` and `minorRoads` (`included`, `tooCoarse`, `tooDense`, from D2 on) only when roads were on (a road count of 0 means none printed).
  - File paths must be `models/<id>/<role>.<format>`.
  - Only successful generations are saved (P2).
  - Part roles are `body`, `route`, `buildings`, `roads` or a terrain type other than `terrain`, each with an `stl` file. Bundle roles are `model` (`3mf`), `parts` (`zip`) and, from nameplate N5 on, `piece` (`stl`); the base also has `base.3mf` from N5 on. `scene.glb` is built at download and never stored in the record.
  - `members` (from P5.3 on) lists every role printed in a merged part; `role` is the first. `color` is the filament hex at generation time.
  - `base` (from P6 on) describes the base tray in `base.stl`. `triangleCount` counts the terrain parts only.
  - New projects store `terrain.minThicknessMm` 7.4 (`generationLimits.minThicknessMm`); older rows keep 5.5 or 7.2, which model-service lifts to 7.4.
  - `parts` and the route stats exist from P4 on. Older records have only `body.stl`.
- **`wordings.json`**: `{ "<key>": { "th": "...", "en": "..." } }`
- **`landmark-models.json`**: `{ id, name, wikidata, osmId, point, rotationDeg, file{ storedPath, originalName, bytes, triangleCount, sizeUnits }, createdAt, updatedAt }`
  - `point` is the center of the picked building, [lon, lat]. `rotationDeg` is clockwise seen from above; at 0 the model's +Y side faces north.
  - `sizeUnits` is the STL's bounding box size (x, y, z) in its own units.

Terrain grids are cache only (in `storage/grids`). They are not a collection.

## Code layout

- `src/persistence/`:
  - `Repository<T>`, `JsonFileRepository<T>`, `JsonWordingRepository`
  - `repositoryTokens` and `PersistenceModule`, which binds the JSON implementations
- `src/gpx/gpx-parser.ts`: pure `ParseGpx()`. It throws `GpxParseError` with reason `MALFORMED_XML`, `NOT_GPX` or `NO_POINTS`.
- `src/projects/`: `ProjectsService`, `ProjectsController`, `project-defaults.ts` (`BuildDefaultProject()`, `WithProjectDefaults()`, default filaments per material) and `project-update.ts` (validation and merge of changes).
- `src/filaments/`:
  - `filament-catalog.ts`: `ParseFilaments` (checks a catalog file) and `MergeFilaments` (seed into db).
  - `filament-match.ts`: `MatchFilament` for material changes.
  - `FilamentsService` (merge on start) and `FilamentsController`.
- `src/persistence/filament-repository.ts`: the catalog repository (one JSON array file).
- `src/wordings/`:
  - `WordingsService` merges seed keys on start.
  - `WordingsController`.
- `src/landmark-models/`: `LandmarkModelsService`, `LandmarkModelsController`, `landmark-model-validation.ts`.

## Rules

- Access every collection through a `Repository<T>` bound to a DI token. Never touch the JSON files directly from services.
- Write atomically (temp file + rename). Serialize writes per collection.
- Generate ids with `crypto.randomUUID()`.
