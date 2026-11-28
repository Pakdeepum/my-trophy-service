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

  it('searches places by name and reads labels and coordinates', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ search: [{ id: 'Q1454288' }, { id: 'Q99' }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            entities: {
              Q1454288: {
                labels: { th: { value: 'วัดเจดีย์หลวง' } },
                descriptions: { en: { value: 'temple in Chiang Mai' } },
                claims: {
                  P625: [
                    {
                      mainsnak: {
                        datavalue: {
                          value: {
                            latitude: 18.7869,
                            longitude: 98.9865,
                            globe: 'http://www.wikidata.org/entity/Q2',
                          },
                        },
                      },
                    },
                  ],
                },
              },
              Q99: { labels: { en: { value: 'Somewhere' } } },
            },
          }),
          { status: 200 },
        ),
      );

    const results = await client.SearchPlaces('chedi luang', 'th');
    const searchUrl = new URL(String(fetchMock.mock.calls[0][0]));
    const entitiesUrl = new URL(String(fetchMock.mock.calls[1][0]));

    expect(searchUrl.searchParams.get('action')).toBe('wbsearchentities');
    expect(searchUrl.searchParams.get('language')).toBe('th');
    expect(entitiesUrl.searchParams.get('ids')).toBe('Q1454288|Q99');
    expect(results).toEqual([
      {
        wikidata: 'Q1454288',
        label: 'วัดเจดีย์หลวง',
        description: 'temple in Chiang Mai',
        point: [98.9865, 18.7869],
      },
      {
        wikidata: 'Q99',
        label: 'Somewhere',
        description: null,
        point: null,
      },
    ]);
  });

  it('looks a QID up directly and fails when Wikidata is down', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ entities: { Q5: { missing: '' } } }), {
        status: 200,
      }),
    );

    expect(await client.SearchPlaces(' q5 ', 'en')).toEqual([]);
    expect(
      new URL(String(fetchMock.mock.calls[0][0])).searchParams.get('action'),
    ).toBe('wbgetentities');

    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));

    await expect(client.SearchPlaces('chedi', 'en')).rejects.toThrow(
      'HTTP 503',
    );
  });
});
