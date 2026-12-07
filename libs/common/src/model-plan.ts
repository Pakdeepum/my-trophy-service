import { createHash } from 'node:crypto';
import {
  generationLimits,
  type LandmarkModelRef,
  type ProjectArea,
  type ProjectBuildingSettings,
  type ProjectColors,
  type ProjectFrame,
  type ProjectPrintSettings,
  type ProjectRoadSettings,
  type ProjectRouteSettings,
  type ProjectTerrainSettings,
  type SlotPalette,
} from '@app/contracts';
import { FilamentLabel } from './filament-label.js';
import { PrintSlots } from './print-colors.js';

/**
 * Bump when the mesh pipeline changes output for the same settings.
 * 3: route part, 3MF and STL ZIP.
 * 4: route cleanup scales with the route width; finer footprint simplify.
 * 5: buildings part.
 * 6: hairline gap between parts; sliver pieces dropped.
 * 7: part colors and 3MF part names come from catalog filaments.
 * 8: terrain color parts from WorldCover, flat water, parts merged by filament.
 * 9: OSM major roads part.
 * 10: magnet holes, 7.2 mm minimum thickness, separate base in 3MF and ZIP.
 * 11: height smoothing for small areas, noise cap on auto exaggeration.
 * 12: water and roads recessed (-0.2 / -0.1 mm) and winning over buildings,
 *     water always its own region, 0.6 mm route ribbon, 7.4 mm minimum
 *     thickness.
 * 13: minor roads (unclassified, residential) on areas of 50 m/mm or less.
 * 14: OSM rivers and canals in the water region, flush road bridges, no
 *     road tunnels.
 * 15: OSM water areas (moats, rivers, canals, lakes) and named streams.
 * 16: buildings stop 0.02 mm short of the route (no micron body sheets).
 * 17: building modes (landmarks, city blocks), building layer v2.
 * 18: city blocks (merged buildings, towers, terraced roofs), building
 *     layer v3.
 * 19: landmark models (uploaded STL) in place of their building, building
 *     layer v4.
 * 20: landmark model shells joined and floating pieces left out, thin parts
 *     grown to 0.5 mm, base 12 / 15 / 18 mm.
 * 21: base rim 8 / 14.5 / 14.5 mm (was 6 / 8 / 10), room for the nameplate.
 * 22: smoothing shrinks where 3 m of noise prints under 0.4 mm (steep
 *     terrain at a low exaggeration keeps its ridges).
 * 23: buildings and landmark models at most 15 mm tall (was 20), building
 *     layer v6.
 * The nozzle (per project, since building layer v5) is in the hash while
 * buildings are on, so it needed no bump: models without buildings keep
 * their hash.
 */
export const modelPipelineVersion = 23;

/**
 * Grid resolution for a model: cell size in mm and in meters.
 */
export interface GridResolution {
  cellMm: number;
  scaleMmPerMeter: number;
  cellMeters: number;
}

/**
 * Pick the grid cell size. The requested `cellMm` is raised to stay within
 * `minCellMm` and `maxCellsPerSide` (100 mm keeps 0.4 mm; 150 mm uses 0.5 mm;
 * 200 mm uses 0.67 mm).
 */
export function PlanGridResolution(input: {
  sizeMm: number;
  sizeMeters: number;
  cellMm: number;
}): GridResolution {
  const cellMm = Math.max(
    input.cellMm,
    generationLimits.minCellMm,
    input.sizeMm / generationLimits.maxCellsPerSide,
  );
  const scaleMmPerMeter = input.sizeMm / input.sizeMeters;

  return { cellMm, scaleMmPerMeter, cellMeters: cellMm / scaleMmPerMeter };
}

/**
 * Short stable hash of the settings that affect the generated files.
 * The material and the filament of every printed slot count (id, hex and
 * name are written into the 3MF), so a catalog edit marks models outdated.
 * The base filament and the color limit do not (they do not change the
 * print). The building and road filaments count only while those are on,
 * and the building mode and the nozzle only while buildings are on (the
 * nozzle changes only the buildings and landmark models; its key is left
 * out otherwise, so those hashes did not change when it was added).
 * The landmark models near the area count while buildings are on (their
 * print fields, so a rename does not count).
 * The OSM data itself is not part of the hash.
 */
export function ComputeModelConfigHash(project: {
  area: ProjectArea;
  frame: ProjectFrame;
  terrain: ProjectTerrainSettings;
  route: ProjectRouteSettings;
  buildings: ProjectBuildingSettings;
  roads: ProjectRoadSettings;
  print: ProjectPrintSettings;
  colors: ProjectColors;
  palette: SlotPalette;
  landmarkModels?: readonly LandmarkModelRef[];
}): string {
  const {
    area,
    frame,
    terrain,
    route,
    buildings,
    roads,
    print,
    colors,
    palette,
  } = project;
  const landmarkModels = buildings.enabled
    ? (project.landmarkModels ?? [])
        .map((ref) => [
          ref.id,
          ref.storedPath,
          ref.osmId,
          ref.wikidata,
          ref.point,
          ref.rotationDeg,
          ref.createdAt,
        ])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    : [];

  // Fixed key order so the hash does not depend on how the record was built
  const canonical = JSON.stringify({
    v: modelPipelineVersion,
    area: [area.centerLat, area.centerLon, area.sizeMeters, area.paddingPct],
    frame: [frame.shape, frame.sizeMm],
    terrain: [
      terrain.exaggerationMode,
      terrain.exaggeration,
      terrain.targetReliefMm,
      terrain.minThicknessMm,
      terrain.cellMm,
    ],
    route: [route.widthMm],
    buildings: [buildings.enabled, buildings.enabled ? buildings.mode : null],
    roads: [roads.enabled],
    material: colors.material,
    filaments: PrintSlots(project).map((slot) => [
      slot,
      palette[slot].id,
      palette[slot].hex.toLowerCase(),
      FilamentLabel(palette[slot]),
    ]),
    landmarkModels,
    ...(buildings.enabled ? { nozzleMm: print.nozzleMm } : {}),
  });

  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
