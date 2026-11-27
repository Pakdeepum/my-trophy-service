# MyTrophyService (backend)

NestJS monorepo (Nest CLI monorepo mode, one `package.json`, npm) for MyTrophy. Read the root `../CLAUDE.md` first for product decisions and coding rules.

## Layout

| Path | Type | Role | Port |
|---|---|---|---|
| `apps/api-gateway` | HTTP | The only HTTP entry point. REST, upload, download, orchestrates generation. | 4000 |
| `apps/project-service` | TCP | Projects, GPX parsing, wordings. The only owner of `db/`. | 4001 |
| `apps/terrain-service` | TCP | Elevation tiles, land cover, height and class grids, OSM building layers (Overpass). | 4002 |
| `apps/model-service` | TCP | Mesh generation, 3MF and STL export. | 4003 |
| `libs/contracts` | lib | Message-pattern constants, DTOs, enums (`FrameShape`, `TerrainType`, `FrameSizeMm`). | — |
| `libs/common` | lib | Local projection math, `StorageService` for paths under `storage/`. | — |

Ports and hosts are set in `.env`, loaded with `@nestjs/config`.

## Transport rules

- Services talk over TCP (`@nestjs/microservices`), with no broker. Use constants from `libs/contracts`, not string literals.
- Never send large data over TCP. Height grids, class grids and meshes are written to `storage/`, and messages carry only ids and paths.
- All services share the local filesystem for the POC. Later it becomes object storage.
- The gateway applies an RxJS `timeout` to every client call (120 s for generation).

## Folders

**Gitignored:**
- `db/` (`DB_DIR`): JSON collections, one file per collection.
- `storage/` (`STORAGE_DIR`): `buildings`, `gpx`, `grids`, `models`, `routes`, `tile-cache` for uploaded and generated files.

**Committed:**
- `seed/wordings.json` (`WORDINGS_SEED_PATH`): source of wording keys.
- `test/fixtures/`: sample GPX files for tests and manual checks.

Paths in env are resolved from the working directory (`MyTrophyService/`).

**Terrain env:**
- `TERRAIN_TILE_URL`: default is AWS Terrarium.
- `TERRAIN_TILE_TIMEOUT_MS`: default 15000.
- `TERRAIN_TILE_CONCURRENCY`: default 6.

**Buildings env (terrain-service):**
- `OVERPASS_URL`: default `https://overpass-api.de/api/interpreter`.
- `OVERPASS_TIMEOUT_MS`: default 60000. One budget for a whole download, retry included.
- `OVERPASS_MIN_INTERVAL_MS`: default 1000, the shortest time between two request starts.
- `OVERPASS_RETRY_DELAY_MS`: default 2000.
- `BUILDINGS_CACHE_DAYS`: default 30.

**Storage layout:**
- `gpx/<uuid>.gpx`: uploaded GPX files.
- `tile-cache/terrarium/<z>/<x>/<y>.png`: downloaded elevation tiles.
- `grids/<gridId>.json` + `grids/<gridId>.f32`: height grids. The id comes from the grid layout, so the same area reuses the grid.
- `routes/<gpxFileId>.json`: route points for model-service, written once by project-service (`project.exportRoute`) and reused.
- `buildings/osm/<queryId>.json`: parsed OSM buildings of one Overpass query (snapped bbox + perimeter filter). Reused for `BUILDINGS_CACHE_DAYS`; a stale copy is used when a refetch fails.
- `buildings/layers/<layerId>.geojson`: printable building layer for one area, shape, size and OSM fetch (`BuildingLayer`). Immutable. The map and model-service read this same file.
- `models/<modelId>/`: generated files. One `<role>.stl` per part (`body.stl`, `buildings.stl`, `route.stl`), plus `model.3mf` and `parts.zip` (with `ATTRIBUTION.txt`).

**Model files:** `libs/common/src/model-files.ts` holds the path, role/format and download-name rules. Part roles go with `stl`, `model` with `3mf`, and `parts` with `zip`.

**Frame geometry:** `libs/common/src/frame-outline.ts` is the single source of the outline math, shared by project-service (map GeoJSON), the gateway (grid extent) and model-service (mesh). Never duplicate it in the backend.

**Generation limits:** `generationLimits` in `libs/contracts/src/generation.ts`:
- at most 300 cells per side
- at most 64 tiles
- at most 1M triangles
- auto exaggeration capped at 10×
- minimum feature 0.8 mm (two nozzle lines): the gap-fill size and the cap for edge-piece removal, not the route width
- part gap 0.001 mm (`partGapMm`): parts never touch exactly, so they stay disjoint after export rounding

**Route geometry:** `routeGeometry` in the same file (simplify 0.2 mm, embed 0.6 mm, 16 circle segments, 0.1 mm edge overshoot, opening ratio 0.8).

**Buildings:** in the same file.
- `buildingHeights`: default 6 m, 3 m per level, tag values over 1000 m or 200 levels are invalid.
- `buildingLimits`: min width 0.8 mm and area 1 mm² at print scale, simplify 0.05 mm, at most 5000 buildings / 60k vertices, no buildings above 40 km.
- `buildingGeometry`: embed 0.6 mm, roof at least 0.4 mm above the highest ground, at most 20 mm tall.
- `libs/common/src/building-files.ts` holds the layer and cache paths and `buildingLayerPathPattern`.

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
| TERRAIN_UNAVAILABLE | 502 |
| BUILDINGS_UNAVAILABLE | 502 |
| MODEL_FAILED | 500 |
| timeout | 504 |
| connection refused | 503 |
| other upstream error | 502 |

- Every HTTP error body is `{ statusCode, code?, message, details? }`.
- Call TCP services from the gateway with `SendRpc()`, which applies the timeout and the error mapping.

## Database

- JSON files now, PostgreSQL later.
- Access data only through the `Repository<T>` interface: `FindById`, `FindAll(filter)`, `Create`, `Update`, `Delete`.
- `JsonFileRepository<T>` writes atomically (temp file + rename) and serializes writes per collection.
- Repositories bind to DI tokens (`projectRepository` and so on). The PostgreSQL move adds new repository classes and changes only the provider binding.

## Validation

- Use `class-validator` DTOs with `ValidationPipe` at the gateway.
- Rules: at most 4 terrain colors, size in {100, 150, 200}, shape in the 5 allowed shapes, route width 0.4–2.0 mm in 0.1 mm steps.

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
| `npm run build` | Build all 4 apps |
| `npm run typecheck` | `tsc` over apps and libs, including specs |
| `npm run lint` | oxlint (type-aware) |
| `npm test` | Vitest unit tests |
| `npm run format` | Prettier |
| `npm run check:stl -- <file.stl>` | Check an STL with manifold-3d (status, genus, size, triangles) |
| `npm run check:3mf -- <file.3mf>` | Check a 3MF: entries, parent object, colors, each part with manifold-3d, overlap between parts |

Run each `dev:*` script in its own terminal. Check with `curl http://localhost:4000/api/health`.

**Pre-commit check:** `npm run typecheck && npm run lint && npm test`
