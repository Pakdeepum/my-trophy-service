import type { Filament } from '@app/contracts';
import { ColorDistance, MatchFilament } from './filament-match.js';

/**
 * A test filament.
 */
function Filament(name: string, hex: string, material: Filament['material']): Filament {
  return {
    id: `test-${material}-${name.toLowerCase().replace(/ /g, '-')}`,
    brand: 'Test',
    group: material.toUpperCase(),
    material,
    name,
    hex,
  };
}

const petg = [
  Filament('Cream', '#dbc8b7', 'petg'),
  Filament('Blue', '#0185d7', 'petg'),
  Filament('Dark Blue', '#001389', 'petg'),
  Filament('Black', '#000000', 'petg'),
];

describe('MatchFilament', () => {
  it('prefers the same name, ignoring case', () => {
    expect(MatchFilament(Filament('BLUE', '#0056b8', 'pla'), petg)?.name).toBe(
      'Blue',
    );
  });

  it('falls back to the nearest color', () => {
    expect(MatchFilament(Filament('Beige', '#f7e6de', 'pla'), petg)?.name).toBe(
      'Cream',
    );
    expect(
      MatchFilament(Filament('Cobalt Blue', '#0a2989', 'pla'), petg)?.name,
    ).toBe('Dark Blue');
  });

  it('gives null without candidates', () => {
    expect(MatchFilament(petg[0], [])).toBeNull();
  });
});

describe('ColorDistance', () => {
  it('is zero for the same color and grows with the difference', () => {
    expect(ColorDistance('#123456', '#123456')).toBe(0);
    expect(ColorDistance('#000000', '#ffffff')).toBeGreaterThan(
      ColorDistance('#000000', '#808080'),
    );
  });
});
