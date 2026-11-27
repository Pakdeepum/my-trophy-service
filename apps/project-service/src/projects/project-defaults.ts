import { BboxCenter, BboxSizeMeters } from '@app/common';
import type { Bbox, ProjectRecord } from '@app/contracts';

/**
 * Input for building a new project record with default settings.
 */
export interface DefaultProjectInput {
  id: string;
  name: string;
  gpxFileId: string;
  bbox: Bbox;
  now: string;
}

const defaultPaddingPct = 10;

/**
 * Build a new project with default settings. The area auto-fits the route
 * bbox plus padding. Later phases let the user change frame, terrain and colors.
 */
export function BuildDefaultProject(input: DefaultProjectInput): ProjectRecord {
  const [centerLon, centerLat] = BboxCenter(input.bbox);
  const { widthMeters, heightMeters } = BboxSizeMeters(input.bbox);
  const sizeMeters = Math.max(
    1,
    Math.round(
      Math.max(widthMeters, heightMeters) * (1 + defaultPaddingPct / 100),
    ),
  );

  return {
    id: input.id,
    name: input.name,
    gpxFileId: input.gpxFileId,
    area: {
      centerLat,
      centerLon,
      sizeMeters,
      paddingPct: defaultPaddingPct,
    },
    frame: { shape: 'square', sizeMm: 100 },
    terrain: {
      exaggerationMode: 'auto',
      exaggeration: 1,
      targetReliefMm: 20,
      minThicknessMm: 5.5,
      cellMm: 0.4,
    },
    route: { widthMm: 1.2, heightMm: 0.8 },
    colors: {
      baseColor: '#3a3a3a',
      routeColor: '#d32f2f',
      terrainColors: { terrain: '#c9b38f' },
    },
    createdAt: input.now,
    updatedAt: input.now,
  };
}
