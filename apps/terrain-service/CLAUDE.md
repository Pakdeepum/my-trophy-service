# terrain-service

TCP microservice (port 4002). Builds the height grid and the land-cover class grid for an area, and the printable OSM building, road and waterway layers. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message patterns

- `terrain.buildGrid { centerLat, centerLon, widthMeters, heightMeters, cellMeters, withLandCover }`
  - Returns `BuildGridResult`: `gridId`, `cols`, `rows`, `cellMeters`, `originX`, `originY`, `headerPath`, `heightPath`, `classPath`, `stats`, `cached`.
  - With `withLandCover`, the class grid is built (or reused) in parallel with the heights and `classPath` is `grids/<gridId>.lc1.u8`; otherwise `classPath` is null. The gateway always asks for it (water is always its own region).
- `terrain.buildBuildings { centerLat, centerLon, sizeMeters, shape, sizeMm }`
  - Returns `BuildingLayerRef`: `layerId`, `path` (`buildings/layers/<layerId>.geojson`), `count`, `cached`, `skippedReason`.
  - Never returns the features over TCP. The gateway streams the file.
  - `sizeMeters` above 40 km: no Overpass request, an empty layer with `skippedReason: 'areaTooLarge'`.
- `terrain.buildRoads { centerLat, centerLon, sizeMeters, shape, sizeMm, withBuildings }`
  - Returns `RoadLayerRef`: `layerId`, `path` (`roads/layers/<layerId>.geojson`), `count`, `cached`.
  - Never returns the features over TCP. Only model-service reads the file.
  - With `withBuildings` and an area of 40 km or less, the roads come from the buildings query (the map has usually loaded it already). Otherwise a roads-only query is used.
- `terrain.buildWaterways { centerLat, centerLon, sizeMeters, shape, sizeMm, withBuildings, withRoads }`
  - Returns `WaterwayLayerRef`: `layerId`, `path` (`waterways/layers/<layerId>.geojson`), `count`, `cached`.
  - Never returns the features over TCP. Only model-service reads the file.
  - Query choice (`WaterwaysQueryFor`), so a generation makes one request: the buildings query (buildings on and 40 km or less), else the roads-only query (roads on), else a waterways-only query (`BuildWaterwaysOverpassQuery`, cached in `waterways/osm`).
  - No class for the area (`WaterwayClassesFor` empty, above 400 m/mm): no request, an empty layer.
  - Overpass failure: `WATERWAYS_UNAVAILABLE`.

## Buildings and roads (OSM via Overpass)

Code in `src/buildings/`:
- `overpass-query.ts`: Overpass QL with `out geom`.
  - Buildings query (`BuildOverpassQuery`): building ways and building multipolygon relations (`building=no` and `building=roof` left out), plus the roads and waterways of the area's classes, so they need no second request. Cached in `buildings/osm`.
  - Roads-only query (`BuildRoadsOverpassQuery`): `highway` ways of the road classes, no `_link` roads, plus the waterways. Cached in `roads/osm`.
  - Water-only query (`BuildWaterwaysOverpassQuery`): waterways and water areas only. Cached in `waterways/osm`.
  - Roads and waterways in a tunnel or culvert (`tunnel=yes|culvert`) are left out on the server.
  - Waterway classes (`WaterwayClassesFor`): `river` up to 400 m/mm, `canal` and `stream` up to 100 m/mm (`waterwayLimits.maxMetersPerMm`). Streams are asked for only with a `name` (`["name"]`); ditches and drains never.
  - Water areas (`WaterAreaTypesFor`): `natural=water` ways and multipolygon relations with `water=moat|river|canal|lake`, up to 400 m/mm. `WaterAskFor` returns both lists (`WaterAsk`).
  - Road classes (`RoadClassesFor`): only motorway, trunk and primary above 40 km; all 7 classes at 50 m/mm or less (`IncludesMinorRoads`: 5 / 7.5 / 10 km at 100 / 150 / 200 mm); otherwise the 5 major classes. The classes are in the query id, so a small area refetches once.
  - The bbox is the outline bbox snapped outward to 0.0025° (about 275 m), so small padding changes reuse the cache.
  - A server-side `length()` filter on building ways: pi × minimum width on the ground × 0.9, rounded down to a bucket {0, 10, 20, 40, 80, 160, 320, 640, 1280} m. A footprint whose hull is `w` wide has a perimeter of at least pi × w, so no printable building is dropped.
  - `queryId` is a hash of the query version (4), the bbox, the bucket (null for roads-only and water-only), the road classes, the waterway classes and the water area types.
- `overpass-client.service.ts` (`GetOsm`): fetch with fair use.
  - One request at a time per process, at least `OVERPASS_MIN_INTERVAL_MS` between starts. Parallel calls for one query (the buildings and the roads of one area) share one download.
  - `OVERPASS_TIMEOUT_MS` (60 s) is one budget for the whole download; the retry gets what is left.
  - One retry for HTTP 429/502/503/504 and network errors. A timeout is not retried. `Retry-After` over 5 s means no retry. The public server answers 502 when its queue is full.
  - HTTP 200 with a `remark` saying runtime error, timed out or out of memory is a failure and is never cached (Overpass sends partial data then).
  - Answers over 64 MB fail. Errors throw `OverpassUnavailableError`; the buildings service maps it to `BUILDINGS_UNAVAILABLE`, the roads service to `ROADS_UNAVAILABLE`, the waterways service to `WATERWAYS_UNAVAILABLE`.
  - The cache is `StoredOsmData` version 4 (`waterwayClasses`, `waterways`, `waterAreaTypes`, `waterAreas`); older files count as a miss (refetched once).
  - Disk cache at the query's `cachePath` for `BUILDINGS_CACHE_DAYS`; a stale copy is used when a refetch fails.
- `osm-parser.ts`: `ParsePolygons` turns closed ways and multipolygon relations into polygons, for buildings and water areas alike. Relation rings are joined from their member ways; each outer ring is its own polygon with the inner rings that start inside it. Outer rings counter-clockwise, holes clockwise. A way that is also an outer of a parsed relation is skipped. `ParseOverpassWaterAreas` keeps `natural=water` of the asked `water` types. `ParseOverpassRoads` keeps `highway` ways of the asked classes, drops tunnels and culverts, and sets `bridge` for any `bridge` value but `no`. `ParseOverpassWaterways` keeps `waterway` ways of the asked classes (no culverts, streams only with a `name`). Each building keeps a subset of its tags (`buildingTagKeys`: name, wikidata, wikipedia, historic, tourism, amenity, building, man_made, shop, leisure) for the landmarks mode.
- `osm-height.ts`: `height` (m, ft, feet + inches, decimal comma, first of a `;` list), else `building:levels` × 3 m, else 6 m.
- `footprint-geometry.ts`: ring area, orientation, Sutherland–Hodgman clip to the convex outline, convex hull, hull minimum width.
- `building-layer.ts`: the printable layer. Simplify (0.05 mm at print scale), project to local meters, clip to the outline from `frame-outline.ts`, drop footprints under 0.8 mm wide or 1 mm² (fill such holes), keep the largest 5000 / 60k vertices, back to lon/lat (7 decimals). `layerId` hashes the area, the OSM fetch and the limits.
- `buildings.service.ts`: validation, cache reuse, one shared build per `layerId`.

Code in `src/roads/`:
- `road-geometry.ts`: polyline length, clip of a polyline to the convex outline (a road that leaves and enters again gives several pieces).
- `road-layer.ts`:
  - `SelectRoadPieces`: keep the asked classes, simplify (0.2 mm at print scale), project to local meters, clip to the outline, drop pieces under 2 mm, then the density guard, then keep the most important class first (then the longest) up to 100k vertices.
  - Density guard: when the minor pieces (length × width) would cover more than 25 % of the outline (`minorCoverage`), all of them are dropped (`minorRoads: 'tooDense'`). Without minor classes asked for, `minorRoads` is `tooCoarse`; else `included`.
  - `BuildRoadLayer`: the pieces back to lon/lat (7 decimals), layer version 3 (each feature has `bridge`). `layerId` hashes the version, the area, the OSM fetch, the classes and the limits.
- `roads.service.ts`: validation, the query choice (`RoadsQueryFor`), cache reuse, one shared build per `layerId`.

Code in `src/waterways/`:
- `waterway-layer.ts`: layer version 2. Without OSM data the layer is empty (`fetchedAt` null).
  - Lines: keep the asked classes, simplify (0.2 mm at print scale), project to local meters, clip to the outline (`ClipPolylineToConvex`), drop pieces under 2 mm, keep rivers first (then the longest) up to 50k vertices.
  - Areas: keep the asked types, simplify each ring (0.05 mm), project, clip to the outline (`ClipRingToConvex`), fill islands under 2 mm², drop areas under 2 mm², keep the largest first up to 50k vertices.
  - Back to lon/lat (7 decimals): LineString features first, then Polygon features.
- `waterways.service.ts`: validation, the query choice (`WaterwaysQueryFor`), cache reuse, one shared build per `layerId`.

Grids are written to `storage/grids`. Never return grid data over TCP.

**manifold-3d (D4):** the module registers `ManifoldService` from `@app/common`, so the WASM module loads at start. The building layer will cut its footprints with the same 2D code the model uses (`BuildRouteFootprint`, `BuildLineFootprint`, `DecomposeSection`) from D5 on.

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
- Oceans contain bathymetry. Heights below 0 are clamped to 0. Sea cells read as no data in WorldCover; model-service turns no data at height 0 or below into water.

## Land cover (ESA WorldCover 10 m v200)

Code in `src/landcover/`:
- `worldcover-tiles.ts`: tile layout (3° × 3° COG tiles in EPSG:4326, named by the south-west corner, for example `N18E099`, 36000 px wide with overviews). `ChooseWorldCoverLevel` picks the overview level for the cell size and 2–4 samples per cell side.
- `worldcover-source.service.ts`: reads 1024 px blocks with `geotiff` (HTTP range requests on the public S3 COGs).
  - Disk cache `tile-cache/worldcover/v200/<tile>/<width>/<bx>_<by>.bin` (deflated). A tile that does not exist (HTTP 404, open ocean) gets a `<tile>.missing` marker and reads as no data.
  - Opened files stay in memory, and parallel requests for one block share one read.
  - All reads of one grid share one `WORLDCOVER_TIMEOUT_MS` budget. Errors raise `LANDCOVER_UNAVAILABLE`.
- `class-resample.ts` (`ResampleClasses`): each node takes the most common terrain type among its s × s samples. Ties go to the higher priority type (`terrainTypePriority`); no data loses every tie and wins only when every sample is no data.
- An area that needs more than 64 blocks is rejected with `INVALID_PAYLOAD`.
- Class mapping (`worldCoverTypeByClass` in `libs/contracts`): 10, 95 → `forest`; 20, 30, 40, 90, 100 → `green`; 50 → `urban`; 70 → `snow`; 80 → `water`; 60 and any other class → `terrain`; 0 → no data (255 in the class grid).
- The class grid is written as `grids/<gridId>.lc1.u8` (atomic write). A file of the right size is complete and reused.
- Cleanup (small patches, narrow strips) and water flattening happen in model-service, because they depend on the filaments.

## Attribution

- Terrain Tiles sources (see the AWS Terrain Tiles attribution doc).
- ESA WorldCover, CC-BY 4.0.
- OpenStreetMap buildings, roads and waterways, ODbL. Every building, road and waterway layer carries `meta.attribution`.
