#!/usr/bin/env python3
"""Bounded Tatoeba metadata import for #970; never downloads audio.

python3 scripts/import-public-translations.py --snapshot-dir /tmp/fas-translations
Replay the exact captured responses with --offline and the same --imported-at
(recorded in public-translations.meta.json). No reverse entries are emitted.
Online runs always fetch fresh metadata; --offline reads only saved snapshots.
Snapshots are cached outside git; response URLs and SHA-256 digests are written
to the metadata sidecar. Preserve the snapshot directory for offline replay.
The API's owner is current owner, not a verified original author/history chain.
Tatoeba supplies an external-reuse download_url for each accepted recording; the
known singular API path is corrected to the documented plural path, retaining
suppliedUrl. Missing links are never fabricated. Playback availability is not guaranteed by metadata.
"""
import argparse
import collections
import contextlib
import io
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import hashlib
import json
import re
import unicodedata
from pathlib import Path
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
API = 'https://api.tatoeba.org'
ALLOW = {'CC0', 'CC0 1.0', 'CC BY 2.0 FR', 'CC BY 2.0', 'CC BY 2.5', 'CC BY 3.0', 'CC BY 4.0'}
QUOTAS = {'cmn': 1000, 'spa': 300, 'fra': 300, 'deu': 300, 'rus': 300, 'jpn': 300}
MAX_RESPONSE = 4_000_000
EXTRA_QUERIES = ['hello', 'thanks', 'yes', 'no', 'goodbye', 'water', 'coffee', 'good', 'hot', 'cold', 'tired', 'enough']
HUMAN_MANIFEST = 'https://raw.githubusercontent.com/freeappstore-online/sayback/9d99ea0d39939c07ba5897f4f377ee742f23cd0c/web/src/audio/human.json'

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def license_of(obj):
    a, b = obj.get('license'), obj.get('licence')
    if a is not None and b is not None and a != b:
        return None
    value = a if a is not None else b
    return value if value in ALLOW else None

def safe_url(value):
    if not isinstance(value, str):
        return False
    p = urllib.parse.urlsplit(value)
    return p.scheme == 'https' and bool(p.hostname) and not p.username and not p.password

def audios(sentence):
    result = []
    for a in sentence.get('audios', []):
        license = license_of(a)
        if (not license or not a.get('author') or not isinstance(a.get('id'), int)
                or not safe_url(a.get('download_url')) or not safe_url(a.get('attribution_url'))):
            continue
        # Only explicit provider links on its own host, never invent a playable URL.
        if urllib.parse.urlsplit(a['download_url']).hostname != 'api.tatoeba.org':
            continue
        url = a['download_url'].replace('/v1/audio/', '/v1/audios/')
        result.append({'id': str(a['id']), 'url': url, 'suppliedUrl': a['download_url'], 'speaker': a['author'],
                       'license': license, 'attributionUrl': a['attribution_url']})
    return sorted(result, key=lambda a: a['id'])

def valid_sentence(s):
    return (isinstance(s.get('id'), int) and s.get('owner') and
            s.get('is_unapproved') is False and license_of(s) and
            isinstance(s.get('text'), str) and 1 <= len(s['text']) <= 240)

def pair(s, t, language, imported_at):
    if (not valid_sentence(s) or not valid_sentence(t) or t.get('is_direct') is not True
            or s.get('lang') != 'eng' or t.get('lang') != language):
        return None
    result = {'id': f"tatoeba:{s['id']}:{t['id']}", 'source': 'tatoeba',
              'sourceText': s['text'], 'targetText': t['text'], 'sourceLang': 'eng',
              'targetLang': language, 'sourceId': str(s['id']), 'targetId': str(t['id']),
              'review': 'unreviewed', 'importedAt': imported_at}
    for prefix, sentence in [('source', s), ('target', t)]:
        url = f"https://tatoeba.org/en/sentences/show/{sentence['id']}"
        result[prefix + 'Url'] = url
        result[prefix + 'Attribution'] = {'author': sentence['owner'], 'license': license_of(sentence), 'url': url}
        result[prefix + 'Audio'] = audios(sentence)
        if sentence.get('script'):
            result[prefix + 'Script'] = sentence['script']
    return result


def spoken_text(text):
    return re.sub(r'[.,!?。！？]+$', '', unicodedata.normalize('NFC', text).strip())

def commons_audio_url(source_url):
    name = urllib.parse.unquote(source_url.split('File:')[1]).replace(' ', '_')
    hashed = hashlib.md5(name.encode()).hexdigest()  # Wikimedia storage routing, not integrity.
    return 'https://upload.wikimedia.org/wikipedia/commons/' + hashed[0] + '/' + hashed[:2] + '/' + urllib.parse.quote(name, safe='')

def enrich_commons(rows, manifest):
    index = {}
    for key, recording in sorted(manifest.items()):
        license = license_of(recording)
        url = recording.get('sourceUrl')
        if not license or not safe_url(url) or not recording.get('speaker') or not re.fullmatch(r'[a-z0-9-]+', key):
            continue
        if urllib.parse.urlsplit(url).hostname != 'commons.wikimedia.org':
            continue
        title = urllib.parse.unquote(url.split('File:')[-1]).replace('_', ' ')
        match = re.fullmatch(r'LL-Q\d+ \((eng|cmn)\)-[^-]+-(.+)\.(?:wav|flac|ogg|mp3)', title)
        if not match:
            continue
        lang, text = match.groups()
        index.setdefault((lang, spoken_text(text)), []).append({
            'id': 'commons:' + key, 'url': commons_audio_url(url),
            'speaker': recording['speaker'], 'license': license, 'attributionUrl': url,
            'source': 'commons', 'sourceManifestUrl': HUMAN_MANIFEST, 'recordedText': text,
            'match': 'exact spoken words; final punctuation ignored'})
    for entry in rows:
        for side in ['source', 'target']:
            matches = index.get((entry[side+'Lang'], spoken_text(entry[side+'Text'])), [])
            entry[side+'Audio'].extend(matches)

def fetch(url, cache, offline, requests):
    parsed = urllib.parse.urlsplit(url)
    if url != HUMAN_MANIFEST and (parsed.scheme != 'https' or parsed.hostname != 'api.tatoeba.org' or parsed.path != '/v1/sentences'):
        raise ValueError('Unexpected paging URL')
    path = cache / (digest(url.encode()) + '.json')
    if offline:
        if not path.exists():
            raise RuntimeError(f'Missing snapshot: {path}')
        raw = path.read_bytes()
    else:
        for attempt in range(4):
            try:
                request = urllib.request.Request(url, headers={'User-Agent': 'FreeAppStore-public-translations/1.0 (metadata seed; issue 970)'})
                with urllib.request.urlopen(request, timeout=45) as r:
                    raw = r.read(MAX_RESPONSE + 1)
                if len(raw) > MAX_RESPONSE:
                    raise ValueError('Metadata response exceeds bound')
                path.write_bytes(raw)
                break
            except (urllib.error.URLError, TimeoutError):
                if attempt == 3:
                    raise
                time.sleep(2 ** attempt)
        time.sleep(.25)
    requests.append({'url': url, 'sha256': digest(raw), 'bytes': len(raw)})
    return json.loads(raw)

def run(args):
    cache = Path(args.snapshot_dir)
    cache.mkdir(parents=True, exist_ok=True)
    imported_at = args.imported_at if args.imported_at is not None else int(time.time() * 1000)
    requests, entries, stats = [], {}, {}
    for lang, quota in QUOTAS.items():
        params = {'lang': 'eng', 'sort': '-created', 'word_count': '2-20',
                  'is_unapproved': 'no', 'is_orphan': 'no', 'license': 'CC BY 2.0 FR,CC0 1.0',
                  'trans:lang': lang, 'trans:is_direct': 'yes', 'trans:is_unapproved': 'no',
                  'trans:is_orphan': 'no', 'include': 'audios', 'showtrans': 'matching',
                  'limit': 100}
        url = API + '/v1/sentences?' + urllib.parse.urlencode(params)
        seen, count = set(), 0
        for page in range(args.max_pages):
            if not url or url in seen or count >= quota:
                break
            seen.add(url)
            data = fetch(url, cache, args.offline, requests)
            for s in data['data']:
                for t in s.get('translations', []):
                    entry = pair(s, t, lang, imported_at)
                    if entry and entry['id'] not in entries and count < quota:
                        entries[entry['id']] = entry
                        count += 1
            print(f'{lang}: page {page+1}, pairs {count}/{quota}', flush=True)
            url = data.get('paging', {}).get('next') if data.get('paging', {}).get('has_next') else None
        stats[lang] = count
    # Small greeting/vocabulary supplement; retain only provider direct links.
    for query in EXTRA_QUERIES:
        params = {'lang': 'eng', 'sort': 'relevance' if query in EXTRA_QUERIES[:7] else 'words', 'q': query, 'word_count': '1-3',
                  'is_unapproved': 'no', 'is_orphan': 'no', 'trans:lang': 'cmn',
                  'trans:is_direct': 'yes', 'trans:is_unapproved': 'no',
                  'trans:is_orphan': 'no', 'include': 'audios', 'showtrans': 'matching', 'limit': 50}
        data = fetch(API + '/v1/sentences?' + urllib.parse.urlencode(params), cache, args.offline, requests)
        for source in data['data']:
            for target in source.get('translations', []):
                entry = pair(source, target, 'cmn', imported_at)
                if entry and entry['id'] not in entries:
                    entries[entry['id']] = entry
                    stats['cmn'] += 1
    human_manifest = fetch(HUMAN_MANIFEST, cache, args.offline, requests)
    enrich_commons(entries.values(), human_manifest)
    rows = sorted(entries.values(), key=lambda e: (e['targetLang'], int(e['sourceId']), int(e['targetId'])))
    if not rows:
        raise RuntimeError('Refusing to publish an empty translation catalog')
    covered = {(row['sourceLang'], row['targetLang']) for row in rows}
    missing = [f'eng-{lang}' for lang in QUOTAS if ('eng', lang) not in covered]
    if missing:
        raise RuntimeError('Refusing to publish catalog missing configured language pairs: ' + ', '.join(missing))
    raw = (json.dumps(rows, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
    output = Path(args.output)
    temporary = output.with_name(output.name + '.tmp')
    temporary.write_bytes(raw)
    temporary.replace(output)
    audio_stats = {lang: {'pairs': stats[lang], 'sourceAudioPairs': sum(bool(e['sourceAudio']) for e in rows if e['targetLang'] == lang),
                         'targetAudioPairs': sum(bool(e['targetAudio']) for e in rows if e['targetLang'] == lang),
                         'bothAudioPairs': sum(bool(e['sourceAudio']) and bool(e['targetAudio']) for e in rows if e['targetLang'] == lang)} for lang in QUOTAS}
    meta = {'schemaVersion': 1, 'source': 'https://api.tatoeba.org/openapi.json', 'importedAt': imported_at,
            'sha256': digest(raw), 'bytes': len(raw), 'pairs': len(rows), 'coverage': audio_stats,
            'uniqueSentences': len({e[k] for e in rows for k in ['sourceId', 'targetId']}),
            'pairsWithAudio': sum(bool(e['sourceAudio'] or e['targetAudio']) for e in rows),
            'uniqueAudio': len({a['id'] for e in rows for side in ['sourceAudio', 'targetAudio'] for a in e[side]}),
            'importerSha256': digest(Path(__file__).read_bytes()),
            'licenseAllowlist': sorted(ALLOW), 'maxPagesPerLanguage': args.max_pages, 'supplementaryQueries': EXTRA_QUERIES,
            'requests': requests, 'metadataBytes': sum(r['bytes'] for r in requests), 'commonsManifest': HUMAN_MANIFEST,
            'commonsAudioReferences': sum(a.get('source') == 'commons' for e in rows for side in ['sourceAudio', 'targetAudio'] for a in e[side]),
            'attributionBasis': 'Sentence owner returned by Tatoeba API; not independently verified original author. Audio author is returned recording contributor.',
            'limitations': ['Unreviewed imported direct links, not independently verified translations.',
                            'Bounded oldest-first sample plus twelve short greeting/vocabulary queries; not a curated or exhaustive everyday phrasebook.',
                            'Audio metadata only; plural /v1/audios route follows OpenAPI (supplied singular route is broken); only sample playback checked.',
                            'Empty audio arrays mean no eligible recording in this snapshot.',
                            'No reverse duplicate entries; consumers may reverse pairs.',
                            'Commons enrichment ignores only terminal .,!?, Chinese equivalents, NFC and trim; preserves case and all other text.',
                            'Tatoeba current owner may differ from original sentence author.']}
    output.with_suffix('.meta.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({k:v for k,v in meta.items() if k != 'requests'}, ensure_ascii=False, indent=2))

class ImportTests(unittest.TestCase):
    def test_online_refreshes_cached_licenses(self):
        url = API + '/v1/sentences?lang=eng&sort=words'
        old = b'{"license":"CC0 1.0"}'
        fresh = b'{"license":"PROBLEM"}'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            snapshot = cache / (digest(url.encode()) + '.json')
            snapshot.write_bytes(old)
            requests = []
            with patch.object(urllib.request, 'urlopen', return_value=io.BytesIO(fresh)) as network, patch.object(time, 'sleep'):
                result = fetch(url, cache, False, requests)
            network.assert_called_once()
            self.assertEqual(result['license'], 'PROBLEM')
            self.assertIsNone(license_of(result))
            self.assertEqual(snapshot.read_bytes(), fresh)
            self.assertEqual(requests[0]['sha256'], digest(fresh))

    def test_online_failure_does_not_fall_back_to_cache(self):
        url = API + '/v1/sentences?lang=eng&sort=words'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            snapshot = cache / (digest(url.encode()) + '.json')
            snapshot.write_text('{"license":"CC0 1.0"}')
            with patch.object(urllib.request, 'urlopen', side_effect=urllib.error.URLError('unavailable')), patch.object(time, 'sleep'):
                with self.assertRaises(urllib.error.URLError):
                    fetch(url, cache, False, [])

    def test_offline_reads_cache_and_never_network(self):
        url = API + '/v1/sentences?lang=eng&sort=words'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            snapshot = cache / (digest(url.encode()) + '.json')
            snapshot.write_text('{"license":"CC0 1.0"}')
            with patch.object(urllib.request, 'urlopen') as network:
                self.assertEqual(fetch(url, cache, True, [])['license'], 'CC0 1.0')
                snapshot.unlink()
                with self.assertRaisesRegex(RuntimeError, 'Missing snapshot'):
                    fetch(url, cache, True, [])
            network.assert_not_called()

    def catalog_fixture(self, url, omitted):
        if url == HUMAN_MANIFEST:
            return {}
        language = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)['trans:lang'][0]
        if language in omitted:
            return {'data': [], 'paging': {'has_next': False}}
        source = {'id': 1, 'owner': 'alice', 'is_unapproved': False, 'license': 'CC0 1.0', 'text': 'Hello', 'lang': 'eng'}
        target = dict(source, id=100+list(QUOTAS).index(language), text='Translated', lang=language, is_direct=True)
        return {'data': [dict(source, translations=[target])], 'paging': {'has_next': False}}

    def test_rejected_catalog_preserves_seed_and_metadata(self):
        # Cover total emptiness and a single missing configured language, without
        # imposing a numeric minimum on otherwise valid bounded samples.
        for omitted in [set(QUOTAS), {'jpn'}]:
            with self.subTest(omitted=omitted), tempfile.TemporaryDirectory() as directory:
                output = Path(directory) / 'seed.json'
                metadata = output.with_suffix('.meta.json')
                output.write_bytes(b'previous seed')
                metadata.write_bytes(b'previous metadata')
                args = SimpleNamespace(snapshot_dir=directory, imported_at=123, max_pages=1, output=str(output), offline=False)
                def fixture(url, *unused):
                    return self.catalog_fixture(url, omitted)
                with patch.dict(globals(), {'fetch': fixture, 'EXTRA_QUERIES': []}), contextlib.redirect_stdout(io.StringIO()):
                    with self.assertRaisesRegex(RuntimeError, 'empty translation catalog|missing configured language pairs: eng-jpn'):
                        run(args)
                self.assertEqual(output.read_bytes(), b'previous seed')
                self.assertEqual(metadata.read_bytes(), b'previous metadata')
                self.assertFalse(output.with_name(output.name+'.tmp').exists())

    def test_small_complete_catalog_and_offline_replay(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'seed.json'
            args = SimpleNamespace(snapshot_dir=directory, imported_at=123, max_pages=1, output=str(output), offline=False)
            def network(request, timeout):
                return io.BytesIO(json.dumps(self.catalog_fixture(request.full_url, set())).encode())
            with patch.dict(globals(), {'EXTRA_QUERIES': []}), patch.object(urllib.request, 'urlopen', side_effect=network), patch.object(time, 'sleep'), contextlib.redirect_stdout(io.StringIO()):
                run(args)
                first = output.read_bytes()
                first_meta = output.with_suffix('.meta.json').read_bytes()
                self.assertEqual(len(json.loads(first)), len(QUOTAS))
                args.offline = True
                with patch.object(urllib.request, 'urlopen') as offline_network:
                    run(args)
                offline_network.assert_not_called()
                self.assertEqual(output.read_bytes(), first)
                self.assertEqual(output.with_suffix('.meta.json').read_bytes(), first_meta)

    def test_license_allowlist(self):
        for value in ['', None, 'PROBLEM', 'CC BY-SA 4.0', 'CC BY-NC-ND 3.0', 'CC BY 4.0 garbage']:
            self.assertIsNone(license_of({'license': value}))
        for value in ALLOW:
            self.assertEqual(license_of({'licence': value}), value)
        self.assertIsNone(license_of({'license':'CC0 1.0', 'licence':'CC BY-SA 4.0'}))
    def test_commons_match(self):
        rows = [{'sourceLang':'eng', 'sourceText':'Polish.', 'sourceAudio':[], 'targetLang':'cmn', 'targetText':'是。', 'targetAudio':[]}]
        manifest = {'to-be-zh': {'licence':'CC0', 'speaker':'CanonNi', 'sourceUrl':'https://commons.wikimedia.org/wiki/File:LL-Q9192_(cmn)-CanonNi-是.wav'},
                    'polish-en': {'licence':'CC0', 'speaker':'A', 'sourceUrl':'https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-A-polish.wav'},
                    'bad-zh': {'licence':'CC BY-SA 4.0', 'speaker':'A', 'sourceUrl':'https://commons.wikimedia.org/wiki/File:LL-Q9192_(cmn)-A-是.wav'}}
        enrich_commons(rows, manifest)
        self.assertEqual(rows[0]['sourceAudio'], [])
        self.assertEqual(len(rows[0]['targetAudio']), 1)
        self.assertEqual(rows[0]['targetAudio'][0]['source'], 'commons')
        self.assertTrue(rows[0]['targetAudio'][0]['url'].startswith('https://upload.wikimedia.org/'))
        self.assertNotEqual(spoken_text('是？吗'), spoken_text('是吗'))

    def test_direct_only_and_audio_independent(self):
        s = {'id':1, 'text':'Hello.', 'lang':'eng', 'owner':'alice', 'license':'CC BY 2.0 FR', 'is_unapproved':False}
        t = dict(s, id=2, text='你好。', lang='cmn', script='Hans', is_direct=True)
        self.assertIsNotNone(pair(s,t,'cmn',123))
        self.assertIsNone(pair(s,dict(t,is_direct=False),'cmn',123))
        self.assertIsNone(pair(s,dict(t,is_unapproved=True),'cmn',123))
        self.assertIsNone(pair(s,dict(t,owner=None),'cmn',123))
        self.assertIsNone(pair(s,dict(t,license='PROBLEM'),'cmn',123))
        a = {'id':5,'author':'bob','licence':'CC0 1.0','attribution_url':'https://tatoeba.org/user/profile/bob','download_url':API+'/v1/audio/5/file'}
        t['audios'] = [a,dict(a,id=6,licence='CC BY-SA 4.0'),dict(a,id=7,licence='')]
        row = pair(s,t,'cmn',123)
        self.assertEqual(len(row['targetAudio']),1)
        self.assertEqual(row['sourceAudio'],[])
        self.assertEqual(row['targetScript'],'Hans')
        self.assertEqual(row['review'],'unreviewed')
        self.assertEqual(row['targetAudio'][0]['url'], API+'/v1/audios/5/file')
        self.assertEqual(row['targetAudio'][0]['suppliedUrl'], API+'/v1/audio/5/file')
        self.assertEqual(audios(dict(t,audios=[dict(a,attribution_url='http://example.com')])),[])
        self.assertEqual(audios(dict(t,audios=[dict(a,download_url=None)])),[])

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default=str(ROOT/'packages/backend/config/public-translations.json'))
    parser.add_argument('--snapshot-dir', default='/tmp/fas-public-translations-snapshot')
    parser.add_argument('--offline', action='store_true')
    parser.add_argument('--imported-at', type=int)
    parser.add_argument('--max-pages', type=int, default=12)
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        unittest.main(argv=[__file__])
    else:
        if not 1 <= args.max_pages <= 12:
            parser.error('--max-pages must be 1..12 (85 requests / 340 MB hard maximum)')
        run(args)
