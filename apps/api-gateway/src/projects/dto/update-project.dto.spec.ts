import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FormatValidationErrors } from '../../rpc/validation-errors.js';
import { UpdateProjectDto } from './update-project.dto.js';

/**
 * Validate a plain body the way the global ValidationPipe does (whitelist on).
 */
async function Check(
  body: unknown,
): Promise<{ messages: string[]; dto: UpdateProjectDto }> {
  const dto = plainToInstance(UpdateProjectDto, body);
  const errors = await validate(dto, { whitelist: true });

  return { messages: FormatValidationErrors(errors), dto };
}

describe('UpdateProjectDto', () => {
  it.each([
    { frame: { shape: 'pentagon' } },
    { frame: { sizeMm: 200 } },
    { area: { paddingPct: 0 } },
    { terrain: { exaggerationMode: 'manual', exaggeration: 2.5 } },
    { route: { widthMm: 0.4 } },
    { route: { widthMm: 1.5 } },
    { buildings: { enabled: false } },
    { buildings: { enabled: true } },
    { buildings: { mode: 'landmarks' } },
    { buildings: { enabled: true, mode: 'cityBlocks' } },
    { print: { nozzleMm: 0.2 } },
    { print: { nozzleMm: 0.4 } },
    { colors: { material: 'petg' } },
    { colors: { filaments: { buildings: 'bambu-pla-basic-light-gray' } } },
    {
      colors: {
        filaments: { forest: 'bambu-pla-basic-mistletoe-green', base: 'x-1' },
      },
    },
    { colors: { maxColors: 7 } },
    { colors: { filaments: { plate: 'bambu-pla-basic-black' } } },
    { colors: { filaments: { plateText: 'bambu-pla-basic-jade-white' } } },
    { plate: { lines: [] } },
    { plate: { lines: ['Amazing thailand marathon 2026', ''] } },
  ])('accepts %j', async (body) => {
    expect((await Check(body)).messages).toEqual([]);
  });

  it.each([
    [{ frame: { shape: 'star' } }, 'frame.shape'],
    [{ frame: { sizeMm: 120 } }, 'frame.sizeMm'],
    [{ frame: { sizeMm: 50 } }, 'frame.sizeMm'],
    [{ area: { paddingPct: -1 } }, 'area.paddingPct'],
    [{ area: { paddingPct: 101 } }, 'area.paddingPct'],
    [{ terrain: { exaggeration: 0 } }, 'terrain.exaggeration'],
    [{ terrain: { exaggeration: 25 } }, 'terrain.exaggeration'],
    [{ terrain: { exaggeration: '2' } }, 'terrain.exaggeration'],
    [{ frame: [] }, 'frame'],
    [{ route: { widthMm: 0.3 } }, 'route.widthMm'],
    [{ route: { widthMm: 2.1 } }, 'route.widthMm'],
    [{ route: { widthMm: 0.85 } }, 'route.widthMm'],
    [{ route: { widthMm: '1' } }, 'route.widthMm'],
    [{ buildings: { enabled: 'yes' } }, 'buildings.enabled'],
    [{ buildings: { mode: 'blocks' } }, 'buildings.mode'],
    [{ buildings: true }, 'buildings'],
    [{ plate: { lines: 'Amazing' } }, 'plate.lines'],
    [{ plate: { lines: ['a', 'b', 'c'] } }, 'plate.lines'],
    [{ plate: { lines: [7] } }, 'plate.lines'],
    [{ plate: { lines: ['x'.repeat(201)] } }, 'plate.lines'],
    [{ print: { nozzleMm: 0.6 } }, 'print.nozzleMm'],
    [{ print: { nozzleMm: '0.4' } }, 'print.nozzleMm'],
    [{ colors: { material: 'abs' } }, 'colors.material'],
    [{ colors: { filaments: { water: 'Bad Id' } } }, 'water'],
    [{ colors: { filaments: { route: 'a'.repeat(65) } } }, 'route'],
    [{ colors: { filaments: 'x' } }, 'colors.filaments'],
    [{ colors: { maxColors: 5 } }, 'colors.maxColors'],
    [{ colors: '#ffffff' }, 'colors'],
  ])('rejects %j', async (body, path) => {
    const { messages } = await Check(body);

    expect(messages.length).toBeGreaterThan(0);
    expect(messages.join(' ')).toContain(path);
  });

  it('strips unknown nested keys', async () => {
    const { messages, dto } = await Check({
      frame: { shape: 'circle', extra: 1 },
    });

    expect(messages).toEqual([]);
    expect(JSON.parse(JSON.stringify(dto))).toEqual({
      frame: { shape: 'circle' },
    });
  });

  it('strips unknown slots and the old hex color keys', async () => {
    const { messages, dto } = await Check({
      colors: {
        buildingColor: '#e0e0e0',
        filaments: { vegetation: 'x-green', green: 'x-green' },
      },
    });

    expect(messages).toEqual([]);
    expect(JSON.parse(JSON.stringify(dto))).toEqual({
      colors: { filaments: { green: 'x-green' } },
    });
  });

  it('strips the route height (not a setting)', async () => {
    const { messages, dto } = await Check({
      route: { widthMm: 0.8, heightMm: 2 },
    });

    expect(messages).toEqual([]);
    expect(JSON.parse(JSON.stringify(dto))).toEqual({
      route: { widthMm: 0.8 },
    });
  });
});
