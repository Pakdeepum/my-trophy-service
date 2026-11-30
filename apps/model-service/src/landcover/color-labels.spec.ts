import {
  landCoverNoData,
  terrainTypes,
  type SlotFilaments,
} from '@app/contracts';
import {
  BuildColorLabels,
  GroupTerrainTypes,
  bodyLabel,
} from './color-labels.js';

const filaments: SlotFilaments = {
  terrain: 'beige',
  water: 'blue',
  forest: 'green',
  green: 'green',
  urban: 'beige',
  snow: 'white',
  route: 'red',
  buildings: 'gray',
  roads: 'gray',
  base: 'black',
  plate: 'black',
  plateText: 'white',
};

describe('GroupTerrainTypes', () => {
  it('keeps terrain-colored types in the body and groups the rest by filament', () => {
    const { groups, labelByType, priorities } = GroupTerrainTypes(filaments);

    expect(
      groups.map((group) => [group.label, group.filamentId, group.types]),
    ).toEqual([
      [1, 'blue', ['water']],
      [2, 'green', ['forest', 'green']],
      [3, 'white', ['snow']],
    ]);
    expect(labelByType).toEqual({
      terrain: bodyLabel,
      water: 1,
      forest: 2,
      green: 2,
      urban: bodyLabel,
      snow: 3,
    });

    // Body lowest; water > snow > forest
    expect(priorities).toEqual([-1, 5, 2, 4]);
  });

  it('keeps water as its own group when every type prints with the terrain filament', () => {
    const same = Object.fromEntries(
      terrainTypes.map((type) => [type, 'beige']),
    ) as Record<(typeof terrainTypes)[number], string>;
    const { groups, labelByType } = GroupTerrainTypes({
      ...filaments,
      ...same,
    });

    expect(groups.map((group) => [group.label, group.types])).toEqual([
      [1, ['water']],
    ]);
    expect(labelByType.forest).toBe(bodyLabel);
    expect(labelByType.water).toBe(1);
  });

  it('never puts another type into the water group, even with the same filament', () => {
    const { groups } = GroupTerrainTypes({ ...filaments, snow: 'blue' });

    expect(groups.map((group) => [group.filamentId, group.types])).toEqual([
      ['blue', ['water']],
      ['green', ['forest', 'green']],
      ['blue', ['snow']],
    ]);
  });
});

describe('BuildColorLabels', () => {
  it('maps classes to labels; no data is water at sea level, else terrain', () => {
    const { labelByType } = GroupTerrainTypes(filaments);
    const classes = Uint8Array.from([
      terrainTypes.indexOf('forest'),
      terrainTypes.indexOf('urban'),
      landCoverNoData,
      landCoverNoData,
    ]);
    const heights = Float32Array.from([100, 100, 0, 12]);

    expect([...BuildColorLabels(classes, heights, labelByType)]).toEqual([
      2,
      bodyLabel,
      1,
      bodyLabel,
    ]);
  });
});
