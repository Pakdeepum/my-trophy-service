import type { LonLat } from '@app/contracts';
import { RingArea } from './footprint-geometry.js';
import { AssembleRings, ParseOverpassBuildings } from './osm-parser.js';

/**
 * Overpass geometry from [lon, lat] points.
 */
function Geometry(points: LonLat[]): Array<{ lat: number; lon: number }> {
  return points.map(([lon, lat]) => ({ lat, lon }));
}

/**
 * Open ring of a closed GeoJSON ring.
 */
function Open(ring: LonLat[]): LonLat[] {
  return ring.slice(0, -1);
}

const square: LonLat[] = [
  [0, 0],
  [0.001, 0],
  [0.001, 0.001],
  [0, 0.001],
  [0, 0],
];

describe('ParseOverpassBuildings', () => {
  it('parses a closed way with its height', () => {
    const [building] = ParseOverpassBuildings({
      elements: [
        {
          type: 'way',
          id: 1,
          tags: { building: 'yes', 'building:levels': '3' },
          geometry: Geometry(square),
        },
      ],
    });

    expect(building).toMatchObject({
      osmId: 'way/1',
      heightM: 9,
      heightSource: 'levels',
    });
    expect(building.rings).toHaveLength(1);
    expect(building.rings[0]).toHaveLength(5);
  });

  it('turns a clockwise way counter-clockwise', () => {
    const [building] = ParseOverpassBuildings({
      elements: [
        {
          type: 'way',
          id: 2,
          tags: { building: 'house' },
          geometry: Geometry(square.slice().reverse()),
        },
      ],
    });

    expect(RingArea(Open(building.rings[0]))).toBeGreaterThan(0);
  });

  it('drops unclosed ways, building=no and building=roof', () => {
    const buildings = ParseOverpassBuildings({
      elements: [
        {
          type: 'way',
          id: 3,
          tags: { building: 'yes' },
          geometry: Geometry(square.slice(0, 4)),
        },
        {
          type: 'way',
          id: 4,
          tags: { building: 'no' },
          geometry: Geometry(square),
        },
        {
          type: 'way',
          id: 5,
          tags: { building: 'roof' },
          geometry: Geometry(square),
        },
      ],
    });

    expect(buildings).toEqual([]);
  });

  it('joins split outer ways and keeps a clockwise hole', () => {
    const [building] = ParseOverpassBuildings({
      elements: [
        {
          type: 'relation',
          id: 10,
          tags: { type: 'multipolygon', building: 'yes', height: '15' },
          members: [
            {
              type: 'way',
              ref: 101,
              role: 'outer',
              geometry: Geometry([
                [0, 0],
                [0.002, 0],
                [0.002, 0.002],
              ]),
            },
            {
              type: 'way',
              ref: 102,
              role: 'outer',
              geometry: Geometry([
                [0, 0],
                [0, 0.002],
                [0.002, 0.002],
              ]),
            },
            {
              type: 'way',
              ref: 103,
              role: 'inner',
              geometry: Geometry([
                [0.0005, 0.0005],
                [0.0005, 0.0015],
                [0.0015, 0.0015],
                [0.0015, 0.0005],
                [0.0005, 0.0005],
              ]),
            },
          ],
        },
      ],
    });

    expect(building).toMatchObject({
      osmId: 'relation/10',
      heightM: 15,
      heightSource: 'height',
    });
    expect(building.rings).toHaveLength(2);
    expect(RingArea(Open(building.rings[0]))).toBeGreaterThan(0);
    expect(RingArea(Open(building.rings[1]))).toBeLessThan(0);
  });

  it('gives one building per outer ring and skips the outer way itself', () => {
    const second: LonLat[] = square.map(([lon, lat]) => [lon + 0.01, lat]);
    const buildings = ParseOverpassBuildings({
      elements: [
        {
          type: 'way',
          id: 201,
          tags: { building: 'yes' },
          geometry: Geometry(square),
        },
        {
          type: 'relation',
          id: 20,
          tags: { type: 'multipolygon', building: 'yes' },
          members: [
            { type: 'way', ref: 201, role: 'outer', geometry: Geometry(square) },
            { type: 'way', ref: 202, role: 'outer', geometry: Geometry(second) },
          ],
        },
      ],
    });

    expect(buildings.map((building) => building.osmId)).toEqual([
      'relation/20',
      'relation/20',
    ]);
  });
});

describe('AssembleRings', () => {
  it('drops pieces that never close', () => {
    expect(
      AssembleRings([
        [
          [0, 0],
          [1, 0],
        ],
        [
          [1, 0],
          [1, 1],
        ],
      ]),
    ).toEqual([]);
  });
});
