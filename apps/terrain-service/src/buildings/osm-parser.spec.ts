import type { LonLat } from '@app/contracts';
import { RingArea } from './footprint-geometry.js';
import {
  AssembleRings,
  ParseFamePlaces,
  ParseOverpassBuildings,
  ParseOverpassRoads,
  ParseOverpassWaterAreas,
  ParseOverpassWaterways,
} from './osm-parser.js';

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

  it('keeps only the prominence tags', () => {
    const [building] = ParseOverpassBuildings({
      elements: [
        {
          type: 'way',
          id: 5,
          tags: {
            building: 'temple',
            name: 'Wat Chedi Luang',
            wikidata: 'Q1',
            'addr:street': 'Phra Pokklao',
            source: 'survey',
          },
          geometry: Geometry(square),
        },
      ],
    });

    expect(building.tags).toEqual({
      building: 'temple',
      name: 'Wat Chedi Luang',
      wikidata: 'Q1',
    });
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
            {
              type: 'way',
              ref: 201,
              role: 'outer',
              geometry: Geometry(square),
            },
            {
              type: 'way',
              ref: 202,
              role: 'outer',
              geometry: Geometry(second),
            },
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

describe('ParseOverpassRoads', () => {
  it('marks bridges and leaves out tunnels and culverts', () => {
    const line = Geometry([
      [0, 0],
      [0.01, 0],
    ]);
    const roads = ParseOverpassRoads(
      {
        elements: [
          { type: 'way', id: 1, tags: { highway: 'primary' }, geometry: line },
          {
            type: 'way',
            id: 2,
            tags: { highway: 'primary', bridge: 'viaduct' },
            geometry: line,
          },
          {
            type: 'way',
            id: 3,
            tags: { highway: 'primary', bridge: 'no' },
            geometry: line,
          },
          {
            type: 'way',
            id: 4,
            tags: { highway: 'primary', tunnel: 'yes' },
            geometry: line,
          },
          {
            type: 'way',
            id: 5,
            tags: { highway: 'primary', tunnel: 'culvert' },
            geometry: line,
          },
          {
            type: 'way',
            id: 6,
            tags: { highway: 'primary', tunnel: 'building_passage' },
            geometry: line,
          },
        ],
      },
      ['primary'],
    );

    expect(roads.map((road) => [road.osmId, road.bridge])).toEqual([
      ['way/1', false],
      ['way/2', true],
      ['way/3', false],
      ['way/6', false],
    ]);
  });
});

describe('ParseOverpassWaterways', () => {
  it('keeps the asked classes and leaves out culverts', () => {
    const line = Geometry([
      [0, 0],
      [0.01, 0],
    ]);
    const waterways = ParseOverpassWaterways(
      {
        elements: [
          { type: 'way', id: 1, tags: { waterway: 'river' }, geometry: line },
          { type: 'way', id: 2, tags: { waterway: 'canal' }, geometry: line },
          { type: 'way', id: 3, tags: { waterway: 'stream' }, geometry: line },
          {
            type: 'way',
            id: 4,
            tags: { waterway: 'river', tunnel: 'culvert' },
            geometry: line,
          },
          {
            type: 'way',
            id: 5,
            tags: { waterway: 'canal' },
            geometry: Geometry([[0, 0]]),
          },
        ],
      },
      ['river'],
    );

    expect(waterways).toEqual([
      {
        osmId: 'way/1',
        waterwayClass: 'river',
        coordinates: [
          [0, 0],
          [0.01, 0],
        ],
      },
    ]);
  });
});

describe('ParseOverpassWaterways streams', () => {
  it('keeps only named streams', () => {
    const line = Geometry([
      [0, 0],
      [0.01, 0],
    ]);
    const waterways = ParseOverpassWaterways(
      {
        elements: [
          {
            type: 'way',
            id: 1,
            tags: { waterway: 'stream', name: 'Khlong Mae Kha' },
            geometry: line,
          },
          { type: 'way', id: 2, tags: { waterway: 'stream' }, geometry: line },
        ],
      },
      ['stream'],
    );

    expect(waterways.map((waterway) => waterway.osmId)).toEqual(['way/1']);
  });
});

describe('ParseOverpassWaterAreas', () => {
  const big: LonLat[] = [
    [0, 0],
    [0.01, 0],
    [0.01, 0.01],
    [0, 0.01],
    [0, 0],
  ];
  const island: LonLat[] = [
    [0.004, 0.004],
    [0.006, 0.004],
    [0.006, 0.006],
    [0.004, 0.006],
    [0.004, 0.004],
  ];

  it('keeps ways and multipolygons of the asked types, holes clockwise', () => {
    const areas = ParseOverpassWaterAreas(
      {
        elements: [
          {
            type: 'way',
            id: 1,
            tags: { natural: 'water', water: 'moat' },
            geometry: Geometry(square),
          },
          {
            type: 'relation',
            id: 2,
            tags: { type: 'multipolygon', natural: 'water', water: 'lake' },
            members: [
              { type: 'way', ref: 20, role: 'outer', geometry: Geometry(big) },
              {
                type: 'way',
                ref: 21,
                role: 'inner',
                geometry: Geometry(island),
              },
            ],
          },
          // The outer way of the relation, tagged too: not used twice
          {
            type: 'way',
            id: 20,
            tags: { natural: 'water', water: 'lake' },
            geometry: Geometry(big),
          },
          // Left out: a pond, water without a type, a building
          {
            type: 'way',
            id: 3,
            tags: { natural: 'water', water: 'pond' },
            geometry: Geometry(square),
          },
          {
            type: 'way',
            id: 4,
            tags: { natural: 'water' },
            geometry: Geometry(square),
          },
          {
            type: 'way',
            id: 5,
            tags: { building: 'yes' },
            geometry: Geometry(square),
          },
        ],
      },
      ['moat', 'river', 'canal', 'lake'],
    );

    expect(areas.map((area) => [area.osmId, area.waterType])).toEqual([
      ['way/1', 'moat'],
      ['relation/2', 'lake'],
    ]);

    const [outer, hole] = areas[1].rings;

    expect(areas[1].rings).toHaveLength(2);
    expect(RingArea(Open(outer))).toBeGreaterThan(0);
    expect(RingArea(Open(hole))).toBeLessThan(0);
  });
});

describe('ParseFamePlaces', () => {
  it('keeps wikidata nodes and named place areas, never buildings', () => {
    const places = ParseFamePlaces({
      elements: [
        {
          type: 'node',
          id: 1,
          lat: 0.0005,
          lon: 0.0005,
          tags: { wikidata: 'Q7', shop: 'x' },
        },
        { type: 'node', id: 2, lat: 0, lon: 0, tags: { name: 'No id' } },
        {
          type: 'way',
          id: 3,
          tags: {
            name: 'Wat Test',
            amenity: 'place_of_worship',
            landuse: 'religious',
          },
          geometry: Geometry(square),
        },
        {
          type: 'way',
          id: 4,
          tags: { name: 'Viharn', building: 'temple', wikidata: 'Q8' },
          geometry: Geometry(square),
        },
        {
          type: 'way',
          id: 5,
          tags: { name: 'Park' },
          geometry: Geometry(square),
        },
      ],
    });

    expect(places.map((place) => place.osmId)).toEqual(['node/1', 'way/3']);
    expect(places[0]).toMatchObject({
      kind: 'node',
      point: [0.0005, 0.0005],
      rings: null,
      tags: { wikidata: 'Q7' },
    });
    expect(places[1]).toMatchObject({
      kind: 'area',
      point: null,
      tags: { name: 'Wat Test', amenity: 'place_of_worship' },
    });
    expect(places[1].rings?.[0]).toHaveLength(5);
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
