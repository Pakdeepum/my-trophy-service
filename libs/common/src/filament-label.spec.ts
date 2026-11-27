import type { Filament } from '@app/contracts';
import { FilamentLabel } from './filament-label.js';

const beige: Filament = {
  id: 'bambu-pla-basic-beige',
  brand: 'Bambu Lab',
  group: 'PLA Basic',
  material: 'pla',
  name: 'Beige',
  code: '10201',
  hex: '#f7e6de',
};

describe('FilamentLabel', () => {
  it('joins brand, group and name, with the code when known', () => {
    expect(FilamentLabel(beige)).toBe('Bambu Lab PLA Basic Beige (10201)');
    expect(FilamentLabel({ ...beige, code: undefined })).toBe(
      'Bambu Lab PLA Basic Beige',
    );
  });
});
