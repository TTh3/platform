import { type Context, Hono } from 'hono';
import translationFile from '../../config/public-translations.json';
import { HttpError } from '../lib/auth.js';
import { nativeBody } from '../lib/native-companion.js';
import {
  orientTranslation,
  publicTranslations,
  TRANSLATION_ID,
  TRANSLATION_LANG,
  translationLanguageName,
} from '../lib/public-translations.js';
import type { Env } from '../types.js';

type Ctx = Context<{ Bindings: Env }>;
export const translationRoutes = new Hono<{ Bindings: Env }>();
async function rate(c: Ctx) {
  const result = await c.env.SPEECH_RATE?.limit({
    key: `translations:${c.req.header('CF-Connecting-IP') ?? 'unknown'}`,
  });
  if (result && !result.success) {
    c.header('Retry-After', '60');
    throw new HttpError(429, 'translation library read rate exceeded');
  }
}
function language(value: unknown, required = false): string {
  if (!required && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !TRANSLATION_LANG.test(value))
    throw new HttpError(400, 'use a three-letter ISO 639-3 language code');
  return value;
}
function script(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || !/^[A-Z][a-z]{3}$/.test(value))
    throw new HttpError(400, 'use a four-letter ISO 15924 script code');
  return value;
}
function languages(sourceLang: string, targetLang: string) {
  if (sourceLang && sourceLang === targetLang)
    throw new HttpError(400, 'source and target languages must differ');
}
// Exact lookup preserves punctuation/case; browsing is a literal, case-insensitive substring.
const search = (value: string) => value.normalize('NFC').toLowerCase();

translationRoutes.get('/translations', async (c) => {
  await rate(c);
  const sourceLang = language(c.req.query('sourceLang'));
  const targetLang = language(c.req.query('targetLang'));
  languages(sourceLang, targetLang);
  const sourceScript = script(c.req.query('sourceScript'));
  const targetScript = script(c.req.query('targetScript'));
  const q = (c.req.query('q') ?? '').normalize('NFC').trim();
  const source = c.req.query('source') ?? 'all';
  const hasAudio = c.req.query('hasAudio') ?? 'all';
  const cursor = c.req.query('cursor') ?? '';
  const rawLimit = c.req.query('limit') ?? '50';
  if (q.length > 1000) throw new HttpError(400, 'search is limited to 1000 characters');
  if (!['all', 'tatoeba', 'fleurs'].includes(source))
    throw new HttpError(400, 'invalid translation source');
  if (!['all', 'yes'].includes(hasAudio)) throw new HttpError(400, 'hasAudio must be all or yes');
  if (cursor && !TRANSLATION_ID.test(cursor))
    throw new HttpError(400, 'invalid translation cursor');
  if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(Number(rawLimit)) || Number(rawLimit) < 1)
    throw new HttpError(400, 'expected a positive integer limit');
  const limit = Math.min(100, Number(rawLimit));
  const catalog = publicTranslations(translationFile);
  const needle = search(q);
  const matches = catalog.flatMap((entry) => {
    if (source !== 'all' && entry.source !== source) return [];
    const oriented = orientTranslation(entry, sourceLang, targetLang);
    if (
      !oriented ||
      (sourceScript && oriented.sourceScript !== sourceScript) ||
      (targetScript && oriented.targetScript !== targetScript) ||
      (hasAudio === 'yes' && !oriented.sourceAudio.length && !oriented.targetAudio.length) ||
      (q &&
        !search(oriented.sourceText).includes(needle) &&
        !search(oriented.targetText).includes(needle))
    )
      return [];
    return [oriented];
  });
  const page = matches.filter((entry) => entry.id > cursor).slice(0, limit + 1);
  const items = page.slice(0, limit);
  const codes = new Set(catalog.flatMap((entry) => [entry.sourceLang, entry.targetLang]));
  const sourceCounts = new Map<string, number>();
  for (const entry of catalog)
    sourceCounts.set(entry.source, (sourceCounts.get(entry.source) ?? 0) + 1);
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({
    items,
    nextCursor: page.length > limit ? items[limit - 1]!.id : null,
    matchingTotal: matches.length,
    counts: {
      total: catalog.length,
      audioPairs: catalog.filter((entry) => entry.sourceAudio.length && entry.targetAudio.length)
        .length,
      sourceAudio: catalog.filter((entry) => entry.sourceAudio.length).length,
      targetAudio: catalog.filter((entry) => entry.targetAudio.length).length,
    },
    languages: [...codes].sort().map((code) => ({ code, name: translationLanguageName(code) })),
    sources: [...sourceCounts].map(([id, count]) => ({
      id,
      count,
      name: id === 'tatoeba' ? 'Tatoeba' : 'FLEURS',
    })),
    importedAt: catalog.reduce((latest, entry) => Math.max(latest, entry.importedAt), 0),
  });
});

translationRoutes.post('/translations/lookup', async (c) => {
  await rate(c);
  const body = await nativeBody(c, 128_000);
  const sourceLang = language(body.sourceLang, true);
  const targetLang = language(body.targetLang, true);
  languages(sourceLang, targetLang);
  const sourceScript = script(body.sourceScript);
  const targetScript = script(body.targetScript);
  const source = body.source ?? 'all';
  const hasAudio = body.hasAudio ?? 'all';
  if (!['all', 'tatoeba', 'fleurs'].includes(source as string))
    throw new HttpError(400, 'invalid translation source');
  if (!['all', 'yes'].includes(hasAudio as string))
    throw new HttpError(400, 'hasAudio must be all or yes');
  if (
    !Array.isArray(body.texts) ||
    body.texts.length < 1 ||
    body.texts.length > 100 ||
    body.texts.some((text) => typeof text !== 'string' || !text.trim() || text.length > 10_000)
  )
    throw new HttpError(400, 'send 1 to 100 nonempty texts, at most 10000 characters each');
  const byText = new Map<string, ReturnType<typeof publicTranslations>>();
  for (const entry of publicTranslations(translationFile)) {
    if (source !== 'all' && entry.source !== source) continue;
    const oriented = orientTranslation(entry, sourceLang, targetLang);
    if (
      !oriented ||
      (sourceScript && oriented.sourceScript !== sourceScript) ||
      (targetScript && oriented.targetScript !== targetScript) ||
      (hasAudio === 'yes' && !oriented.sourceAudio.length && !oriented.targetAudio.length)
    )
      continue;
    const matches = byText.get(oriented.sourceText) ?? [];
    matches.push(oriented);
    byText.set(oriented.sourceText, matches);
  }
  // No private text goes to a third party or into the corpus. A miss is not a generation request.
  c.header('Cache-Control', 'no-store');
  return c.json({
    results: (body.texts as string[]).map((text) => {
      const matches = byText.get(text.normalize('NFC').trim()) ?? [];
      return {
        text,
        state: matches.length ? 'found' : 'missing',
        matches: matches.slice(0, 20),
        total: matches.length,
        more: matches.length > 20,
      };
    }),
  });
});

translationRoutes.get('/translations/:id', async (c) => {
  await rate(c);
  const id = c.req.param('id');
  if (!TRANSLATION_ID.test(id)) throw new HttpError(404, 'unknown translation');
  const sourceLang = language(c.req.query('sourceLang'));
  const targetLang = language(c.req.query('targetLang'));
  languages(sourceLang, targetLang);
  const sourceScript = script(c.req.query('sourceScript'));
  const targetScript = script(c.req.query('targetScript'));
  const entry = publicTranslations(translationFile).find((entry) => entry.id === id);
  const item = entry && orientTranslation(entry, sourceLang, targetLang);
  if (
    !item ||
    (sourceScript && item.sourceScript !== sourceScript) ||
    (targetScript && item.targetScript !== targetScript)
  )
    throw new HttpError(404, 'unknown translation');
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({ item });
});
