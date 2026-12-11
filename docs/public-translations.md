# Public translations and human audio

Open [Library → Translations](https://freeappstore.online/app/translations) without
signing in. The Library navigation combines this view with the existing public
[Audio collection](https://freeappstore.online/app/audio-library).

The first snapshot contains 2,470 direct Tatoeba translation pairs: 970 English–
Mandarin pairs and 300 each for English–Spanish, French, German, Russian and
Japanese. The API can reverse each direct pair. These are imported examples,
not coverage of the whole Tatoeba corpus or a general translation service.

Recordings are human speech. Some Tatoeba pairs have licensed recordings; a small
number of Mandarin pronunciations are matched from Wikimedia Commons. Each text
and recording retains its own source credit and license. Text and audio have
independent rights. Unlicensed, non-commercial and share-alike audio is excluded
from this first import. Empty audio arrays mean that no eligible recording was
imported, not that audio exists for every translated text.

Every imported pair is **Not yet reviewed** by FreeAppStore. A direct upstream
translation link and a reusable license do not establish translation accuracy.
The Tatoeba API supplies the current sentence owner; that name is recorded for
attribution with the original sentence page, rather than asserted to be a
verified original author. Speakers are identified separately.

## Browse from an app

```ts
const response = await fetch(
  'https://api.freeappstore.online/v1/translations?sourceLang=eng&targetLang=cmn&hasAudio=yes&limit=50',
);
if (!response.ok) throw new Error(`Translation library: ${response.status}`);
const page = await response.json();
// page.items: source/target text, source IDs, credits, licenses, and audio arrays.
// Keep filters unchanged and pass page.nextCursor to read the next page.
```

`GET /v1/translations` accepts:

- `sourceLang`, `targetLang`: optional three-letter ISO 639-3 codes such as `eng`,
  `cmn`, `spa`, `fra`, `deu`, `rus`, `jpn`. Languages must differ when both are set.
- `sourceScript`, `targetScript`: optional ISO 15924 script codes such as `Hans`
  or `Hant`. Entries without the requested script are excluded.
- `q`: literal substring search across either text, case insensitive; up to
  1,000 characters. Browsing search is separate from exact app lookup.
- `hasAudio`: `all` (default) or `yes` (at least one side has eligible audio).
- `source`: `all` or `tatoeba` for the initial dataset. The schema also supports
  a future `fleurs` adapter; no FLEURS records are included in the first snapshot.
- `cursor`: the previous `nextCursor`; `limit`: default 50, maximum 100.

The response is `{ items, nextCursor, matchingTotal, counts, languages, sources,
importedAt }`. Totals count imported original pairs, independently of filters and
display direction. `counts.sourceAudio`/`targetAudio` count pairs with audio on
that side in their original import direction; `audioPairs` counts pairs with
audio on both sides. `matchingTotal` counts current filter matches before paging.

Each item contains `id`, `source`, `sourceText`, `targetText`, `sourceLang`,
`targetLang`, optional scripts, source IDs/URLs, separate `sourceAttribution` and
`targetAttribution`, `sourceAudio`, `targetAudio`, `review`, and `importedAt`.
Each recording has `id`, `url`, `speaker`, `license`, `attributionUrl`, and optional
source/provenance fields. Preserve these credits when presenting or downloading
recordings. Original audio stays with its provider; FreeAppStore serves the
imported metadata. Audio availability can change at the provider.

`GET /v1/translations/:id` refreshes one pair. Optional language/script parameters
select its orientation. Unknown or ineligible IDs return 404. Reads are public,
rate limited (429 with `Retry-After`), and cached for 60 seconds.

## Exact lookup

```ts
const response = await fetch('https://api.freeappstore.online/v1/translations/lookup', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sourceLang: 'eng', targetLang: 'cmn', targetScript: 'Hans',
    texts: ['Good morning!', 'A phrase missing from the snapshot.'],
  }),
});
if (!response.ok) throw new Error(`Translation lookup: ${response.status}`);
const { results } = await response.json();
// [{ text, state: 'found' | 'missing', matches, total, more }]
```

Lookup requires both languages, accepts 1–100 nonempty texts of at most 10,000
characters each, and limits the full request body to 128,000 bytes. It normalizes
Unicode to NFC and trims the source text, preserving case, punctuation and
internal spacing. A result contains up to 20 exact direct-pair alternatives;
`total` and `more` disclose additional matches. Optional `source` and `hasAudio`
filters use the same values as browsing and apply before the 20-result limit;
`total` counts the filtered matches. Browse to page through them.

Lookup reads the local snapshot, performs no upstream request, stores no submitted
text, and sends `Cache-Control: no-store`. A missing result is explicit: this API
does not submit an LLM or TTS generation job.

## Import and refresh

Implementation: `packages/backend/src/routes/translations.ts` and
`lib/public-translations.ts`. Data lives in `config/public-translations.json`;
`public-translations.meta.json` records request URLs, response hashes, source
counts, importer digest and attribution limitations. The adjacent license notice
keeps third-party material separate from the implementation's MIT license.

```sh
python3 scripts/import-public-translations.py --self-test
python3 scripts/import-public-translations.py --snapshot-dir /tmp/public-translations-snapshot
```

The importer has a bounded page budget, fetches metadata only, follows direct
translation links, excludes upstream unapproved/orphaned text, and applies an
explicit license allowlist. Reproduce a capture with `--offline`, the same
snapshot directory and the recorded `--imported-at` value. Commons enrichment
uses a pinned Sayback manifest, matching exact spoken text while ignoring only
terminal punctuation, NFC normalization and surrounding whitespace. Case is
preserved; recordings are labeled `source: 'commons'` and retain their original
recorded text, speaker, license and match rule.

The weekly **Refresh public translations** workflow runs the importer and tests,
commits the new snapshot directly to main, then dispatches the gated backend
deployment. It can also be run manually. Online imports fetch fresh metadata;
only `--offline` reuses captured responses. Failed imports, empty results and
results missing a configured language pair leave the prior catalog in service. The source remains a bounded sample, refreshed for upstream changes;
the workflow does not claim to mirror the complete upstream corpus.

Source documentation: [Tatoeba downloads](https://tatoeba.org/en/downloads),
[Tatoeba API](https://api.tatoeba.org/), and
[Lingua Libre licenses](https://commons.wikimedia.org/wiki/Help:Lingua_Libre/RecordWizard_manual/en).
