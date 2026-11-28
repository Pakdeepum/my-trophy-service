import { storageAreas } from './storage.service.js';

/**
 * Storage path of the Wikidata sitelink cache (QID -> sitelink count and
 * when it was fetched), shared by every building layer.
 */
export const wikidataSitelinksPath = `${storageAreas.wikidata}/sitelinks.json`;
