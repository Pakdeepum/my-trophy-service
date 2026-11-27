/**
 * DI tokens of the repositories. The PostgreSQL move rebinds these tokens only.
 */
export const repositoryTokens = {
  project: 'projectRepository',
  gpxFile: 'gpxFileRepository',
  wording: 'wordingRepository',
} as const;
