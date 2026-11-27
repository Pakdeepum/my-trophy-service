# terrain-service

TCP microservice (port 4002). Builds the height grid and the land-cover class grid for an area, and the printable OSM building layer. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message patterns

- `terrain.buildGrid { centerLat, centerLon, widthMeters, heightMeters, cellMeters, withLandCover }`
  - Returns `BuildGridResult`: `gridId`, `cols`, `rows`, `cellMeters`, `originX`, `originY`, `headerPath`, `heightPath`, `classPath`, `stats`, `cached`.
  - `withLandCover` must be `false` until P5.
- `terrain.buildBuildings { centerLat, centerLon, sizeMeters, shape, sizeMm }`
  - Returns `BuildingLayerRef`: `layerId`, `path` (`buildings/layers/<layerId>.geojson`), `count`, `cached`, `skippedReason`.
  - Never returns the features over TCP. The gateway streams the file.
  - `sizeMeters` above 40 km: no Overpass request, an empty layer with `skippedReason: 'areaTooLarge'`.

## Buildings (OSM via Overpass)

Code in `src/buildings/`:
- `overpass-query.ts`: the query for building ways and building multipolygon relations (`building=no` and `building=roof` left out), with `out geom`.
  - The bbox is the outline bbox snapped outward to 0.0025° (about 275 m), so small padding changes reuse the cache.
  - A server-side `length()` filter on ways: pi × minimum width on the ground × 0.9, rounded down to a bucket {0, 10, 20, 40, 80, 160, 320, 640, 1280} m. A footprint whose hull is `w` wide has a perimeter of at least pi × w, so no printable building is dropped.
  - `queryId` is a hash of the bbox and the bucket.
- `overpass-client.service.ts`: fetch with fair use.
  - One request at a time per process, at least `OVERPASS_MIN_INTERVAL_MS` between starts, one shared download per query.
  - `OVERPASS_TIMEOUT_MS` (60 s) is one budget for the whole download; the retry gets what is left.
  - One retry for HTTP 429/502/503/504 and network errors. A timeout is not retried. `Retry-After` over 5 s means no retry. The public server answers 502 when its queue is full.
  - HTTP 200 with a `remark` saying runtime error, timed out or out of memory is a failure and is never cached (Overpass sends partial data then).
  - Answers over 64 MB fail. Errors raise `BUILDINGS_UNAVAILABLE`.
  - Disk cache `buildings/osm/<queryId>.json` for `BUILDINGS_CACHE_DAYS`; a stale copy is used when a refetch fails.
- `osm-parser.ts`: closed ways become polygons. Relation rings are joined from their member ways; each outer ring is its own building with the inner rings that start inside it. Outer rings counter-clockwise, holes clockwise. A way that is also an outer of a parsed relation is skipped.
- `osm-height.ts`: `height` (m, ft, feet + inches, decimal comma, first of a `;` list), else `building:levels` × 3 m, else 6 m.
- `footprint-geometry.ts`: ring area, orientation, Sutherland–Hodgman clip to the convex outline, convex hull, hull minimum width.
- `building-layer.ts`: the printable layer. Simplify (0.05 mm at print scale), project to local meters, clip to the outline from `frame-outline.ts`, drop footprints under 0.8 mm wide or 1 mm² (fill such holes), keep the largest 5000 / 60k vertices, back to lon/lat (7 decimals). `layerId` hashes the area, the OSM fetch and the limits.
- `buildings.service.ts`: validation, cache reuse, one shared build per `layerId`.

Grids are written to `storage/grids`. Never return grid data over TCP.

## Grid format (P2)

- `grids/<gridId>.f32`: float32 little-endian heights in meters, row-major.
  - Row 0 is south and col 0 is west.
  - Node (col, row) sits at local meters `(originX + col*cellMeters, originY + row*cellMeters)` around the center.
- `grids/<gridId>.json`: `TerrainGridHeader`.
  - Written after the `.f32` file, so a header means the grid is complete.
  - A complete grid is reused (`cached: true`).
- `gridId` is a hash of the layout and tile zoom.

## Code layout

- `tiles/tile-math.ts`: Web Mercator math.
  - `ChooseTileZoom` picks the smallest zoom where a pixel is no larger than a cell (max 15).
- `tiles/terrarium.ts`: decodes Terrarium PNGs with pngjs, typed by `types/pngjs.d.ts`.
- `tiles/tile-source.service.ts`: disk cache, download with timeout and one retry, sharing of in-progress downloads. Errors raise `TERRAIN_UNAVAILABLE`.
- `grid/grid-spec.ts`: payload validation, grid layout and grid id.
- `grid/resample.ts`: mosaic, bilinear resample to the local grid, sea-level clamp.
- `grid/grid-builder.service.ts`: orchestration with the tile concurrency limit.

## Elevation (AWS Terrain Tiles, Terrarium PNG)

- Fetch tiles with built-in `fetch` and decode them with `pngjs`.
- Height in meters: `(R * 256 + G + B / 256) - 32768`.
- Cache tiles on disk in `storage/tile-cache`.
- Pick the zoom so one tile pixel is no larger than one grid cell in meters.
- Resample from Web Mercator into a local metric grid (equirectangular around the area center).
- Oceans contain bathymetry. In P2, heights below 0 are clamped to 0. P5 refines this with the WorldCover water mask.

## Land cover (ESA WorldCover 10 m)

- Read the COG from the public S3 bucket `esa-worldcover` with `geotiff` (HTTP range requests). Cache the results.
- Map WorldCover classes to `TerrainType`:
  - 80 → `water`
  - 70 → `snow`
  - 10, 20, 30, 40, 90, 95, 100 → `vegetation`
  - everything else → `terrain`
  - This mapping is a default and can be adjusted.
- Cleanup: a majority filter removes specks smaller than about 1 mm² at print scale. Flatten water cells to one level.

## Attribution

- Terrain Tiles sources (see the AWS Terrain Tiles attribution doc).
- ESA WorldCover, CC-BY 4.0.
- OpenStreetMap buildings, ODbL. Every building layer carries `meta.attribution`.
