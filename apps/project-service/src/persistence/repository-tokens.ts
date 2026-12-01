/**
 * DI tokens of the repositories. A storage move rebinds these tokens only.
 * `project` covers the projects and their GPX uploads (`ProjectRepository`).
 */
export const repositoryTokens = {
  project: 'projectRepository',
  model: 'modelRepository',
  wording: 'wordingRepository',
  filament: 'filamentRepository',
  landmarkModel: 'landmarkModelRepository',
} as const;
