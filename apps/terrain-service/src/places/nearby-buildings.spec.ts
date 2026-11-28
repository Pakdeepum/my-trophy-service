import type { LonLat, OsmBuilding, StoredOsmData } from '@app/contracts';
import { BuildNearbyBuildings } from './nearby-buildings.js';

/**
 * Closed counter-clockwise square ring with its south-west corner at a point.
 */
function Square([lon, lat]: LonLat, size: number): LonLat[] {
  return [
    [lon, lat],
    [lon + size, lat],
    [lon + size, lat + size],
    [lon, lat + size],
    [lon, lat],
  ];
}

/**
 * A building with a square footprint.
 */
function Building(
  id: number,
  corner: LonLat,
  tags: Record<string, string> = {},
): OsmBuilding {
  return {
    osmId: `way/${id}`,
    rings: [Square(corner, 0.0002)],
    heightM: 9,
    heightSource: 'levels',
    tags,
  };
}

/**
 * Stored OSM data with some buildings and fame places.
 */
function Osm(
  buildings: OsmBuilding[],
  famePlaces: StoredOsmData['famePlaces'],
): StoredOsmData {
  return {
    version: 5,
    queryId: 'a'.repeat(32),
    bbox: [98.98, 18.78, 98.99, 18.79],
    minPerimeterM: 0,
    roadClasses: [],
    waterwayClasses: [],
    waterAreaTypes: [],
    fetchedAt: '2026-11-28T00:00:00.000Z',
    buildings,
    roads: [],
    waterways: [],
    waterAreas: [],
    famePlaces,
  };
}

describe('BuildNearbyBuildings', () => {
  it('keeps every building with its own tags and the place it stands in', () => {
    const nearby = BuildNearbyBuildings(
      Osm(
        [
          Building(1, [98.981, 18.781], { name: 'Chedi', wikidata: 'Q1' }),
          Building(2, [98.985, 18.785]),
          Building(3, [98.988, 18.788]),
        ],
        [
          {
            osmId: 'way/10',
            kind: 'area',
            point: null,
            rings: [Square([98.98, 18.78], 0.003)],
            tags: { name: 'Wat Chedi Luang', wikidata: 'Q1454288' },
          },
          {
            osmId: 'node/20',
            kind: 'node',
            point: [98.9851, 18.7851],
            rings: null,
            tags: { name: 'Monument', wikidata: 'Q7' },
          },
        ],
      ),
    );

    expect(nearby.bbox).toEqual([98.98, 18.78, 98.99, 18.79]);
    expect(nearby.features.map((feature) => feature.properties)).toEqual([
      {
        osmId: 'way/1',
        heightM: 9,
        name: 'Chedi',
        wikidata: 'Q1',
        placeName: 'Wat Chedi Luang',
        placeWikidata: 'Q1454288',
      },
      {
        osmId: 'way/2',
        heightM: 9,
        placeName: 'Monument',
        placeWikidata: 'Q7',
      },
      { osmId: 'way/3', heightM: 9 },
    ]);
    expect(nearby.features[0].geometry.coordinates[0]).toHaveLength(5);
  });
});
