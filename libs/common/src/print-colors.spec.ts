import type { ProjectColors } from '@app/contracts';
import {
  CountPrintColors,
  ExcessPrintColors,
  PrintColors,
} from './print-colors.js';

const colors: ProjectColors = {
  baseColor: '#3a3a3a',
  routeColor: '#d32f2f',
  buildingColor: '#e0e0e0',
  terrainColors: {
    terrain: '#c9b38f',
    water: '#4a90d9',
    forest: '#c9b38f',
    green: '#c9b38f',
    urban: '#c9b38f',
    snow: '#c9b38f',
  },
  maxColors: 4,
};

describe('PrintColors', () => {
  it('counts distinct terrain and route colors, not the base color', () => {
    const project = { buildings: { enabled: false }, colors };

    expect(PrintColors(project)).toEqual(['#c9b38f', '#4a90d9', '#d32f2f']);
    expect(CountPrintColors(project)).toBe(3);
  });

  it('counts the building color only while buildings are on', () => {
    expect(CountPrintColors({ buildings: { enabled: true }, colors })).toBe(4);
    expect(
      CountPrintColors({
        buildings: { enabled: true },
        colors: { ...colors, buildingColor: '#D32F2F' },
      }),
    ).toBe(3);
  });

  it('counts terrain types that share a color once, ignoring case', () => {
    const shared = {
      ...colors,
      terrainColors: {
        ...colors.terrainColors,
        forest: '#2E7D32',
        green: '#2e7d32',
      },
    };

    expect(CountPrintColors({ buildings: { enabled: false }, colors: shared })).toBe(
      4,
    );
  });

  it('gives how many colors are over the limit', () => {
    const many = {
      ...colors,
      terrainColors: {
        ...colors.terrainColors,
        forest: '#2e7d32',
        urban: '#9e9e9e',
      },
    };

    expect(ExcessPrintColors({ buildings: { enabled: true }, colors: many })).toBe(
      2,
    );
    expect(
      ExcessPrintColors({
        buildings: { enabled: true },
        colors: { ...many, maxColors: 7 },
      }),
    ).toBe(0);
  });
});
