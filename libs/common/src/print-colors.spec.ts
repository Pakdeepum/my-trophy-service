import type { ProjectColors } from '@app/contracts';
import {
  CountPrintColors,
  ExcessPrintColors,
  NeedsLandCover,
  PrintFilaments,
  PrintSlots,
} from './print-colors.js';

const colors: ProjectColors = {
  material: 'pla',
  filaments: {
    terrain: 'land',
    water: 'blue',
    forest: 'land',
    green: 'land',
    urban: 'land',
    snow: 'land',
    route: 'red',
    buildings: 'gray',
    roads: 'gray',
    base: 'black',
  },
  maxColors: 4,
};

const off = { enabled: false };
const on = { enabled: true };

describe('PrintFilaments', () => {
  it('counts distinct terrain and route filaments, not the base', () => {
    const project = { buildings: off, roads: off, colors };

    expect(PrintSlots(project)).not.toContain('base');
    expect(PrintFilaments(project)).toEqual(['land', 'blue', 'red']);
    expect(CountPrintColors(project)).toBe(3);
  });

  it('counts the building and road filaments only while they are on', () => {
    expect(CountPrintColors({ buildings: on, roads: off, colors })).toBe(4);
    expect(CountPrintColors({ buildings: off, roads: on, colors })).toBe(4);
    expect(CountPrintColors({ buildings: on, roads: on, colors })).toBe(4);
    expect(
      CountPrintColors({
        buildings: on,
        roads: on,
        colors: { ...colors, filaments: { ...colors.filaments, roads: 'white' } },
      }),
    ).toBe(5);
    expect(
      CountPrintColors({
        buildings: on,
        roads: off,
        colors: { ...colors, filaments: { ...colors.filaments, buildings: 'red' } },
      }),
    ).toBe(3);
  });

  it('gives how many filaments are over the limit', () => {
    const many = {
      ...colors,
      filaments: { ...colors.filaments, forest: 'green', urban: 'white' },
    };

    expect(
      ExcessPrintColors({ buildings: on, roads: off, colors: many }),
    ).toBe(2);
    expect(
      ExcessPrintColors({
        buildings: on,
        roads: off,
        colors: { ...many, maxColors: 7 },
      }),
    ).toBe(0);
  });
});

describe('NeedsLandCover', () => {
  it('is true only when a terrain type has its own filament', () => {
    const allLand = {
      ...colors,
      filaments: { ...colors.filaments, water: 'land', route: 'blue' },
    };

    expect(NeedsLandCover(colors)).toBe(true);
    expect(NeedsLandCover(allLand)).toBe(false);
  });
});
