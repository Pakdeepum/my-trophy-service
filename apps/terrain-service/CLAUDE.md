# terrain-service

TCP microservice (port 4002). Builds the height grid and the land-cover class grid for an area. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message pattern

- `terrain.buildGrid { centerLat, centerLon, widthMeters, heightMeters, cellMeters, withLandCover }`
  - Returns `BuildGridResult`: `gridId`, `cols`, `rows`, `cellMeters`, `originX`, `originY`, `headerPath`, `heightPath`, `classPath`, `stats`, `cached`.
  - `withLandCover` must be `false` until P5.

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
