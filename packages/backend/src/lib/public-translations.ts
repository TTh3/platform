/** Imported public text and audio. Upstream approval is not a platform language review. */
export interface TranslationCredit {
  author: string;
  license: string;
  url: string;
}
export interface TranslationAudio {
  id: string | number;
  url: string;
  speaker: string;
  license: string;
  attributionUrl: string;
  source?: 'tatoeba' | 'commons' | 'fleurs';
}
export interface PublicTranslation {
  id: string;
  source: 'tatoeba' | 'fleurs';
  sourceText: string;
  targetText: string;
  sourceLang: string;
  targetLang: string;
  sourceId: string | number;
  targetId: string | number;
  sourceUrl: string;
  targetUrl: string;
  sourceAttribution: TranslationCredit;
  targetAttribution: TranslationCredit;
  sourceAudio: TranslationAudio[];
  targetAudio: TranslationAudio[];
  sourceScript?: string | null;
  targetScript?: string | null;
  review: 'unreviewed';
  importedAt: number;
  provenance?: Record<string, unknown>;
}

const TEXT_LICENSES = new Set(['CC0', 'CC0 1.0', 'CC BY 2.0 FR', 'CC BY 4.0']);
const AUDIO_LICENSES = new Set([
  'CC0',
  'CC0 1.0',
  'CC BY 2.0',
  'CC BY 2.0 FR',
  'CC BY 2.5',
  'CC BY 3.0',
  'CC BY 4.0',
]);
export const TRANSLATION_ID = /^[a-z][a-z0-9:_-]{1,199}$/;
export const TRANSLATION_LANG = /^[a-z]{3}$/;
const LANGUAGE_NAMES: Record<string, string> = {
  eng: 'English',
  cmn: 'Mandarin Chinese',
  spa: 'Spanish',
  fra: 'French',
  deu: 'German',
  rus: 'Russian',
  jpn: 'Japanese',
  por: 'Portuguese',
  ita: 'Italian',
  kor: 'Korean',
  ara: 'Arabic',
  hin: 'Hindi',
  vie: 'Vietnamese',
  yue: 'Cantonese',
  tha: 'Thai',
};
export const translationLanguageName = (code: string) => LANGUAGE_NAMES[code] ?? code;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const identifier = (value: unknown) =>
  (typeof value === 'string' && value.length > 0 && value.length <= 200) ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
function https(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
function credit(value: unknown): value is TranslationCredit {
  return (
    object(value) &&
    nonempty(value.author) &&
    typeof value.license === 'string' &&
    TEXT_LICENSES.has(value.license) &&
    !!https(value.url)
  );
}
function media(value: unknown): value is TranslationAudio {
  if (
    !object(value) ||
    !identifier(value.id) ||
    !nonempty(value.speaker) ||
    typeof value.license !== 'string' ||
    !AUDIO_LICENSES.has(value.license) ||
    !https(value.attributionUrl)
  )
    return false;
  const url = https(value.url);
  if (!url) return false;
  return [
    'api.tatoeba.org',
    'audio.tatoeba.org',
    'tatoeba.org',
    'upload.wikimedia.org',
    'huggingface.co',
    'datasets-server.huggingface.co',
    'sayback.freeappstore.online',
  ].includes(url.hostname);
}

/** Fail closed on bad text provenance, but keep reusable text when an audio license is unusable. */
export function publicTranslations(input: unknown): PublicTranslation[] {
  if (!Array.isArray(input)) return [];
  const ids = new Set<string>();
  const result: PublicTranslation[] = [];
  for (const row of input) {
    if (
      !object(row) ||
      typeof row.id !== 'string' ||
      !TRANSLATION_ID.test(row.id) ||
      ids.has(row.id) ||
      !['tatoeba', 'fleurs'].includes(String(row.source)) ||
      !nonempty(row.sourceText) ||
      row.sourceText.length > 10_000 ||
      !nonempty(row.targetText) ||
      row.targetText.length > 10_000 ||
      typeof row.sourceLang !== 'string' ||
      !TRANSLATION_LANG.test(row.sourceLang) ||
      typeof row.targetLang !== 'string' ||
      !TRANSLATION_LANG.test(row.targetLang) ||
      row.sourceLang === row.targetLang ||
      !identifier(row.sourceId) ||
      !identifier(row.targetId) ||
      !credit(row.sourceAttribution) ||
      !credit(row.targetAttribution) ||
      !Array.isArray(row.sourceAudio) ||
      !Array.isArray(row.targetAudio) ||
      row.review !== 'unreviewed' ||
      typeof row.importedAt !== 'number' ||
      !Number.isSafeInteger(row.importedAt) ||
      row.importedAt <= 0
    )
      continue;
    const sourceUrl = https(row.sourceUrl);
    const targetUrl = https(row.targetUrl);
    const domain = row.source === 'tatoeba' ? 'tatoeba.org' : 'huggingface.co';
    if (sourceUrl?.hostname !== domain || targetUrl?.hostname !== domain) continue;
    ids.add(row.id);
    result.push({
      ...(row as unknown as PublicTranslation),
      sourceText: row.sourceText.normalize('NFC').trim(),
      targetText: row.targetText.normalize('NFC').trim(),
      sourceAudio: row.sourceAudio.filter(media),
      targetAudio: row.targetAudio.filter(media),
    });
  }
  return result.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Reverse only an explicit imported translation link; never infer a third-language chain. */
export function orientTranslation(
  entry: PublicTranslation,
  sourceLang: string,
  targetLang: string,
): PublicTranslation | null {
  if (
    (!sourceLang || entry.sourceLang === sourceLang) &&
    (!targetLang || entry.targetLang === targetLang)
  )
    return entry;
  if (
    (!sourceLang || entry.targetLang === sourceLang) &&
    (!targetLang || entry.sourceLang === targetLang)
  ) {
    return {
      ...entry,
      sourceText: entry.targetText,
      targetText: entry.sourceText,
      sourceLang: entry.targetLang,
      targetLang: entry.sourceLang,
      sourceId: entry.targetId,
      targetId: entry.sourceId,
      sourceUrl: entry.targetUrl,
      targetUrl: entry.sourceUrl,
      sourceAttribution: entry.targetAttribution,
      targetAttribution: entry.sourceAttribution,
      sourceAudio: entry.targetAudio,
      targetAudio: entry.sourceAudio,
      ...(entry.targetScript !== undefined
        ? { sourceScript: entry.targetScript }
        : { sourceScript: null }),
      ...(entry.sourceScript !== undefined
        ? { targetScript: entry.sourceScript }
        : { targetScript: null }),
    };
  }
  return null;
}
