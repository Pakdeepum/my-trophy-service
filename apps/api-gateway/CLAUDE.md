# api-gateway

The only HTTP entry point of MyTrophyService. It holds no data. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Responsibilities

- Serve REST under `/api` on port 4000. Enable CORS for the frontend (`http://localhost:3000`).
- Accept GPX upload (multer through `@nestjs/platform-express`). Hand the file to `StorageService`, then call project-service.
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
| PATCH | `/api/projects/:id` | Update area, frame, terrain, route and colors. |
| POST | `/api/projects/:id/models` | Generate synchronously. Returns the model record. |
| GET | `/api/projects/:id/models` | List models of a project. |
| GET | `/api/models/:id/files/:role.:ext` | Stream one file. |
| GET | `/api/wordings` | All wording keys (`{ key: { th, en } }`). |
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

**Upload flow:**
- The gateway saves the file to `storage/gpx`, then sends only the path to project-service.
- On failure it deletes the saved file. The exception is a timeout, because project-service may still finish.

**Validation:** `:id` must be a UUID v4 (`ParseUUIDPipe`).

## Implemented (P4)

**Generation:** `terrain.buildGrid` and `project.exportRoute` run in parallel. The generate payload adds the route file reference plus `project.route` and `project.colors`. The save payload adds `parts`.

**Downloads:** `GET /api/models/:id/files/:fileName` accepts `<part>.stl`, `model.3mf` and `parts.zip`.
- `ParseModelFileName` checks the name. The file must be listed in the model record.
- Content types come from `modelFileContentTypes` (`model/stl`, `model/3mf`, `application/zip`).
- Download names come from `ModelDownloadName`: `mytrophy-<id8>.3mf`, `mytrophy-<id8>-stl.zip`, `mytrophy-<id8>-<role>.stl`.

## Implemented (P3)

**`PATCH /api/projects/:id`:**
- Body is `UpdateProjectDto`, with nested class-validator DTOs.
- Allowed fields: `frame.shape`, `frame.sizeMm` (100/150/200), `area.paddingPct` (integer 0–100), `terrain.exaggerationMode`, `terrain.exaggeration` (0.5–20), `route.widthMm` (0.4–2.0, one decimal). `route.heightMm` is stripped.

**Validation errors:** the global `ValidationPipe` uses `CreateValidationException`. It returns 400 with `code: INVALID_PAYLOAD` and messages flattened as `path: reason`.

**Generation:** the grid size comes from `FrameExtentMeters(shape, sizeMeters)`, so the grid is not square for the pentagon, hexagon and ellipse.

## Implemented (P2)

**Endpoints:**
- `POST /api/projects/:id/models`
- `GET /api/projects/:id/models`
- `GET /api/models/:id/files/:fileName`, for example `body.stl`. It is a single `:fileName` parameter, not `:role.:ext`.

**`ModelsGatewayService.Generate`:**
- Steps: project, then `PlanGridResolution`, then `terrain.buildGrid`, then `model.generate`, then `model.save`.
- All steps share one 120 s deadline.
- Concurrent requests for the same project share one run.
- If the save fails (not on a timeout), it removes `models/<id>`.

**File download:**
- Checks the file name, then `Stat` (a missing file gets 404 before any headers are sent).
- Streams the file with `StreamableFile` (`model/stl`, attachment).

## Rules

- Use `ClientProxy` with message-pattern constants from `libs/contracts`. Call through `SendRpc()`.
- Apply an RxJS `timeout` to every call (120 s for generation).
- Pass only ids and paths between services. Never pass grids or meshes.
