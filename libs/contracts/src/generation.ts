import type { FrameSizeMm, NozzleMm } from './domain.js';

/**
 * Limits for terrain grids and model generation.
 */
export const generationLimits = {
  minCellMm: 0.2,
  maxCellsPerSide: 300,
  maxGridCells: 1_000_000,
  maxTiles: 64,

  // Over `warnTriangles` the model is still made, with a notice (the file is
  // large and slicers get slow); over `maxTriangles` it fails with
  // TOO_MANY_TRIANGLES. A dense city at 200 mm (Bangkok 9.6 km, city blocks,
  // minor roads) is about 1.4M.
  warnTriangles: 1_500_000,
  maxTriangles: 2_000_000,
  // Solid under the lowest point: a magnet hole (5.2) + its roof (1) + the
  // deepest cut from the top: a water cap (1) recessed 0.2 below the surface
  minThicknessMm: 7.4,
  simplifyToleranceMm: 0.02,
  maxTileZoom: 15,
  maxAutoExaggeration: 10,

  // Two 0.4 mm nozzle widths: gaps narrower than this are filled, and it caps
  // the size of edge pieces the route cleanup removes. Not the route width.
  // Inlays and the route use it with every nozzle; the parts that stand up
  // (buildings, landmark models) use `nozzleProfiles`.
  minFeatureMm: 0.8,

  // Hairline gap between parts. Export rounds coordinates (3MF 4 decimals,
  // STL float32), so faces that touch exactly would overlap after export;
  // the gap keeps parts disjoint and is far below print resolution.
  partGapMm: 0.001,
} as const;

/**
 * Limits of the parts that stand up from the terrain (buildings and landmark
 * models) for one nozzle size, mm at print scale. A thin part that stands up
 * can wobble, snap or be knocked off by the nozzle, so it must be at least
 * two lines wide. Inlays (colors, water, roads, rivers) sit in the terrain
 * and cannot fall over; they and the route keep their own limits with every
 * nozzle (`generationLimits.minFeatureMm`).
 * - `minWidthMm` / `minAreaMm2`: the narrowest and smallest building
 *   footprint, also for the pieces of a cut landmark, terrace tile pieces
 *   and the holes kept. Buildings closer than `minWidthMm` merge into one
 *   city block, and landmarks stay that far apart.
 * - `enlargeWidthMm` / `enlargeAreaMm2`: a city-block piece between the
 *   floor (`cityBlockLimits`) and the minimum is stretched across its short
 *   side to this width, then scaled up to this area (both a little over the
 *   minimum, so rounding never drops it). Also the last short side a
 *   landmark tries (`landmarkLimits.shrinkWidthsMm`).
 * - `thickenMm`: parts of a landmark model slice narrower than this are
 *   grown; they end `thickenMm` to 1.5 × `thickenMm` wide.
 * - `landmarkModelBaseMm`: the longest side of a landmark model's XY box per
 *   frame size.
 */
export interface NozzleProfile {
  minWidthMm: number;
  minAreaMm2: number;
  enlargeWidthMm: number;
  enlargeAreaMm2: number;
  thickenMm: number;
  landmarkModelBaseMm: Readonly<Record<FrameSizeMm, number>>;
}

/**
 * Standing-part limits per nozzle size (`nozzleSizesMm`):
 * - 0.4 mm: 0.9 mm wide, two lines of 0.45 (Bambu Studio lays 0.42 mm
 *   lines) with a margin, for strength. Landmark models 12 / 15 / 18 mm.
 * - 0.2 mm: 0.5 mm wide, two lines of 0.25. Landmark models 10.4 / 13 /
 *   15.6 mm (1.3 × the old 8 / 10 / 12; the finer nozzle keeps the detail).
 * Measured on Bangkok 9.6 km at 200 mm (city blocks): 1038 building pieces
 * at 0.8 mm, 927 at 0.9 and 1495 at 0.5 (vertices +6 %). The Grand Palace
 * model grows 36 % in volume at 0.9 mm and 18 mm, 12 % at 0.5 mm and 15.6 mm.
 */
export const nozzleProfiles: Readonly<Record<NozzleMm, NozzleProfile>> = {
  0.4: {
    minWidthMm: 0.9,
    minAreaMm2: 1.3,
    enlargeWidthMm: 0.92,
    enlargeAreaMm2: 1.35,
    thickenMm: 0.9,
    landmarkModelBaseMm: { 100: 12, 150: 15, 200: 18 },
  },
  0.2: {
    minWidthMm: 0.5,
    minAreaMm2: 0.4,
    enlargeWidthMm: 0.52,
    enlargeAreaMm2: 0.42,
    thickenMm: 0.5,
    landmarkModelBaseMm: { 100: 10.4, 150: 13, 200: 15.6 },
  },
};

/**
 * Route ribbon geometry.
 * - `simplifyMm`: Douglas-Peucker tolerance on the model, mm.
 * - `heightMm`: how far the ribbon stands above the terrain surface (not a
 *   project setting). It stays at this height over recessed water and roads.
 * - `embedMm`: how deep the ribbon sits below the terrain surface. 0.6 keeps
 *   its bottom at least 0.4 mm away from every cap top and floor (0, -0.1,
 *   -0.2, -1.0, -1.1, -1.2 mm).
 * - `circleSegments`: segments of each round cap and offset corner.
 * - `edgeOvershootMm`: the ribbon is built this far past the outline, then trimmed flush.
 * - `minStepMm`: consecutive points closer than this are dropped.
 * - `maxPoints`: upper bound of stored route points.
 * - `openWidthRatio`: the opening removes pieces narrower than
 *   min(minFeatureMm, openWidthRatio x width), so it never erases the ribbon.
 */
export const routeGeometry = {
  simplifyMm: 0.2,
  heightMm: 0.6,
  embedMm: 0.6,
  circleSegments: 16,
  edgeOvershootMm: 0.1,
  minStepMm: 0.01,
  maxPoints: 5000,
  openWidthRatio: 0.8,
} as const;

/**
 * Building heights from OSM tags.
 * - `defaultHeightM`: used when a building has neither `height` nor `building:levels`.
 * - `levelHeightM`: height of one `building:levels` level.
 * - `maxHeightM` / `maxLevels`: larger tag values are treated as invalid.
 */
export const buildingHeights = {
  defaultHeightM: 6,
  levelHeightM: 3,
  maxHeightM: 1000,
  maxLevels: 200,
} as const;

/**
 * Limits of the printable building layer. The narrowest and smallest
 * footprint depends on the nozzle (`nozzleProfiles`).
 * - `simplifyMm`: Douglas-Peucker tolerance on footprints, mm at print scale.
 * - `maxBuildings` / `maxTotalVertices`: the largest buildings are kept up to these caps.
 * - `maxAreaMeters`: above this `sizeMeters`, buildings are skipped and the layer is empty.
 */
export const buildingLimits = {
  simplifyMm: 0.05,
  maxBuildings: 5000,
  maxTotalVertices: 60_000,
  maxAreaMeters: 40_000,
} as const;

/**
 * Building solids on the model.
 * - `embedMm`: the flat bottom sits this far below the lowest ground under the footprint.
 * - `minRoofClearanceMm`: the roof is at least this far above the highest ground
 *   under the footprint, so uphill buildings on steep slopes stay visible.
 * - `maxPrintHeightMm`: taller buildings are clamped to this height above the ground.
 * - `routeMarginMm`: buildings stop this far short of the route footprint.
 *   The route cutter is simplified at 0.005 mm, so its walls lean by a few
 *   microns. A building pocket flush with the footprint left a micron-thin
 *   sheet of body that was cut through lower down, which made a tunnel (body
 *   genus 1). With the margin the body between keeps a positive thickness.
 * - `terraceMm` / `terraceGroundRangeMm`: a city block whose ground range is
 *   over this is split into square tiles of `terraceMm`, each with its own
 *   ground, so its roof steps down a slope instead of one slab buried
 *   uphill. Tile pieces narrower than the nozzle's `minWidthMm` or smaller
 *   than its `minAreaMm2` (`nozzleProfiles`) join a neighbor tile.
 */
export const buildingGeometry = {
  embedMm: 0.6,
  minRoofClearanceMm: 0.4,
  maxPrintHeightMm: 15,
  routeMarginMm: 0.02,
  terraceMm: 4,
  terraceGroundRangeMm: 0.4,
} as const;

/**
 * Landmarks mode of the building layer (mm at print scale).
 * - `maxLandmarks`: placed landmarks per layer; `maxCandidates`: the most
 *   prominent buildings tried, in score order.
 * - `minWidthMm` / `maxStretch`: a footprint narrower than this is stretched
 *   across its short side to it, by at most this factor.
 * - `shrinkWidthsMm`: short sides tried when the full size does not fit,
 *   then the nozzle's `enlargeWidthMm` (never below the building's own
 *   width).
 * - `nudgeRings` (times the short side) and `nudgeDirections`: moves tried
 *   around the original center, ring by ring.
 * - `routeClearanceMm`: landmarks stay this far from the route footprint.
 *   They stay the nozzle's `minWidthMm` apart.
 * - `collisionAreaMm2`: a smaller overlap does not count as a collision.
 * - `maxBonus`: cap of the tag bonus; `utilityFactor` scales the score of
 *   `utilityBuildings` (sheds, warehouses).
 * - `maxWikidataIds`: Wikidata ids asked for per layer.
 */
export const landmarkLimits = {
  maxLandmarks: 50,
  maxCandidates: 150,
  minWidthMm: 2,
  maxStretch: 3,
  shrinkWidthsMm: [1.6, 1.2],
  nudgeRings: [0.25, 0.5, 0.75, 1],
  nudgeDirections: [8, 16, 16, 16],
  routeClearanceMm: 0.4,
  collisionAreaMm2: 0.01,
  maxBonus: 5,
  utilityFactor: 0.3,
  utilityBuildings: [
    'industrial',
    'warehouse',
    'shed',
    'garage',
    'garages',
    'service',
    'hangar',
    'greenhouse',
    'barn',
    'farm_auxiliary',
    'construction',
  ],
  maxWikidataIds: 1000,
} as const;

/**
 * City blocks mode of the building layer (mm at print scale). The footprints
 * are closed by half the nozzle's `minWidthMm`, so buildings closer than it
 * join into one block; a piece between the floor and the nozzle's minimum is
 * enlarged (`nozzleProfiles`).
 * - `floorWidthMm` / `floorAreaMm2`: smaller pieces are dropped. The Overpass
 *   perimeter filter keeps every building at least `floorWidthMm` wide (both
 *   modes and both nozzles share that download).
 * - `routeClearanceMm`: blocks stay this far from the route footprint.
 * - `towerRatio` / `towerExtraM`: a member at least max(ratio x plinth,
 *   plinth + extra) tall stands on its block as a tower.
 */
export const cityBlockLimits = {
  floorWidthMm: 0.4,
  floorAreaMm2: 0.16,
  routeClearanceMm: 0.4,
  towerRatio: 1.5,
  towerExtraM: 6,
} as const;

/**
 * Landmark models (user-uploaded STL) on the print, mm. The size (the
 * longest side of the model's XY box per frame size) and the thin-part width
 * depend on the nozzle (`nozzleProfiles`).
 * - `maxHeightMm`: the model scales the same on every axis, so its height
 *   follows its own proportions; a taller model is scaled down as a whole.
 * - `layerMm`: the model is sliced every `layerMm` (one print layer); parts
 *   of a slice narrower than the nozzle's `thickenMm` are grown to it and
 *   added back as thin layer prisms. A piece whose lowest point is above the
 *   middle of the first layer floats and is left out.
 * - `simplifyMm`: mesh simplify tolerance at print scale.
 * - `footprintSimplifyMm` / `columnGrowMm`: the footprint in the layer is
 *   simplified by this much; the printed solid is kept inside the footprint
 *   grown by `columnGrowMm`, so it is cut where the footprint was cut.
 * - `routeClearanceMm`: models stay this far from the route footprint;
 *   `spacingMm`: and from each other; `buildingClearanceMm`: other
 *   buildings stay this far from a model.
 * - `nudgeRings` (times the model's longest side) and `nudgeDirections`:
 *   moves tried around the point when the model hits the route, the frame
 *   edge or an older model; `collisionAreaMm2`: a smaller overlap does not
 *   count.
 * - `maxPerLayer`: models per building layer, oldest first.
 */
export const landmarkModelLimits = {
  maxHeightMm: 15,
  layerMm: 0.2,
  simplifyMm: 0.01,
  footprintSimplifyMm: 0.01,
  columnGrowMm: 0.02,
  routeClearanceMm: 0.4,
  spacingMm: 0.4,
  buildingClearanceMm: 0.4,
  nudgeRings: [0.25, 0.5, 0.75, 1],
  nudgeDirections: [8, 16, 16, 16],
  collisionAreaMm2: 0.01,
  maxPerLayer: 20,
} as const;

/**
 * Roles of model parts: the body (the `terrain` type), the route, the
 * buildings, or one other terrain type.
 */
export const modelPartRoles = [
  'body',
  'route',
  'buildings',
  'water',
  'forest',
  'green',
  'urban',
  'snow',
  'roads',
] as const;

export type ModelPartRole = (typeof modelPartRoles)[number];

/**
 * Part order in a model: the body, the terrain types, the roads, the
 * buildings, then the route. Parts printed with one filament are merged; the
 * merged part takes the first role of its members in this order.
 */
export const modelPartOrder: readonly ModelPartRole[] = [
  'body',
  'water',
  'forest',
  'green',
  'urban',
  'snow',
  'roads',
  'buildings',
  'route',
];

/**
 * OSM roads.
 * - `widthMm`: printed width per class.
 * - `largeAreaMeters` / `largeAreaClasses`: wider areas keep only these classes.
 * - `minorClasses`: asked for only when the area is at most
 *   `minorMaxMetersPerMm` of ground per mm of print (5 / 7.5 / 10 km at
 *   100 / 150 / 200 mm); wider areas would print as solid road color.
 * - `minorMaxCoverage`: when the minor pieces (centerline length x their
 *   width) would cover more than this share of the outline, all of them are
 *   dropped (a dense city), and the major roads stay.
 * - `simplifyMm`: Douglas-Peucker tolerance at print scale.
 * - `minLengthMm`: shorter pieces (inside the outline) are dropped.
 * - `maxTotalVertices`: the most important roads are kept up to this cap.
 * Roads print as an inlay `landCoverGeometry.capDepthMm` thick, recessed
 * `landCoverGeometry.levelMm.roads`; bridges print flush (see
 * `waterwayLimits.bridgeExtendMm`). Roads in a tunnel or culvert are left out.
 */
export const roadLimits = {
  widthMm: {
    motorway: 1.2,
    trunk: 1.2,
    primary: 1,
    secondary: 0.8,
    tertiary: 0.8,
    unclassified: 0.8,
    residential: 0.8,
  },
  largeAreaMeters: 40_000,
  largeAreaClasses: ['motorway', 'trunk', 'primary'],
  minorClasses: ['unclassified', 'residential'],
  minorMaxMetersPerMm: 50,
  minorMaxCoverage: 0.25,
  simplifyMm: 0.2,
  minLengthMm: 2,
  maxTotalVertices: 100_000,
} as const;

/**
 * OSM waterways (rivers, canals, named streams) and water areas (moats,
 * rivers, canals, lakes), printed as part of the water region.
 * - `widthMm`: printed width per waterway class.
 * - `maxMetersPerMm`: a class is asked for only when the area is at most
 *   this much ground per mm of print (rivers 40 / 60 / 80 km, canals and
 *   streams 10 / 15 / 20 km at 100 / 150 / 200 mm). Wider areas get none.
 * - `simplifyMm`: Douglas-Peucker tolerance of the lines at print scale.
 * - `minLengthMm`: shorter pieces (inside the outline) are dropped.
 * - `maxTotalVertices`: rivers first, then the longest, up to this cap.
 * - `areaMaxMetersPerMm`: water areas are asked for up to this scale.
 * - `areaSimplifyMm`: Douglas-Peucker tolerance of the area rings.
 * - `minAreaMm2`: smaller water areas (after the clip, holes taken out) are
 *   dropped, and smaller islands are filled.
 * - `maxAreaVertices`: the largest areas first, up to this cap.
 * - `bridgeExtendMm`: a road bridge (OSM `bridge`, any value but `no`)
 *   prints flush with the terrain, not recessed; it is lengthened this much
 *   at each end, so its deck reaches over the water edge.
 */
export const waterwayLimits = {
  widthMm: {
    river: 1,
    canal: 0.8,
    stream: 0.8,
  },
  maxMetersPerMm: {
    river: 400,
    canal: 100,
    stream: 100,
  },
  simplifyMm: 0.2,
  minLengthMm: 2,
  maxTotalVertices: 50_000,
  areaMaxMetersPerMm: 400,
  areaSimplifyMm: 0.05,
  minAreaMm2: 2,
  maxAreaVertices: 50_000,
  bridgeExtendMm: 0.5,
} as const;

/**
 * Terrain color parts (caps) built from the land-cover class grid.
 * - `capDepthMm`: a cap is the top layer of the body, this thick.
 * - `minPatchMm2`: smaller color patches take the color around them.
 * - `minWidthMm`: narrower color strips are removed (two nozzle lines).
 * - `waterFlatRangeM`: a water patch whose heights (10th to 90th percentile)
 *   span at most this is set to its 10th percentile, so lakes print flat.
 * - `regionSimplifyMm`: tolerance of the 2D region outlines.
 * - `capLiftGaps`: the cap floor sits this many part gaps above the pocket
 *   floor in the body, so they stay apart on steep slopes too (the distance
 *   across a slope s is 20 / sqrt(1 + s²) gaps: at least one gap up to 19:1).
 * - `levelMm`: recessed caps sit this far below the terrain surface, so the
 *   print steps water < roads < terrain (a road over water reads like a
 *   bridge). The other caps are flush. Caps keep `capDepthMm` thickness below
 *   their level.
 * - `routeInsetMm`: water and roads are cut back from the route footprint
 *   shrunk by this much, so their pocket walls stay under the ribbon and
 *   never coincide with the route's.
 */
export const landCoverGeometry = {
  capDepthMm: 1,
  minPatchMm2: 2,
  minWidthMm: 0.8,
  waterFlatRangeM: 10,
  regionSimplifyMm: 0.01,
  capLiftGaps: 20,
  levelMm: {
    water: -0.2,
    roads: -0.1,
  },
  routeInsetMm: 0.05,
} as const;

/**
 * Noise reduction of the height grid. The elevation data (SRTM in most
 * places) is a surface model with about 30 m of detail and a few meters of
 * noise (buildings and trees count as ground); a small area samples it finer
 * than that, and a flat area exaggerates the noise into waves.
 * - `footprintMeters`: heights are smoothed as if averaged over this ground
 *   distance (Gaussian sigma). A grid cell already covers part of it, so the
 *   added sigma is sqrt(footprint² - cell²). Cells of this size or larger
 *   (wide areas) are left as they are.
 * - `wideFromExaggeration`, `maxFootprintMeters`: with a higher exaggeration
 *   (flat areas) the footprint grows in proportion, footprint × exaggeration
 *   / `wideFromExaggeration`, up to `maxFootprintMeters` (150 m at 10x).
 *   The exaggeration is the one the heights get after the base smoothing.
 * - `fullNoiseMm`: the footprint applies in full only when `noiseMeters` of
 *   noise would print at least this high; below, it shrinks in proportion.
 *   Steep terrain at a low exaggeration (Phu Soi Dao, 8.8 km at 100 mm,
 *   1.1x: 0.04 mm) then keeps its sharp ridges.
 * - `minSigmaCells`: a smaller added sigma, in cells, is skipped.
 * - `noiseMeters`, `maxNoiseMm`: auto exaggeration never lifts this much data
 *   noise above `maxNoiseMm` on the print (but never goes below 1x for it).
 */
export const terrainSmoothing = {
  footprintMeters: 60,
  wideFromExaggeration: 4,
  maxFootprintMeters: 150,
  fullNoiseMm: 0.4,
  minSigmaCells: 0.5,
  noiseMeters: 3,
  maxNoiseMm: 0.8,
} as const;

/**
 * Magnet holes that join the terrain piece and the base: one Ø5 x 5 mm disc
 * magnet per hole, 3 holes in each piece at the same places (no pins).
 * - `holeDiameterMm` / `holeDepthMm`: the magnet plus 0.2 mm.
 * - `holeSegments`: segments of the hole polygon (drawn outside the circle,
 *   so the hole is never narrower than `holeDiameterMm`).
 * - `holeRoofMm`: solid terrain kept above a hole, under the deepest cut from
 *   the top (a color cap or a road inlay).
 * - `ringRatio`: each hole sits this far from the layout center toward the
 *   outline, along its ray.
 * - `holeAnglesDeg`: ray directions from the layout center (0 = east).
 */
export const magnetGeometry = {
  holeDiameterMm: 5.2,
  holeDepthMm: 5.2,
  holeSegments: 48,
  holeRoofMm: 1,
  ringRatio: 0.65,
  holeAnglesDeg: [90, 210, 330],
} as const;

/**
 * Base tray the terrain piece sits in. The rim acts as the frame.
 * - `pocketClearanceMm`: the pocket is the cut outline grown by this much.
 * - `chamferMm`: 45 degree lead-in at the top of the pocket wall.
 * - `rimWidthMm`: rim width outside the pocket, per terrain size. Wide
 *   enough for the nameplate glued on its flat top (the rim minus the
 *   chamfer): 1 line of text at 100 mm, 2 lines at 150 and 200 mm.
 * - `pocketDepthMm`: how deep the terrain piece sits in the tray.
 * - `holeFloorMm`: solid base under a magnet hole. The pocket floor is
 *   `magnetGeometry.holeDepthMm + holeFloorMm` above the bottom.
 * - `engraveDepthMm`: depth of the text in the pocket floor.
 * - `text`, `textCapRatio`, `textStrokeRatio`: the engraved text, its cap
 *   height as a share of the terrain size, and its stroke as a share of the
 *   cap height.
 */
export const baseGeometry = {
  pocketClearanceMm: 0.3,
  chamferMm: 0.6,
  rimWidthMm: { 100: 8, 150: 14.5, 200: 14.5 },
  pocketDepthMm: 4,
  holeFloorMm: 1.2,
  engraveDepthMm: 1,
  text: 'My Trophy',
  textCapRatio: 0.06,
  textStrokeRatio: 0.15,
} as const;

/**
 * Monospace single-stroke font of the nameplate, the same size at every
 * frame size. Heights are stroke centerlines above the baseline; the ink
 * reaches half a stroke further.
 * - `strokeMm`: letter stroke width.
 * - `minGapMm`: smallest gap between two strokes that do not join, so the
 *   centerlines of parallel strokes are at least stroke + gap apart.
 * - `capHeightMm`, `xHeightMm`, `descenderMm`: capitals and ascenders, lower
 *   case, and descenders below the baseline. The x-height holds three bars
 *   (e, s): 3 strokes and 2 gaps of ink.
 * - `advanceMm`: cell width of every character. The widest glyph (m, w, M,
 *   W) has 3 stems, so its ink is 3.4 mm and 0.6 mm stays to the next one.
 * - `lineGapMm`: gap between the ink of two lines.
 * - `capsuleSegments`: segments per full circle of a stroke end.
 */
export const plateFont = {
  strokeMm: 0.8,
  minGapMm: 0.5,
  capHeightMm: 3.9,
  xHeightMm: 2.6,
  descenderMm: 1.3,
  advanceMm: 4,
  lineGapMm: 0.5,
  capsuleSegments: 48,
} as const;

/**
 * Every character the nameplate can print: English letters, digits, the
 * space and a few symbols. No Thai.
 */
export const plateCharacters =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:-/&'!()#";

/**
 * Nameplate solid: the plate and the raised letters on it (mm). Printed
 * flat, letters up, so one filament change at `plateMm` gives both colors.
 * - `insetMm`: the plate stays this far inside both edges of the rim's flat
 *   top (the chamfer edge and the outer edge), so a small glue misalignment
 *   does not hang over.
 * - `marginMm`: air between the ink and the plate edge.
 * - `maxLines`: text lines per terrain size.
 */
export const plateGeometry = {
  plateMm: 1.6,
  textMm: 0.6,
  insetMm: 0.2,
  marginMm: 0.5,
  maxLines: { 100: 1, 150: 2, 200: 2 },
} as const;

/**
 * Ink height of one nameplate text line (mm): from the descender bottom to
 * the cap top, half a stroke beyond both centerlines (6 mm).
 */
export const plateLineHeightMm =
  plateFont.capHeightMm + plateFont.descenderMm + plateFont.strokeMm;

/**
 * Roles of files that bundle all parts: `model` (3MF), `parts` (STL ZIP),
 * `piece` (one STL of all terrain parts, from nameplate N5 on) and `scene`
 * (the assembled GLB, built at download, never stored in the record).
 */
export const modelBundleRoles = ['model', 'parts', 'piece', 'scene'] as const;

export type ModelBundleRole = (typeof modelBundleRoles)[number];

/**
 * Role of the base tray files (`base.stl` from P6 on, `base.3mf` from
 * nameplate N5 on). Not a part role: the base is its own object, printed
 * separately, with no color, and never counts toward the color limit.
 */
export const modelBaseRole = 'base' as const;

/**
 * Roles of generated model files.
 */
export const modelFileRoles = [
  ...modelPartRoles,
  modelBaseRole,
  ...modelBundleRoles,
] as const;

export type ModelFileRole = (typeof modelFileRoles)[number];

/**
 * Formats of generated model files.
 */
export const modelFileFormats = ['stl', '3mf', 'zip', 'glb'] as const;

export type ModelFileFormat = (typeof modelFileFormats)[number];

/**
 * HTTP content type per model file format.
 */
export const modelFileContentTypes: Record<ModelFileFormat, string> = {
  stl: 'model/stl',
  '3mf': 'model/3mf',
  zip: 'application/zip',
  glb: 'model/gltf-binary',
};

/**
 * Nameplate files of a project (nameplate N5), by their name in the
 * download URL and in storage:
 * - `plate.3mf`: the plate and the letters as two colored parts
 * - `plate.stl`: both parts as two shells of one file
 * - `plate-board.stl`, `plate-text.stl`: one part each (the STL ZIP of a
 *   model and the preview)
 */
export const plateFileNames = [
  'plate.3mf',
  'plate.stl',
  'plate-board.stl',
  'plate-text.stl',
] as const;

export type PlateFileName = (typeof plateFileNames)[number];
