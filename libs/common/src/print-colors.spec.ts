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
    base: 'black',
  },
  maxColors: 4,
};

describe('PrintFilaments', () => {
  it('counts distinct terrain and route filaments, not the base', () => {
    const project = { buildings: { enabled: false }, colors };

    expect(PrintSlots(project.buildings)).not.toContain('base');
    expect(PrintFilaments(project)).toEqual(['land', 'blue', 'red']);
    expect(CountPrintColors(project)).toBe(3);
  });

  it('counts the building filament only while buildings are on', () => {
    expect(CountPrintColors({ buildings: { enabled: true }, colors })).toBe(4);
    expect(
      CountPrintColors({
        buildings: { enabled: true },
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
      ExcessPrintColors({ buildings: { enabled: true }, colors: many }),
    ).toBe(2);
    expect(
      ExcessPrintColors({
        buildings: { enabled: true },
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
