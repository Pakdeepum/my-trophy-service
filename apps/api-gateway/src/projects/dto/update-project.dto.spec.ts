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
    { frame: { sizeMm: 50 } },
    { area: { paddingPct: 0 } },
    { terrain: { exaggerationMode: 'manual', exaggeration: 2.5 } },
  ])('accepts %j', async (body) => {
    expect((await Check(body)).messages).toEqual([]);
  });

  it.each([
    [{ frame: { shape: 'star' } }, 'frame.shape'],
    [{ frame: { sizeMm: 120 } }, 'frame.sizeMm'],
    [{ area: { paddingPct: -1 } }, 'area.paddingPct'],
    [{ area: { paddingPct: 101 } }, 'area.paddingPct'],
    [{ terrain: { exaggeration: 0 } }, 'terrain.exaggeration'],
    [{ terrain: { exaggeration: 25 } }, 'terrain.exaggeration'],
    [{ terrain: { exaggeration: '2' } }, 'terrain.exaggeration'],
    [{ frame: [] }, 'frame'],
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
});
