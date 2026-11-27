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
  - `changes` may hold `frame.shape`, `frame.sizeMm`, `area.paddingPct`, `terrain.exaggerationMode` and `terrain.exaggeration`.
  - Validated by `ValidateProjectChanges`.
  - The area is fitted again from the GPX bbox (`FitFrameArea`) when the shape or padding changes.
  - Updates to one project run one at a time (`RunSerialized`).
- `model.save`, `model.findByProject`, `model.findById`
- `wording.findAll`

## Collections (`db/*.json`)

- **`projects.json`**:
  `{ id, name, gpxFileId, area{ centerLat, centerLon, sizeMeters, paddingPct }, frame{ shape, sizeMm }, terrain{ exaggerationMode, exaggeration, targetReliefMm, minThicknessMm, cellMm }, route{ widthMm, heightMm }, colors{ baseColor, routeColor, terrainColors{ terrain, water?, snow?, vegetation? } }, createdAt, updatedAt }`
  - `shape` is one of: `pentagon`, `square`, `hexagon`, `circle`, `ellipse`.
  - `sizeMm` is one of: `50`, `100`, `150`.
  - `exaggerationMode` is `auto` or `manual`.
  - A terrain type without its own color falls back to `terrain`.
- **`gpx-files.json`**: `{ id, projectId, originalName, storedPath, bytes, source, segmentCount, pointCount, skippedPoints, distanceMeters, bbox, routePath, uploadedAt }`
  - `source` is `track` (trk/trkseg/trkpt) or `route` (rte/rtept fallback).
  - `bbox` is `[minLon, minLat, maxLon, maxLat]`. Coordinates are `[lon, lat]`.
  - `routePath` is simplified for display: Douglas–Peucker at 2 m, coarsened until it has at most 5000 points, with all segments joined. Distance and bbox use every valid point. The original GPX stays in `storage/gpx`.
- **`models.json`**: `{ id, projectId, configHash, files[{ role, format, path, bytes }], triangleCount, stats, status, error?, createdAt }`
  - `stats`: `{ sizeMm, cellMm, exaggeration, reliefMm, heightMm, minElevationM, maxElevationM, elapsedMs }`.
  - File paths must be `models/<id>/<role>.<format>`.
  - Only successful generations are saved (P2).
  - `role` is `body`, `route` or a terrain type.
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
