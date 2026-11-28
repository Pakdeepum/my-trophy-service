import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { StorageService, wikidataSitelinksPath } from '@app/common';
import {
  CountWikipediaSitelinks,
  IsWikidataId,
  WikidataClientService,
} from './wikidata-client.service.js';

/**
 * A `wbgetentities` answer: each id with that many Wikipedia sitelinks (and
 * a Commons link, which does not count); null for a missing entity.
 */
function Answer(counts: Record<string, number | null>): Response {
  const entities = Object.fromEntries(
    Object.entries(counts).map(([id, count]) => [
      id,
      count === null
        ? { id, missing: '' }
        : {
            id,
            sitelinks: {
              commonswiki: {},
              ...Object.fromEntries(
                Array.from({ length: count }, (_, index) => [
                  `l${index}wiki`,
                  {},
                ]),
              ),
            },
          },
    ]),
  );

  return new Response(JSON.stringify({ entities }), { status: 200 });
}

describe('IsWikidataId and CountWikipediaSitelinks', () => {
  it('accepts item ids and counts only Wikipedia editions', () => {
    expect(IsWikidataId('Q1454288')).toBe(true);
    expect(IsWikidataId('Q0')).toBe(false);
    expect(IsWikidataId('P31')).toBe(false);
    expect(
      CountWikipediaSitelinks({
        thwiki: {},
        enwiki: {},
        commonswiki: {},
        enwikivoyage: {},
      }),
    ).toBe(2);
  });
});

describe('WikidataClientService', () => {
  let tempDir: string;
  let storageService: StorageService;
  let fetchMock: ReturnType<typeof vi.fn>;
  let client: WikidataClientService;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'mytrophy-wikidata-'));

    const settings: Record<string, string> = { STORAGE_DIR: tempDir };
    const configService = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;

    storageService = new StorageService(configService);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    client = new WikidataClientService(storageService, configService);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(tempDir, { recursive: true, force: true });
  });

  it('downloads the counts once and reads them from the cache after', async () => {
    fetchMock.mockResolvedValueOnce(Answer({ Q1: 18, Q2: 3, Q3: null }));

    const first = await client.GetSitelinks(['Q2', 'Q1', 'Q3', 'Q1', 'bad']);
    const second = await client.GetSitelinks(['Q1']);
    const [url] = fetchMock.mock.calls[0] as [string];

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(url).toContain('action=wbgetentities');
    expect(url).toContain('ids=Q1%7CQ2%7CQ3');
    expect(first.complete).toBe(true);
    expect([...first.counts]).toEqual([
      ['Q1', 18],
      ['Q2', 3],
      ['Q3', 0],
    ]);
    expect(second.counts.get('Q1')).toBe(18);
    expect(await storageService.Stat(wikidataSitelinksPath)).not.toBeNull();
  });

  it('asks 50 ids per request', async () => {
    const ids = Array.from({ length: 120 }, (_, index) => `Q${index + 1}`);

    fetchMock.mockImplementation((url: string) => {
      const asked = new URL(url).searchParams.get('ids')?.split('|') ?? [];

      return Promise.resolve(
        Answer(Object.fromEntries(asked.map((id) => [id, 1]))),
      );
    });

    const result = await client.GetSitelinks(ids);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.counts.size).toBe(120);
  });

  it('reports incomplete counts when Wikidata fails and nothing is cached', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 503 }));

    const result = await client.GetSitelinks(['Q1']);

    expect(result.complete).toBe(false);
    expect(result.counts.size).toBe(0);
  });
});
