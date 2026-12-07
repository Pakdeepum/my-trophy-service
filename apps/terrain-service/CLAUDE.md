# terrain-service

TCP microservice (port 4002). Builds the height grid and the land-cover class grid for an area, and the printable OSM building, road and waterway layers. Read `../../CLAUDE.md` and the root `CLAUDE.md` first.

## Message patterns

- `terrain.buildGrid { centerLat, centerLon, widthMeters, heightMeters, cellMeters, withLandCover }`
  - Returns `BuildGridResult`: `gridId`, `cols`, `rows`, `cellMeters`, `originX`, `originY`, `headerPath`, `heightPath`, `classPath`, `stats`, `cached`.
  - With `withLandCover`, the class grid is built (or reused) in parallel with the heights and `classPath` is `grids/<gridId>.lc1.u8`; otherwise `classPath` is null. The gateway always asks for it (water is always its own region).
- `terrain.buildBuildings { centerLat, centerLon, sizeMeters, shape, sizeMm, mode, nozzleMm, withRoads, route, routeWidthMm, landmarkModels }`
  - `nozzleMm` (0.4 or 0.2): the `nozzleProfiles` limits of the layer (minimum building size, block merge distance, landmark spacing and last shrink step, landmark model size and thin parts). It is in the layer id and the meta (layer v5). Layer v6: landmark models at most 15 mm tall (was 20), so their scale and footprint changed.
  - `landmarkModels`: the landmark model refs near the area (from the project view; at most 1000, each checked). See "Landmark models (D7)".
  - `mode`: `cityBlocks` merges the buildings into blocks clear of the route, the roads (always) and the water; `landmarks` places the landmarks clear of the route, the roads (while `withRoads`) and the water (see below). Both read the route file (since step 5b from R2: `Model/Current/<projectId>/route.json`, `ReadStoredRoute` with `ObjectStorageService`).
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
- `terrain.searchPlaces { query, language }` (D7.1): Wikidata items for a name (`wbsearchentities`, at most 10) or a QID, with their label and description in `language` (`th` or `en`, the other as fallback) and the coordinate location (P625 on the Earth, else null). Query 2–100 characters. Not cached. Wikidata failure: `UPSTREAM_ERROR`.
- `terrain.buildingsNear { point }` (D7.1): the OSM buildings about 150 m around a point for the landmark model picker.
  - Returns `NearbyBuildingsRef`: `path` (`buildings/nearby/<fileId>.geojson`), `count`. Never the features over TCP.
  - `BuildNearbyBuildingsQuery`: the box snapped outward like the area queries, every building (perimeter filter 0) and the fame places, no roads or water. Cached in `buildings/osm`.
  - `BuildNearbyBuildings` (`places/nearby-buildings.ts`): each building with its OSM rings, osmId, height, own `name` and `wikidata`, and `placeName` / `placeWikidata` of the named place it stands in (an area holding its center, areas with `wikidata` first, else a fame node inside it). The file id hashes the query id and the fetch time.
  - Overpass failure: `BUILDINGS_UNAVAILABLE`.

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
  - A server-side `length()` filter on building ways: pi × the city-block floor width (`cityBlockLimits.floorWidthMm`, 0.4 mm) on the ground × 0.9, rounded down to a bucket {0, 10, 20, 40, 80, 160, 320, 640, 1280} m. A footprint whose hull is `w` wide has a perimeter of at least pi × w, so no building at least the floor wide is dropped. Both building modes use the same bucket, so they share one download.
  - `queryId` is a hash of the query version (5), the bbox, the bucket (null for roads-only and water-only), the road classes, the waterway classes and the water area types.
- `overpass-client.service.ts` (`GetOsm`): fetch with fair use.
  - One request at a time per process, at least `OVERPASS_MIN_INTERVAL_MS` between starts. Parallel calls for one query (the buildings and the roads of one area) share one download.
  - `OVERPASS_TIMEOUT_MS` (60 s) is one budget for the whole download; the retry gets what is left.
  - One retry for HTTP 429/502/503/504 and network errors. A timeout is not retried. `Retry-After` over 5 s means no retry. The public server answers 502 when its queue is full.
  - HTTP 200 with a `remark` saying runtime error, timed out or out of memory is a failure and is never cached (Overpass sends partial data then).
  - Answers over 64 MB fail. Errors throw `OverpassUnavailableError`; the buildings service maps it to `BUILDINGS_UNAVAILABLE`, the roads service to `ROADS_UNAVAILABLE`, the waterways service to `WATERWAYS_UNAVAILABLE`.
  - The cache is `StoredOsmData` version 5 (`waterwayClasses`, `waterways`, `waterAreaTypes`, `waterAreas`, `famePlaces`); older files count as a miss (refetched once).
  - Disk cache at the query's `cachePath` for `BUILDINGS_CACHE_DAYS`; a stale copy is used when a refetch fails.
- `osm-parser.ts`: `ParsePolygons` turns closed ways and multipolygon relations into polygons, for buildings and water areas alike. Relation rings are joined from their member ways; each outer ring is its own polygon with the inner rings that start inside it. Outer rings counter-clockwise, holes clockwise. A way that is also an outer of a parsed relation is skipped. `ParseOverpassWaterAreas` keeps `natural=water` of the asked `water` types. `ParseOverpassRoads` keeps `highway` ways of the asked classes, drops tunnels and culverts, and sets `bridge` for any `bridge` value but `no`. `ParseOverpassWaterways` keeps `waterway` ways of the asked classes (no culverts, streams only with a `name`). Each building keeps a subset of its tags (`buildingTagKeys`: name, wikidata, wikipedia, historic, tourism, amenity, building, man_made, shop, leisure) for the landmarks mode.
- `osm-height.ts`: `height` (m, ft, feet + inches, decimal comma, first of a `;` list), else `building:levels` × 3 m, else 6 m.
- `footprint-geometry.ts`: ring area, orientation, Sutherland–Hodgman clip to the convex outline, convex hull, hull minimum width.
- `building-layer.ts`: the printable layer (version 3). Rings are simplified (0.05 mm at print scale), projected to local meters and clipped to the outline from `frame-outline.ts`, then built per mode in mm (landmarks or city blocks, below), and written back to lon/lat (7 decimals; points that round together are merged). `layerId` hashes the area, the mode, the nozzle, the OSM fetch, the limits (the nozzle's profile too) and the mode inputs (the route file and width in both modes). Layer version 5 adds `nozzleMm` to the meta. The sizes below are for the 0.4 mm nozzle; the 0.2 mm nozzle uses 0.5 mm / 0.4 mm² (enlarged to 0.52 mm / 0.42 mm², merge under 0.5 mm, opening 0.2 mm).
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

**manifold-3d (D4):** the module registers `ManifoldService` from `@app/common`, so the WASM module loads at start. The landmarks are cut with the same 2D code the model uses (`BuildRouteFootprint`, `BuildLineFootprint`, `DecomposeSection`).

## Landmarks (D5)

Code in `src/buildings/`:
- Fame places: the buildings query (query version 5) also asks for `node["wikidata"]`, and for closed ways and multipolygon relations that are not buildings with `wikidata`, or with a `name` and `amenity=place_of_worship`, `historic` or `tourism=attraction|museum`. `ParseFamePlaces` keeps them as `famePlaces` (`StoredOsmData` v5, tags name/wikidata/amenity/historic/tourism).
- `wikidata-client.service.ts` (`WikidataClientService`): `wbgetentities` sitelinks, 50 ids per request, one call at a time, one `WIKIDATA_TIMEOUT_MS` budget, cache `wikidata/sitelinks.json` for `BUILDINGS_CACHE_DAYS` (stale counts used on failure, a missing entity counts 0). Fame = sitelinks ending in `wiki` except `commonswiki`. `complete` is false when an asked id has no count. `SearchPlaces` (D7.1) runs in the same queue with its own budget.
- `building-layer.ts` `PrepareLandmarkCandidates`: every building with a part inside the outline (outer ring simplified, clipped, in mm like the model; small ones too), then `AssignFame`.
- `landmark-score.ts`:
  - `AssignFame`: each fame place goes to one member (centroid inside the area's outer ring, or containing the node), first by own tag bonus, then height × area, then osmId; the holder keeps the others in line (`heldPlaces`). `PassFame` gives the place to the next untried member when the holder cannot be placed.
  - `TagBonus` (own + inherited tags, each rule once, cap 5), `UtilityFactor`, `LandmarkScore` = (1 + sitelinks) × (1 + bonus) × √(height × area) × utility. `WikidataIdsToAsk`: own and inherited ids by the score without fame, at most 1000.
- `footprint-enlarge.ts`: `MinWidthAxis` (hull width and its axis), `StretchToMinWidth` (stretch across the short side about the centroid, at most 3×), `RingCentroid`.
- `obstacles.ts` `BuildBuildingObstacles` (shared with city blocks): route footprint (`BuildRouteFootprint`, the project's width) + the mode's clearance (0.4 mm), the road footprint while `withRoads` (`SelectRoadPieces`, road widths), the waterway lines (`SelectWaterwayPieces`) and the OSM water areas (`SelectWaterAreas`).
- `landmark-placement.ts` `LandmarkPlacer.TryPlace`: works in a box around each candidate; original center, nudge rings, smaller short sides (narrow buildings only: 1.6, 1.2, then the nozzle's 0.92 mm), then the cut (opened 0.36 mm, pieces at least 0.9 mm wide and 1.3 mm²). Placed landmarks grow by 0.9 mm into the forbidden region. `PlaceLandmarks` places a fixed list.
- `BuildLandmarkFeatures`: candidates by score, at most 150 tried, until 50 placed; a failed fame holder passes its fame and the receiver joins the line at its new score. Features have `kind: 'landmark'`, `name` and the `wikidata` id with the most sitelinks. Layer meta: `mode`, `routeWidthMm`, `withRoads`, `fame` (`wikidata` or `tagsOnly`), `landmarkCount`.
- `buildings.service.ts`: reads the route file (`ReadStoredRoute`, `ProjectRouteMm`) in both modes, and in landmarks mode the sitelinks, before the layer id, so the id hashes the route file and width, and for landmarks the roads toggle, the fame source and the counts. Holes of landmark footprints are filled.

## City blocks (D6)

Code in `src/buildings/`:
- `building-layer.ts` `PrepareCityBlockMembers`: every building with a part inside the outline, in mm, small ones too (they can join a block); holes under 0.9 mm or 1.3 mm² are filled.
- `city-blocks.ts` `BuildCityBlocks` (manifold-3d `CrossSection`):
  1. Merge: union (Positive), close by half the nozzle's `minWidthMm` (0.45 mm, Miter), keep inside the outline.
  2. Separate: subtract the obstacles (`BuildBuildingObstacles` with the route + 0.4 mm and the roads always), so blocks split along the streets.
  3. Size each piece (`SizeClassOf`): printable (0.9 mm / 1.3 mm²) stays; at least the floor (0.4 mm / 0.16 mm²) is enlarged (`EnlargeToPrintable`: stretched across the short side to 0.92 mm twice, then scaled to 1.35 mm²); smaller is dropped (`droppedSmallCount`).
  4. Finish: union, close, simplify 0.05 mm, clip, subtract the obstacles again, open 0.36 mm, keep printable pieces.
  5. Heights: `MembersByPiece` gives each block the members with an anchor point (centroid, or a vertex moved 1 % inward) inside it, so a building cut by a street belongs to both sides; a piece with none takes the members that hold one of its own anchor points. Lookups go through a 4 mm grid of boxes. The plinth is the area-weighted median member (`MedianMember`); members at least `TowerThresholdM` tall become towers (footprints enlarged like step 3, joined, opened, inside the block), each at the median of its tower members. A block with no member is dropped.
- `BuildCityBlockFeatures`: largest first up to 5000 features / 60k vertices. A block or tower takes the `osmId`, height and height source of its median member. Meta: `blockCount`, `towerCount`, `routeWidthMm`.

## Landmark models (D7)

Code in `src/buildings/landmark-models.ts`:
- `ModelsInOutline`: the refs whose point is inside the outline, oldest first (id breaks ties), at most 20. They are part of the layer id (id, file, osmId, QID, point, rotation, createdAt).
- `WithoutReplacedBuildings` (before the mode, so before the landmark candidates and the Wikidata ids): drops the replaced building (osmId, else the building whose outer ring holds the point; a model placed on a point, `osmId` null, replaces a building only when it stands in one) and the fame places the model takes (same QID, areas that hold the point, nodes inside the replaced building).
- `PlaceLandmarkModels` (inside `BuildBuildingLayer`, STL bytes read only when the layer is built; a missing file is skipped with a warning): footprint = `PrepareLandmarkSolid(...).footprint` at the point, sized and thickened for the layer's nozzle (shells joined and floating pieces left out first, pipeline 20; the layer id changes with `landmarkModelLimits`). Forbidden: the route + 0.4 mm, outside the outline, older models + 0.4 mm. Nudge rings ¼–1 × the longest side (away from the overlap first), else cut at the point. Pieces simplified 0.01 mm; crumbs under 0.001 mm² dropped. A file that is not a solid, or a model cut to nothing, counts in `droppedLimitCount`.
- The placed footprints + 0.4 mm join the obstacles of both modes (`WithModelObstacle`), so landmarks and blocks give way.
- Features first: `kind: 'model'`, `heightSource: 'model'`, `osmId` of the replaced building (`model/<id>` for a model placed on a point), the model's QID, `heightM` = printed height / mm per meter, and `model { id, storedPath, scale, rotationDeg, center, heightMm }`. Outside the feature and vertex caps. Layer v4 meta adds `modelCount`.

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
