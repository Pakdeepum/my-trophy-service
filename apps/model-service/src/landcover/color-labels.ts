import {
  landCoverNoData,
  terrainTypePriority,
  terrainTypes,
  type SlotFilaments,
  type TerrainType,
} from '@app/contracts';

/**
 * Label of nodes that keep the body (the `terrain` filament).
 */
export const bodyLabel = 0;

/**
 * Label of nodes without a color yet (used during cleanup).
 */
export const unassignedLabel = 255;

/**
 * Terrain types printed with one filament other than the `terrain` one.
 * They form one color region (one cap part). `types` are in `terrainTypes`
 * order; `priority` is the highest of their tie-break priorities.
 */
export interface ColorGroup {
  label: number;
  filamentId: string;
  types: Exclude<TerrainType, 'terrain'>[];
  priority: number;
}

/**
 * Color groups and the label of every terrain type. `priorities[label]` is
 * the tie-break priority of a label; the body has the lowest.
 */
export interface ColorGrouping {
  groups: ColorGroup[];
  labelByType: Record<TerrainType, number>;
  priorities: number[];
}

/**
 * Group the terrain types by filament. Types printed with the `terrain`
 * filament stay in the body (label 0); each other filament gets the next
 * label from 1, in `terrainTypes` order. Water is always a group of its own,
 * whatever its filament: it is recessed below the terrain, so it needs its
 * own region (a part that shares a filament is merged later).
 */
export function GroupTerrainTypes(filaments: SlotFilaments): ColorGrouping {
  const groups: ColorGroup[] = [];
  const labelByType = { terrain: bodyLabel } as Record<TerrainType, number>;
  const priorities = [-1];

  for (const type of terrainTypes) {
    if (type === 'terrain') {
      continue;
    }

    if (type !== 'water' && filaments[type] === filaments.terrain) {
      labelByType[type] = bodyLabel;
      continue;
    }

    let group =
      type === 'water'
        ? undefined
        : groups.find(
            (item) =>
              item.filamentId === filaments[type] &&
              !item.types.includes('water'),
          );

    if (!group) {
      group = {
        label: groups.length + 1,
        filamentId: filaments[type],
        types: [],
        priority: -1,
      };
      groups.push(group);
    }

    group.types.push(type);
    group.priority = Math.max(group.priority, terrainTypePriority[type]);
    labelByType[type] = group.label;
    priorities[group.label] = group.priority;
  }

  return { groups, labelByType, priorities };
}

/**
 * Color label of every grid node from its class. No data becomes water at
 * or below sea level (height <= 0, open sea) and terrain elsewhere.
 */
export function BuildColorLabels(
  classes: Uint8Array,
  heights: Float32Array,
  labelByType: Record<TerrainType, number>,
): Uint8Array {
  const labels = new Uint8Array(classes.length);
  const waterLabel = labelByType.water;
  const typeLabels = terrainTypes.map((type) => labelByType[type]);

  for (let index = 0; index < classes.length; index++) {
    const value = classes[index];

    if (value === landCoverNoData) {
      labels[index] = heights[index] <= 0 ? waterLabel : bodyLabel;
      continue;
    }

    labels[index] = typeLabels[value];
  }

  return labels;
}
