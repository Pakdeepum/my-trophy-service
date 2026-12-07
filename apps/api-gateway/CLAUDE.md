# api-gateway

The only HTTP entry point of MyTrophyService. It holds no data. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Responsibilities

- Serve REST under `/api` on port 4000. Enable CORS for the frontend (`http://localhost:3000`).
- Accept GPX upload (multer through `@nestjs/platform-express`). Upload the file to R2 and register it (`GatewayFilesService`), then call project-service.
- Validate input with `class-validator` DTOs and `ValidationPipe`.
- Orchestrate model generation: project-service, then terrain-service, then model-service, then project-service again.
- Stream generated files (3MF, STL, ZIP) from `storage/`.

## REST endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/projects` | Multipart `gpx` file plus `name`. Returns the project and a route summary. |
| GET | `/api/projects` | List projects. |
| GET | `/api/projects/:id` | Project, including the `frameOutline` GeoJSON. |
| GET | `/api/projects/:id/route` | Route as a GeoJSON LineString. |
| GET | `/api/projects/:id/buildings` | Printable OSM buildings of the project area (`application/geo+json`). |
| PATCH | `/api/projects/:id` | Update area, frame, terrain, route, buildings, roads, print (nozzle), colors and the nameplate text. |
| GET | `/api/filaments` | The filament catalog, including filaments that are no longer sold. |
| POST | `/api/projects/:id/models` | Generate synchronously. Returns the model record. |
| GET | `/api/projects/:id/models/progress` | Checklist of the running generation (`running: false` when none runs). |
| GET | `/api/projects/:id/models` | List models of a project. |
| GET | `/api/models/:id/files/:role.:ext` | Stream one file (`scene.glb` and the ZIP with the nameplate are built at download). |
| GET | `/api/projects/:id/plate/:fileName` | A nameplate file of the project's current text (`plate.3mf`, `plate.stl`, `plate-board.stl`, `plate-text.stl`). |
| GET | `/api/wordings` | All wording keys (`{ key: { th, en } }`). |
| GET | `/api/landmark-models` | Landmark models, newest first. |
| POST | `/api/landmark-models` | Multipart `stl` file plus `name`, `wikidata`, `osmId`, `lon`, `lat`, `rotationDeg`. |
| GET | `/api/landmark-models/:id` | One landmark model. |
| GET | `/api/landmark-models/:id/file` | Its STL (`model/stl`). |
| PATCH | `/api/landmark-models/:id` | Multipart fields, optional new `stl`. |
| DELETE | `/api/landmark-models/:id` | The record and its file. |
| GET | `/api/landmark-models/places?q=&lang=` | Wikidata places for a name or QID. |
| GET | `/api/landmark-models/buildings?lon=&lat=` | OSM buildings near a point (`application/geo+json`). |
| GET | `/api/health` | Ping every TCP service. |

## Implemented (P1)

The following endpoints exist; the rest come in later phases:
- `POST /api/projects`, `GET /api/projects`, `GET /api/projects/:id`, `GET /api/projects/:id/route`
- `GET /api/wordings`
- `GET /api/health`

**Upload rules:**
- Field `gpx`, at most 20 MB. Multer returns 413 for larger files.
- `GpxFileValidator` checks for a `.gpx` extension, an XML-like or octet-stream mime type, and `<gpx` in the first 4 KB.
- `defParamCharset: 'utf8'` keeps Thai file names intact.

**Upload flow (R2 since step 5b):**
- The gateway picks the new project's id, uploads the file to R2 as `GPX` (`Model/Current/<projectId>/<uuid>.gpx`, `application/gpx+xml`) and registers it with its SHA-256 (`GatewayFilesService.Upload`: `file.resolveKey`, `PutObject`, `file.register`; file-service checks the 20 MB limit). It then sends `{ projectId, fileId, name }` to project-service.
- On failure it deletes the upload through file-service. The exception is a timeout, because project-service may still finish.

**`files/gateway-files.service.ts` (`GatewayFilesService`):** `ResolveKey`, `Upload` (deletes the object again when the register step fails), `Remove` (logs a failure only), `Stream` (R2 object as a `StreamableFile`; a missing object is 404 before any headers), and R2 failures as 503 `STORAGE_UNAVAILABLE`. Used by the GPX upload, the landmark models and the nameplate downloads.

**Validation:** `:id` must be a UUID v4 (`ParseUUIDPipe`).

## Implemented (nameplate N4)

- PATCH accepts `plate.lines` (`UpdatePlateDto`: an array of at most 2 strings, each at most 200 characters) and `colors.filaments.plate` / `colors.filaments.plateText`. project-service checks the characters and the limits of the shape and size.
- `INVALID_PLATE_TEXT` maps to 400 (`details.reason`: `tooManyLines`, `badCharacter`, `tooLong`).

## Implemented (nameplate N5, downloads)

- `GET /api/models/:id/files/:fileName` also takes `base.3mf`, `piece.stl` and `scene.glb` (`model/gltf-binary`).
- Download names (model and nameplate files): `mytrophy-<project name>` (`DownloadStem`: no spaces, no `\ / : * ? " < > |` or control characters, at most 150 UTF-8 bytes, Thai kept; `mytrophy-<id8>` when nothing is left) plus the suffix (`.3mf`, `-stl.zip`, `-base.3mf`, `-piece.stl`, `.glb`, `-plate.3mf`, …). `AttachmentDisposition` writes `filename*=UTF-8''…` and an ASCII `filename` with the id stem. Every model file download reads the project for its name.
- A model whose record lists `base.3mf` (generated from N5 on):
  - `parts.zip`: `model.bundle` (`kind: 'zip'`) for every model: the entries take the project name, and the nameplate STLs are added when the project's text fits the model's shape and size (`PlateSpecOf`, `plates/plate-spec.ts`, models with `base.3mf` only).
  - `scene.glb`: `model.bundle` (`kind: 'glb'`) with the parts (name from the record, else the member roles), the base facts and the project's current base filament, and the nameplate when it fits. Not in the record. 404 for older models.
- `GET /api/projects/:id/plate/:fileName` (`plates/plates.controller.ts`, `PlatesGatewayService`): `ParsePlateFileName`, then the project, then `model.buildPlate` with the project's frame, text and plate filaments. 404 for an unknown name, no text, or text that no longer fits. Since step 5b the files are in R2: the returned key must be a nameplate key of the project (`IsProjectPlateKey`, `Model/Current/<projectId>/plate/<key>-<file>`, else 502) and is streamed from R2. Download names `mytrophy-<project name>-plate.3mf` and so on.
- Both RPCs use `rpcTimeouts.bundle` (120 s). Streamed paths must stay inside `models/<id>/` (`StreamStored`).

## Implemented (step 5c: model files in R2)

- Downloads: `StreamStored` checks that the key is a file of the model (`IsModelFileKey`: `Model/Current/` or `Model/History/`, the project and model ids) and streams it from R2 (`GatewayFilesService.Stream`). The bundle payload carries the model's `files`; the built ZIP and GLB sit in the model's folder.
- An `expired` model answers 410 `MODEL_EXPIRED` for every file (also `rpc-error-mapper`: `MODEL_EXPIRED` is 410).
- Generation: model-service puts and registers the files; when the save fails (not on a timeout) the gateway deletes each one by `fileId` through file-service (was `RemoveDir(models/<id>)`).

## Implemented (D7.1, landmark models)

- `landmark-models/landmark-models.controller.ts` + `landmark-models-gateway.service.ts`. Static routes (`places`, `buildings`) come before `:id`; `:id` is a UUID v4.
- Upload: field `stl`, at most 30 MB (multer 413), `StlFileValidator` (non-empty, `.stl`; any mime type). Text fields in `LandmarkModelFieldsDto` (all optional; project-service checks that a new model has all of them). An empty `wikidata` is null; an empty `osmId` is null (a model placed on a point); `lon` and `lat` become the point only together.
- Flow (create, and update with a file): upload to R2 (`Base/landmark-models/<uuid>.stl`, `GatewayFilesService.Upload`, step 5a), `model.inspectLandmark` (30 s), then `landmarkModel.create` / `.update` with the file facts. The saved file is removed when the check or the store step fails, except on a store timeout. project-service removes the old file of an update.
- `places`: `terrain.searchPlaces` (`rpcTimeouts.placeSearch`, 30 s: the Wikidata budget plus a wait behind a sitelink download); `lang` defaults to `th`.
- `buildings`: `terrain.buildingsNear` (75 s), the path must match `nearbyBuildingsPathPattern` (else 502), then the file is streamed.

## Implemented (D5, building modes)

- PATCH accepts `buildings.mode` (`landmarks` or `cityBlocks`, `IsIn(buildingModes)`).
- `BuildingsGatewayService.RequestLayer` (map and generation) exports the route file first (`project.exportRoute`, written once per upload), then calls `terrain.buildBuildings` with the area, `mode`, `nozzleMm` (`project.print`), `withRoads` (the roads toggle), `route`, `routeWidthMm` and `landmarkModels` (from the project view, D7.2). Both calls share the timeout.
- PATCH accepts `print.nozzleMm` (0.4 or 0.2, `UpdatePrintDto`, `IsIn(nozzleSizesMm)`).

## Implemented (generation checklist)

**`GET /api/projects/:id/models/progress`:** returns `GenerationProgress` (`{ running, steps: [{ name, status }] }`). The frontend polls it every second while its POST is pending. The POST stays synchronous.
- State lives in the `running` map of `ModelsGatewayService` (in memory, keyed by project), next to the shared task. When the run ends the entry is removed, so the answer is `{ running: false, steps: [] }`.
- `GenerationRun` (`models/generation-progress.ts`): `SetSteps(project)` picks the rows after the project read; until then `steps` is empty. Each service call is wrapped as `timer.Measure(call, run.Track(call, work))`, so the step timer and the checklist use the same names.
- Rows (`generationSteps`): `map` (grid + route), `buildings` (only while on), `roadsAndWater` (roads + waterways, roads on) or `water` (waterways, roads off), `file` (model + save). The rows of a feature that is off are not sent.
- Row status: `failed` when a call failed, `done` when all its calls are done, `running` when any has started (`file` stays running between the mesh and the save), else `pending`.
- Only gateway-level steps: the work inside model-service is all in `file`.

## Implemented (P6, base)

**Generation:** the save payload adds `base: generated.base`. Downloads accept `base.stl` (download name `mytrophy-<id8>-base.stl`); the UI offers it only inside the 3MF and the ZIP.

## Implemented (P5, colors and roads)

**`GET /api/filaments`:** `filament.findAll` on project-service.

**PATCH:**
- `colors.material` (`pla` or `petg`), `colors.filaments.<slot>` (a filament id per color slot: the 6 terrain types, `route`, `buildings`, `roads`, `base`), `colors.maxColors` (4 or 7).
- `roads.enabled` (boolean).
- project-service checks the ids against the catalog and the color limit (`INVALID_PAYLOAD`, `TOO_MANY_COLORS`).

**Generation:** `terrain.buildGrid` always gets `withLandCover: true`: water is always its own recessed region, so every model needs the class grid. While `project.roads.enabled`, `terrain.buildRoads` runs in parallel with the grid, the route file and the buildings, with `withBuildings: project.buildings.enabled` (with buildings on, the roads come from the same Overpass answer). Its ref goes into `model.generate` as `roads` (null when off), plus `project.roads` and `project.palette`. The roads call gets the time left before the generation deadline (120 s then, 300 s now).

**Waterways (D3):** every generation also calls `terrain.buildWaterways` in the same `Promise.all`, with `withBuildings` and `withRoads` from the project. terrain-service reads the waterways and water areas from the Overpass query the buildings or roads already use, so a generation makes at most one Overpass request. The ref goes into `model.generate` as `waterways` (always set). `WATERWAYS_UNAVAILABLE` maps to 502.

**Errors:** `TOO_MANY_COLORS` is 400. `LANDCOVER_UNAVAILABLE` and `ROADS_UNAVAILABLE` are 502.

## Implemented (P4.5, buildings)

**`GET /api/projects/:id/buildings`:** project, then `terrain.buildBuildings` (75 s timeout, `rpcTimeouts.buildings`), then the layer file is streamed from storage. The path must match `buildingLayerPathPattern` (else 502), and a missing file is 404. The frontend calls it only while buildings are on. The first call for an area can take 30–45 s (Overpass queue).

**Generation:** while `project.buildings.enabled`, `terrain.buildBuildings` runs in parallel with the grid and the route file. Its ref goes into `model.generate` as `buildings` (null when off), plus `project.buildings`.

**PATCH:** `buildings.enabled` (boolean). The building filament is set with `colors.filaments.buildings` (P5).

## Implemented (P4)

**Generation:** `terrain.buildGrid` and `project.exportRoute` run in parallel. The generate payload adds the route file reference plus `project.route` and `project.colors`. The save payload adds `parts`.

**Downloads:** `GET /api/models/:id/files/:fileName` accepts `<part>.stl`, `base.stl` (P6), `model.3mf` and `parts.zip`.
- `ParseModelFileName` checks the name. The file must be listed in the model record.
- Content types come from `modelFileContentTypes` (`model/stl`, `model/3mf`, `application/zip`).
- Download names come from `ModelDownloadName`: `mytrophy-<id8>.3mf`, `mytrophy-<id8>-stl.zip`, `mytrophy-<id8>-<role>.stl`.

## Implemented (P3)

**`PATCH /api/projects/:id`:**
- Body is `UpdateProjectDto`, with nested class-validator DTOs.
- Allowed fields: `frame.shape`, `frame.sizeMm` (100/150/200), `area.paddingPct` (integer 0–100), `terrain.exaggerationMode`, `terrain.exaggeration` (0.5–20), `route.widthMm` (0.4–2.0, one decimal), `buildings.enabled` (boolean). `route.heightMm` is stripped.

**Validation errors:** the global `ValidationPipe` uses `CreateValidationException`. It returns 400 with `code: INVALID_PAYLOAD` and messages flattened as `path: reason`.

**Generation:** the grid size comes from `FrameExtentMeters(shape, sizeMeters)`, so the grid is not square for the pentagon, hexagon and ellipse.

## Implemented (P2)

**Endpoints:**
- `POST /api/projects/:id/models`
- `GET /api/projects/:id/models`
- `GET /api/models/:id/files/:fileName`, for example `body.stl`. It is a single `:fileName` parameter, not `:role.:ext`.

**`ModelsGatewayService.Generate`:**
- Steps: project, then `PlanGridResolution`, then `terrain.buildGrid`, then `model.generate`, then `model.save`.
- All steps share one deadline (`rpcTimeouts.generate`): 120 s at first, 300 s since a dense city at 200 mm (Bangkok 9.6 km) took about a minute of mesh work plus a first Overpass download.
- Concurrent requests for the same project share one run.
- If the save fails (not on a timeout), it removes `models/<id>`.

**File download:**
- Checks the file name, then `Stat` (a missing file gets 404 before any headers are sent).
- Streams the file with `StreamableFile` (`model/stl`, attachment).

## Rules

- Use `ClientProxy` with message-pattern constants from `libs/contracts`. Call through `SendRpc()`.
- Apply an RxJS `timeout` to every call (300 s for generation).
- `TOO_MANY_TRIANGLES` (a model over 2M triangles) maps to 422.
- Pass only ids and paths between services. Never pass grids or meshes.
