import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Filament } from '@app/contracts';
import { defaultFilamentIds } from '../projects/project-defaults.js';
import { MergeFilaments, ParseFilaments } from './filament-catalog.js';

const beige: Filament = {
  id: 'bambu-pla-basic-beige',
  brand: 'Bambu Lab',
  group: 'PLA Basic',
  material: 'pla',
  name: 'Beige',
  code: '10201',
  hex: '#f7e6de',
};

describe('ParseFilaments', () => {
  it('keeps valid entries and stores the hex in lowercase', () => {
    const { filaments, rejected } = ParseFilaments([
      { ...beige, hex: '#F7E6DE' },
      {
        ...beige,
        id: 'x-black',
        name: 'Black',
        code: undefined,
        hex: '#000000',
        available: false,
      },
    ]);

    expect(rejected).toEqual([]);
    expect(filaments[0].hex).toBe('#f7e6de');
    expect(filaments[1].available).toBe(false);
    expect(filaments[1]).not.toHaveProperty('code');
  });

  it.each([
    [{ ...beige, extra: 1 }, 'unknown key extra'],
    [{ ...beige, id: 'Bad Id' }, 'invalid entry'],
    [{ ...beige, id: 'a'.repeat(65) }, 'invalid entry'],
    [{ ...beige, material: 'abs' }, 'invalid entry'],
    [{ ...beige, hex: '#fff' }, 'invalid entry'],
    [{ ...beige, name: '' }, 'invalid entry'],
    [{ ...beige, code: 'bad code' }, 'invalid entry'],
    [{ ...beige, available: 'no' }, 'invalid entry'],
    ['beige', 'not an object'],
  ])('rejects %j', (entry, reason) => {
    const { filaments, rejected } = ParseFilaments([entry]);

    expect(filaments).toEqual([]);
    expect(rejected[0]).toContain(reason);
  });

  it('rejects a later duplicate id and a non-array file', () => {
    expect(ParseFilaments([beige, beige]).rejected).toEqual([
      '#1: duplicate id bambu-pla-basic-beige',
    ]);
    expect(ParseFilaments({}).rejected).toHaveLength(1);
  });
});

describe('MergeFilaments', () => {
  const black: Filament = { ...beige, id: 'x-black', name: 'Black', hex: '#000000' };

  it('adds new ids and keeps ids that are only stored', () => {
    const result = MergeFilaments([beige], [black]);

    expect(result.filaments.map((filament) => filament.id)).toEqual([
      'x-black',
      'bambu-pla-basic-beige',
    ]);
    expect(result.changed).toBe(true);
  });

  it('lets the seed replace a stored entry with the same id', () => {
    const result = MergeFilaments([{ ...beige, hex: '#f8e7df' }], [beige]);

    expect(result.filaments[0].hex).toBe('#f8e7df');
    expect(result.changed).toBe(true);
  });

  it('refuses a material change of an existing id', () => {
    const result = MergeFilaments([{ ...beige, material: 'petg' }], [beige]);

    expect(result.filaments[0].material).toBe('pla');
    expect(result.refused).toEqual(['bambu-pla-basic-beige']);
    expect(result.changed).toBe(false);
  });

  it('reports no change when the seed matches', () => {
    expect(MergeFilaments([beige], [beige]).changed).toBe(false);
  });
});

describe('committed seed', () => {
  const raw: unknown = JSON.parse(
    readFileSync(path.join(process.cwd(), 'seed', 'filaments.json'), 'utf8'),
  );
  const { filaments, rejected } = ParseFilaments(raw);
  const byId = new Map(filaments.map((filament) => [filament.id, filament]));

  it('has no invalid entries', () => {
    expect(rejected).toEqual([]);
    expect(filaments.length).toBeGreaterThan(0);
  });

  it('has every default filament, available and of its material', () => {
    for (const [material, roles] of Object.entries(defaultFilamentIds)) {
      for (const id of Object.values(roles)) {
        const filament = byId.get(id);

        expect(filament?.material, id).toBe(material);
        expect(filament?.available, id).not.toBe(false);
      }
    }
  });
});
