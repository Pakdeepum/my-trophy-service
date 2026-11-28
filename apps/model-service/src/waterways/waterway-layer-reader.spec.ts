import {
  BuildFrameOutlineMm,
  LocalMetersToLonLat,
  type StorageService,
} from '@app/common';
import type {
  LonLat,
  ProjectArea,
  ProjectFrame,
  WaterwayLayer,
  WaterwayLayerRef,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from '../manifold/manifold.service.js';
import {
  BuildWaterAreaSection,
  BuildWaterwayFootprint,
  ProjectWaterAreasMm,
  ProjectWaterwaysMm,
  ReadWaterwayLayer,
} from './waterway-layer-reader.js';

const layerId = 'b'.repeat(32);
const ref: WaterwayLayerRef = {
  layerId,
  path: `waterways/layers/${layerId}.geojson`,
  count: 2,
  cached: false,
};
const area: ProjectArea = {
  centerLat: 18.79,
  centerLon: 98.98,
  sizeMeters: 2000,
  paddingPct: 10,
};
const frame: ProjectFrame = { shape: 'square', sizeMm: 100 };
const origin: LonLat = [area.centerLon, area.centerLat];

/**
 * Closed square ring (local meters) around (x, y), counter-clockwise unless
 * `clockwise`.
 */
function Ring(
  x: number,
  y: number,
  half: number,
  clockwise: boolean,
): LonLat[] {
  const corners: Array<[number, number]> = [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half],
  ];
  const ring = (clockwise ? corners.reverse() : corners).map((point) =>
    LocalMetersToLonLat(point, origin),
  );

  return [...ring, ring[0]];
}

/**
 * A valid layer with one river across the area and one moat with an island.
 */
function Layer(): WaterwayLayer {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          coordinates: [
            LocalMetersToLonLat([-500, 0], origin),
            LocalMetersToLonLat([500, 0], origin),
          ],
        },
        properties: { osmId: 'way/1', waterwayClass: 'river' },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [Ring(-200, 200, 100, false), Ring(-200, 200, 50, true)],
        },
        properties: { osmId: 'way/2', waterType: 'moat' },
      },
    ],
    meta: {
      version: 2,
      layerId,
      fetchedAt: '2026-11-28T00:00:00.000Z',
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: frame.shape,
        sizeMm: frame.sizeMm,
      },
      waterwayClasses: ['river', 'canal'],
      waterAreaTypes: ['moat', 'river', 'canal', 'lake'],
      keptCount: 2,
      areaCount: 1,
      droppedShortCount: 0,
      droppedSmallCount: 0,
      droppedLimitCount: 0,
      attribution: 'Waterway data © OpenStreetMap contributors (ODbL)',
    },
  };
}

/**
 * Storage stub that returns one file.
 */
function Storage(content: unknown): StorageService {
  return {
    ReadFile: () => Promise.resolve(Buffer.from(JSON.stringify(content))),
  } as unknown as StorageService;
}

describe('ReadWaterwayLayer', () => {
  it('reads a layer and projects it to mm', async () => {
    const layer = await ReadWaterwayLayer(Storage(Layer()), ref, {
      area,
      frame,
    });
    const [river] = ProjectWaterwaysMm(layer.features, area, 100 / 2000);

    expect(river.waterwayClass).toBe('river');
    expect(river.points[0][0]).toBeCloseTo(-25, 3);
    expect(river.points[1][0]).toBeCloseTo(25, 3);

    const areas = ProjectWaterAreasMm(layer.features, area, 100 / 2000);

    expect(areas).toHaveLength(1);
    expect(areas[0].waterType).toBe('moat');
    expect(areas[0].rings).toHaveLength(2);
    // Open rings in mm: the moat is 10 mm square around (-10, 10)
    expect(areas[0].rings[0]).toHaveLength(4);
    expect(areas[0].rings[0][0][0]).toBeCloseTo(-15, 3);
  });

  it('rejects another version, an unknown class or type, an open ring and another area', async () => {
    const old = Layer() as unknown as { meta: Record<string, unknown> };
    const ditch = Layer();
    const pond = Layer();
    const open = Layer();
    const moved = Layer();

    old.meta.version = 1;
    (ditch.features[0].properties as { waterwayClass: string }).waterwayClass =
      'ditch';
    (pond.features[1].properties as { waterType: string }).waterType = 'pond';
    (open.features[1].geometry.coordinates[0] as LonLat[]).pop();
    moved.meta.area.sizeMeters = 3000;

    for (const layer of [old, ditch, pond, open, moved]) {
      await expect(
        ReadWaterwayLayer(Storage(layer), ref, { area, frame }),
      ).rejects.toMatchObject({ error: { code: 'MODEL_FAILED' } });
    }
  });

  it('rejects a reference outside the waterway layers', async () => {
    await expect(
      ReadWaterwayLayer(
        Storage(Layer()),
        { ...ref, path: `roads/layers/${layerId}.geojson` },
        { area, frame },
      ),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });
});

describe('BuildWaterwayFootprint', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('strokes rivers 1 mm and canals 0.8 mm wide', () => {
    const footprint = BuildWaterwayFootprint(
      wasm,
      [
        {
          waterwayClass: 'river',
          points: [
            [-20, 0],
            [20, 0],
          ],
        },
        {
          waterwayClass: 'canal',
          points: [
            [-20, 10],
            [20, 10],
          ],
        },
      ],
      square,
    );

    try {
      expect(footprint?.numContour()).toBe(2);
      expect(footprint?.area()).toBeCloseTo(
        40 * 1 + Math.PI * 0.25 + 40 * 0.8 + Math.PI * 0.16,
        0,
      );
    } finally {
      footprint?.delete();
    }
  });

  it('returns null without waterways', () => {
    expect(BuildWaterwayFootprint(wasm, [], square)).toBeNull();
  });
});

describe('BuildWaterAreaSection', () => {
  let wasm: ManifoldToplevel;
  const square = BuildFrameOutlineMm('square', 100);

  /**
   * Open square ring in mm, counter-clockwise unless `clockwise`.
   */
  function Square(x: number, y: number, half: number, clockwise = false) {
    const ring: Array<[number, number]> = [
      [x - half, y - half],
      [x + half, y - half],
      [x + half, y + half],
      [x - half, y + half],
    ];

    return clockwise ? ring.reverse() : ring;
  }

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('keeps islands open, joins overlapping areas and clips to the outline', () => {
    const section = BuildWaterAreaSection(
      wasm,
      [
        // 10 mm square with a 4 mm island
        { waterType: 'moat', rings: [Square(0, 0, 5), Square(0, 0, 2, true)] },
        // Two overlapping 10 mm squares: 150 mm² together
        { waterType: 'lake', rings: [Square(-30, 0, 5)] },
        { waterType: 'lake', rings: [Square(-25, 0, 5)] },
        // Half outside the east edge (x = 50)
        { waterType: 'river', rings: [Square(50, 0, 5)] },
      ],
      square,
    );

    try {
      expect(section?.area()).toBeCloseTo(100 - 16 + 150 + 50, 6);
      expect(section?.bounds().max[0]).toBeCloseTo(50, 9);
    } finally {
      section?.delete();
    }
  });

  it('returns null without areas', () => {
    expect(BuildWaterAreaSection(wasm, [], square)).toBeNull();
  });
});
