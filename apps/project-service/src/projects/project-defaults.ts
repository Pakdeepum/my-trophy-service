import { FitFrameArea } from '@app/common';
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
const defaultRouteWidthMm = 0.8;

/**
 * Build a new project with default settings. The area auto-fits the route
 * bbox plus padding. Later phases let the user change frame, terrain and colors.
 */
export function BuildDefaultProject(input: DefaultProjectInput): ProjectRecord {
  return {
    id: input.id,
    name: input.name,
    gpxFileId: input.gpxFileId,
    area: FitFrameArea({
      bbox: input.bbox,
      shape: 'square',
      paddingPct: defaultPaddingPct,
    }),
    frame: { shape: 'square', sizeMm: 100 },
    terrain: {
      exaggerationMode: 'auto',
      exaggeration: 1,
      targetReliefMm: 20,
      minThicknessMm: 5.5,
      cellMm: 0.4,
    },
    route: { widthMm: defaultRouteWidthMm, heightMm: 0.8 },
    colors: {
      baseColor: '#3a3a3a',
      routeColor: '#d32f2f',
      terrainColors: { terrain: '#c9b38f' },
    },
    createdAt: input.now,
    updatedAt: input.now,
  };
}
