# project-service

TCP microservice (port 4001). The only service that reads and writes `db/`. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Responsibilities

- Project CRUD.
- GPX parsing with `fast-xml-parser`: read track points, compute distance and bounding box, simplify the path for display.
- Compute the frame outline GeoJSON (area plus shape) for the frontend map.
- Store model records.
- Serve wordings (th/en).

## Message patterns

- `project.create`, `project.findAll`, `project.findById`, `project.update`, `project.getRoute`
- Every project view includes `frameOutline`, a GeoJSON Polygon built with `BuildFrameOutlineFeature`.
- `project.update { id, changes }`:
  - `changes` may hold `frame.shape`, `frame.sizeMm`, `area.paddingPct`, `terrain.exaggerationMode`, `terrain.exaggeration`, `route.widthMm` (0.4–2.0 mm on a 0.1 mm step, stored rounded to 0.1) and `buildings.enabled` (boolean; never refits the area).
  - New projects start with `route.widthMm` 0.8, `buildings.enabled` true and `colors.buildingColor` `#e0e0e0` (`project-defaults.ts`).
  - `WithProjectDefaults` fills `buildings` and `colors.buildingColor` on rows stored before they existed, on every read. An update writes them back.
  - Validated by `ValidateProjectChanges`.
  - The area is fitted again from the GPX bbox (`FitFrameArea`) when the shape or padding changes.
  - Updates to one project run one at a time (`RunSerialized`).
- `project.exportRoute { id }` returns `{ path, pointCount }`:
  - Writes `routes/<gpxFileId>.json` (`{ version: 1, gpxFileId, pointCount, coordinates }`, a copy of `routePath`) if it is missing.
  - A GPX upload never changes, so the file is reused. Writes for one upload run one at a time.
- `model.save`, `model.findByProject`, `model.findById`
  - `model.save` checks that every file is an allowed role/format pair stored at `models/<id>/<role>.<format>`, with no pair listed twice.
  - It also checks `parts`: unique part roles, a hex color, and a matching `<role>.stl` file.
- `wording.findAll`

## Collections (`db/*.json`)

- **`projects.json`**:
  `{ id, name, gpxFileId, area{ centerLat, centerLon, sizeMeters, paddingPct }, frame{ shape, sizeMm }, terrain{ exaggerationMode, exaggeration, targetReliefMm, minThicknessMm, cellMm }, route{ widthMm, heightMm }, buildings{ enabled }, colors{ baseColor, routeColor, buildingColor, terrainColors{ terrain, water?, snow?, vegetation? } }, createdAt, updatedAt }`
  - `shape` is one of: `pentagon`, `square`, `hexagon`, `circle`, `ellipse`.
  - `sizeMm` is one of: `100`, `150`, `200`.
  - `exaggerationMode` is `auto` or `manual`.
  - A terrain type without its own color falls back to `terrain`.
- **`gpx-files.json`**: `{ id, projectId, originalName, storedPath, bytes, source, segmentCount, pointCount, skippedPoints, distanceMeters, bbox, routePath, uploadedAt }`
  - `source` is `track` (trk/trkseg/trkpt) or `route` (rte/rtept fallback).
  - `bbox` is `[minLon, minLat, maxLon, maxLat]`. Coordinates are `[lon, lat]`.
  - `routePath` is simplified for display: Douglas–Peucker at 2 m, coarsened until it has at most 5000 points, with all segments joined. Distance and bbox use every valid point. The original GPX stays in `storage/gpx`.
- **`models.json`**: `{ id, projectId, configHash, files[{ role, format, path, bytes }], parts?[{ role, color, triangleCount, volumeMm3 }], triangleCount, stats, status, error?, createdAt }`
  - `stats`: `{ shape, sizeMm, widthMm, depthMm, cellMm, exaggeration, reliefMm, heightMm, minElevationM, maxElevationM, elapsedMs, routeLengthMm?, routePointCount?, buildingCount? }`. `buildingCount` is set only when buildings were on (0 means none printed).
  - File paths must be `models/<id>/<role>.<format>`.
  - Only successful generations are saved (P2).
  - Part roles are `body`, `route`, `buildings` or a terrain type, each with an `stl` file. Bundle roles are `model` (`3mf`) and `parts` (`zip`).
  - `parts` and the route stats exist from P4 on. Older records have only `body.stl`.
- **`wordings.json`**: `{ "<key>": { "th": "...", "en": "..." } }`

Terrain grids are cache only (in `storage/grids`). They are not a collection.

## Code layout

- `src/persistence/`:
  - `Repository<T>`, `JsonFileRepository<T>`, `JsonWordingRepository`
  - `repositoryTokens` and `PersistenceModule`, which binds the JSON implementations
- `src/gpx/gpx-parser.ts`: pure `ParseGpx()`. It throws `GpxParseError` with reason `MALFORMED_XML`, `NOT_GPX` or `NO_POINTS`.
- `src/projects/`: `ProjectsService`, `ProjectsController` and `BuildDefaultProject()` (default settings for new projects).
- `src/wordings/`:
  - `WordingsService` merges seed keys on start.
  - `WordingsController`.

## Rules

- Access every collection through a `Repository<T>` bound to a DI token. Never touch the JSON files directly from services.
- Write atomically (temp file + rename). Serialize writes per collection.
- Generate ids with `crypto.randomUUID()`.
