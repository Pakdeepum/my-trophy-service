/**
 * UI languages.
 */
export const languages = ['th', 'en'] as const;

export type Language = (typeof languages)[number];

/**
 * Text of one wording key in every language.
 */
export type WordingEntry = Record<Language, string>;

/**
 * All wordings: `{ "<key>": { th, en } }`. Shape of `db/wordings.json`.
 */
export type WordingMap = Record<string, WordingEntry>;
