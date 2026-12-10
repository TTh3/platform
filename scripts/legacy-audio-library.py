#!/usr/bin/env python3
"""Reproduce the public legacy audio catalog from pinned, read-only app sources.

Usage: python3 scripts/legacy-audio-library.py [--apps-root ../apps] [--verify]
Requires Python 3.10+, git, and Node 22. No compilation or audio generation.
Only writes --output (default packages/backend/config/legacy-audio-library.json).
Books manifest and recursive HF tree are downloaded at an immutable revision;
raw dataset audio is NOT downloaded, except small range probes with --verify.
Bundled audio is hashed from git blobs. sha256 always means audio bytes, never
git object IDs, Xet hashes, or ETags. Unknown digests/durations/voices are null.

Schema: array of {id,appId,key,text,textChars,url,metaUrl?,sha256,model,
modelVersion,voice,language,durationMs,review,unreviewed,qualityWarning?,provenance}.
Text is a <=500 character preview; textChars counts full source Unicode chars.
Provenance pins source/manifest revisions and explains hash and review evidence.
Unreviewed means no listening approval is asserted; it is not an AI quality label.
This is an external URL index, not a redistribution license grant.

IMPORTANT: digest overlap with generation_artifacts is NOT checked here. The
backend must exclude legacy rows whose non-null sha256 matches accepted audio.
Do not deduplicate by key/text: distinct historical voices/encodings are assets.
Poetry is deliberately excluded: its shelf recordings vendor accepted artifacts.
Human paths in Sayback and Hanzi are allowlist-excluded, as is Books silence.wav.
See AUDITED_EXCLUSIONS and UNVERIFIED_GAPS for the additional source scan.
App repositories must contain the pinned commits (including SAYBACK_RENDER).
--verify checks sample URLs per voice/collection, not every hosted audio object.
"""

import argparse
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

PINS = {
    'books': '809606feaf0ee0580d2daec35e3e0497292a3866',
    'sayback': '9d99ea0d39939c07ba5897f4f377ee742f23cd0c',
    'dialogue': '5d6002e4b6bc21ae5bb52ef91351f921c4d61436',
    'hanzi-practice': '197c92564b3c4c552bf3ffa77a15ee37dd8d2465',
}
SAYBACK_RENDER = '82ca252dd66b3152c855e7df1a7048930d452bbf'
HF_REV = 'aef27a24450af82435dbd996e190f93b4e3ad115'
HF_REPO = 'serge-ivo/books-audio'
HF_BASE = f'https://huggingface.co/datasets/{HF_REPO}/resolve/{HF_REV}/'
DEDUP = 'Not checked against generation_artifacts; exclude matching accepted audio sha256 at integration/runtime'

# Source audit on 2026-12-11. These are exclusions, not additional catalog rows.
AUDITED_EXCLUSIONS = {
    'poetry': {
        'evidence': 'web/src/audio/recordings.ts: 15 Kokoro shelf recordings vendor accepted community-set narrations',
        'reason': 'Known platform duplicates; human readings also excluded',
    },
    'karaoke': {
        'sourceRevision': '3e774efc8d87d0562d2ca52ec0b399bcb129f305',
        'evidence': 'README.md, scripts/build-presets.py, web/src/data/presets.json',
        'reason': '9 WAVs are instrumental hymn/practice backing tracks; deterministic additive synthesis, no sung voices or AI narration',
    },
    'radio': {
        'sourceRevision': '67c2cd7cc7c5ebc88d03c5497f4f2990f8afa217',
        'evidence': 'web/src/data/curated-stations.json; web/e2e/fixture.wav',
        'reason': 'External radio streams and one non-public test WAV; no legacy AI narration manifest found in quick source scan',
    },
    'language': {
        'sourceRevision': '281bf369c92ca7cd2409e8b6e321f12c88be8673',
        'evidence': 'web/public/audio/README.txt; docs/AUDIO.md',
        'reason': 'hello-reference.wav is a human recording by Dvortygirl; generated speech uses platform shared-speech renditions, not legacy copies',
    },
    'books-pipeline': {
        'sourceRevision': '41a23004dccada3e356db5f1a9e7a165bd15432a',
        'evidence': 'edition/config.json audio.dataset = serge-ivo/books-audio',
        'reason': 'Same English external dataset as Books; no second copy indexed; silence.wav excluded',
    },
}
UNVERIFIED_GAPS = {
    'libros': {
        'sourceRevision': 'ce33f68f7ed7ab87f61141355567b2de0a47f6a6',
        'evidence': 'edition/config.json declares serge-ivo/books-audio-es, Kokoro voice ef_dora',
        'urls': ['https://huggingface.co/api/datasets/serge-ivo/books-audio-es',
                 'https://huggingface.co/datasets/serge-ivo/books-audio-es/resolve/main/manifest.json'],
        'result': 'Both unauthenticated requests returned 401 on 2026-12-11; cannot distinguish absent/private/restricted source; no audio indexed',
    },
    'books-title-sha256': '1703 small non-LFS title files lack LFS SHA-256; null instead of git blob SHA-1; raw dataset not downloaded',
    'hosted-coverage': 'Sample media verified; not a full-object reachability or digest audit of all 7760 hosted URLs',
    'platform-overlap': 'Read-only spot audit of declared Books/Sayback/Dialogue sets (197/12860/549 artifacts) found zero legacy digest matches on 2026-12-11; not all platform sets and not unhashed titles. Backend must still deduplicate against all accepted sha256.',
}


def git(repo, *args):
    return subprocess.check_output(['git', '-C', str(repo), *args])


class Source:
    def __init__(self, root, app):
        self.app, self.repo, self.rev = app, root / app, PINS[app]
        raw = git(self.repo, 'ls-tree', '-rz', '--full-tree', self.rev)
        self.tree = {}
        for row in raw.split(b'\0'):
            if row:
                info, path = row.split(b'\t', 1)
                self.tree[path.decode()] = info.split()[2].decode()

    def read(self, path, rev=None):
        return git(self.repo, 'show', f'{rev or self.rev}:{path}')

    def json(self, path, rev=None):
        return json.loads(self.read(path, rev))

    def hashes(self, paths):
        # One git process, bounded to bundled files; no remote media downloads.
        with tempfile.TemporaryFile() as result:
            subprocess.run(['git', '-C', str(self.repo), 'cat-file', '--batch'],
                                  input=('\n'.join(self.tree[p] for p in paths) + '\n').encode(),
                                  stdout=result, check=True)
            result.seek(0)
            hashes = {}
            for path in paths:
                header = result.readline().split()
                assert len(header) == 3 and header[1] == b'blob', (path, header)
                data = result.read(int(header[2]))
                assert result.read(1) == b'\n'
                hashes[path] = hashlib.sha256(data).hexdigest()
            return hashes

    def provenance(self, **extra):
        return dict(sourceRepository=f'freeappstore-online/{self.app}',
                    sourceRevision=self.rev, deduplication=DEDUP, **extra)


def request(url, range_probe=False):
    headers = {'User-Agent': 'Mozilla/5.0 (FreeAppStore public audio inventory)'}
    if range_probe:
        headers['Range'] = 'bytes=0-31'
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30)


def remote_json(url):
    with request(url) as response:
        return json.load(response)


def hf_tree():
    url = f'https://huggingface.co/api/datasets/{HF_REPO}/tree/{HF_REV}?recursive=true&limit=1000'
    result = {}
    while url:
        with request(url) as response:
            result.update({e['path']: e for e in json.load(response) if e['type'] == 'file'})
            link = re.search(r'<([^>]+)>; rel="next"', response.headers.get('Link', ''))
            url = link[1] if link else None
    return result


def entry(app, key, text, url, voice, duration, provenance, sha256=None,
          version='v1.0', language='zh', **extra):
    return dict(id=f'legacy:{app}:{key}', appId=app, key=key, text=text[:500],
                textChars=len(text), url=url, sha256=sha256, model='kokoro',
                modelVersion=version, voice=voice, language=language,
                durationMs=duration, review='unreviewed', unreviewed=True,
                provenance={**provenance, 'textTruncated': len(text) > 500}, **extra)


def books(source):
    manifest = remote_json(HF_BASE + 'manifest.json')
    tree = hf_tree()
    # Reuse the exact pinned title transform, in an isolated temporary directory.
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        for path in source.tree:
            if path == 'scripts/audio/segments.py' or (path.startswith('scripts/catalog/languages/') and path.endswith('.py')):
                dest = work / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(source.read(path))
        sys.path.insert(0, str(work / 'scripts/audio'))
        from segments import spoken_title
        out = []
        for voice, shelf in manifest.items():
            if voice == 'extras':
                continue
            for slug, durations in shelf.items():
                catalog = f'edition/texts/{slug}.json'
                book = source.json(catalog)
                extras = manifest.get('extras', {}).get(voice, {}).get(slug, {})
                revision = book.get('narrationRevision')
                assert not revision or extras.get('textRevision') == revision, slug
                folder = f'{voice}/{slug}' + (f'/{revision}' if revision else '')
                for i, seconds in enumerate(durations):
                    if seconds is None:
                        continue
                    chapter = book['chapters'][i]
                    titles = extras.get('titles') or []
                    options = [('chapter', '', seconds, chapter['content']),
                               ('title', '.title', titles[i] if i < len(titles) else None,
                                spoken_title(chapter['title'], 'en'))]
                    for kind, suffix, duration, text in options:
                        if duration is None:
                            continue
                        path = f'{folder}/{i}{suffix}.m4a'
                        assert path in tree, path
                        digest = tree[path].get('lfs', {}).get('oid')
                        prov = source.provenance(
                            kind='external-generated', dataset=HF_REPO, revision=HF_REV,
                            manifestUrl=HF_BASE + 'manifest.json', catalog=catalog,
                            audioKind=kind, hashSource='HF recursive tree lfs.oid' if digest else 'unavailable; git blob oid is not SHA-256',
                            datasetLicense='No README/license declaration in pinned dataset tree; external indexing only',
                            sourceCodeLicense='MIT', rawDatasetDownloaded=False,
                            reviewEvidence='Published manifest does not assert listening review')
                        if kind == 'title':
                            prov['textTransform'] = 'scripts/audio/segments.py:spoken_title(title, en)'
                        e = entry('books', path, text, HF_BASE + path, voice,
                                  round(duration * 1000), prov, digest, language='en')
                        # Preserve IDs from the original sidecar catalog.
                        e['key'] = f'{slug}/' + (revision + '/' if revision else '') + f'{i}{suffix}'
                        timing = f'{folder}/{i}.timings.json'
                        if kind == 'chapter' and timing in tree:
                            e['metaUrl'] = HF_BASE + timing
                        out.append(e)
        return out


def sayback(source):
    config = source.json('web/src/audio/config.json', SAYBACK_RENDER)
    script = source.read('scripts/generate-audio.py', SAYBACK_RENDER).decode()
    assert 'kokoro-v1.0.onnx' in script and 'mandarin_renderer' in script
    entries = {e['id']: e for e in source.json('web/src/data/packs/en-zh-v1.json')['entries']}
    ids = source.json('web/src/audio/bundled.json')
    paths = [f'web/public/audio/en-zh-v1/{key}-{lang}.m4a' for key in ids for lang in ('en', 'zh')]
    assert {p for p in source.tree if p.startswith('web/public/audio/en-zh-v1/') and p.endswith('.m4a')} == set(paths)
    hashes = source.hashes(paths)
    out = []
    for key in ids:
        for lang in ('en', 'zh'):
            filename = f'{key}-{lang}.m4a'
            path = 'web/public/audio/en-zh-v1/' + filename
            voice = config['sets'][lang]['voice']
            prov = source.provenance(kind='bundled-generated',
                catalog='web/src/data/packs/en-zh-v1.json',
                manifest='web/src/audio/bundled.json',
                generationSource=f'{SAYBACK_RENDER}:scripts/generate-audio.py',
                voiceSource=f'{SAYBACK_RENDER}:web/src/audio/config.json',
                audioPath=path, hashSource='SHA-256 of pinned git blob bytes',
                reviewEvidence='Generation script requires listening review',
                durationSource='Not measured; source manifest has no duration',
                frontEnd='misaki Chinese G2P' if lang == 'zh' else 'kokoro-onnx espeak')
            out.append(entry('sayback', 'en-zh-v1/' + filename, entries[key][lang],
                'https://sayback.freeappstore.online/audio/en-zh-v1/' + filename,
                voice, None, prov, hashes[path], language=lang))
    return out


def dialogue(source):
    # Execute only pure source inventory/aligner code, extracted at pinned revision.
    with tempfile.TemporaryDirectory() as work:
        work = pathlib.Path(work)
        for path in source.tree:
            if path in ('scripts/audio_lines.py', 'scripts/word_list.mts', 'web/src/dialogue/pinyin.ts') or (
                    path.startswith('web/src/dialogue/') and path.endswith('.json')):
                dest = work / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(source.read(path))
        import importlib.util
        spec = importlib.util.spec_from_file_location('legacy_dialogue_audio_lines', work / 'scripts/audio_lines.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        assert 'kokoro-v1.0.onnx' in source.read('scripts/generate-audio.py').decode()
        pairs = [('zh', list(module.lines())), ('words', module.words())]
        inventory = {}
        for folder, items in pairs:
            for speaker, text in items:
                key = module.key(speaker, text)
                path = f'web/public/audio/{folder}/{key}.mp3'
                if path in inventory:
                    assert inventory[path] == (speaker, text), 'hash collision'
                inventory[path] = (speaker, text)
        expected = {p for p in source.tree if p.startswith('web/public/audio/') and p.endswith('.mp3')}
        assert set(inventory) == expected, (len(inventory), len(expected), sorted(expected - set(inventory)))
        hashes = source.hashes(sorted(inventory))
        out = []
        for path, (speaker, text) in sorted(inventory.items()):
            relative = path.removeprefix('web/public/')
            prov = source.provenance(kind='bundled-generated', audioPath=path,
                generationSource='scripts/generate-audio.py',
                voiceSource='scripts/audio_lines.py:VOICES',
                textSource='scripts/audio_lines.py:lines/words; scripts/word_list.mts and pinned scenario/phrase/repair JSON',
                hashSource='SHA-256 of pinned git blob bytes', speaker=speaker,
                audioKind='word' if '/words/' in path else 'line',
                reviewEvidence='Generation script explicitly calls recordings unreviewed',
                durationSource='Not measured; no published duration manifest',
                frontEnd='kokoro-onnx create(text, lang=cmn)')
            out.append(entry('dialogue', relative.removeprefix('audio/'), text,
                'https://dialogue.freeappstore.online/' + relative,
                module.VOICES[speaker], None, prov, hashes[path]))
        return out


def hanzi(source):
    path = 'web/public/audio/kokoro/manifest.json'
    manifest = source.json(path)
    assert manifest['model'] == 'hexgrad/Kokoro-82M-v1.1-zh'
    hashes = source.hashes(['web/public/audio/kokoro/' + c['file'] for c in manifest['clips']])
    out = []
    for clip in manifest['clips']:
        audio = 'web/public/audio/kokoro/' + clip['file']
        assert hashes[audio] == clip['sha256'], audio
        prov = source.provenance(kind='bundled-generated', manifest=path,
            manifestUrl='https://hanzi-practice.freeappstore.online/audio/kokoro/manifest.json',
            audioPath=audio, hashSource='Pinned manifest sha256; independently matched pinned git audio bytes',
            pinyin=clip['pinyin'], phonemes=clip['phonemes'], speed=manifest['speed'],
            modelLicense=manifest['license'], reviewEvidence='docs/audio.md: experimental pronunciation; no accuracy approval',
            deploymentEvidence='Active store listing uses hanzi-practice; sample public audio returns 206 with browser User-Agent')
        out.append(entry('hanzi-practice', 'kokoro/' + clip['file'], clip['hanzi'],
            'https://hanzi-practice.freeappstore.online/audio/kokoro/' + clip['file'],
            manifest['voice'], round(clip['seconds'] * 1000), prov, clip['sha256'],
            version='v1.1-zh', qualityWarning='docs/audio.md reports negative native-speaker feedback and pronunciation concerns for this optional experimental collection'))
    return out


def verify(entries):
    # Sample each collection and voice; never download whole media bodies.
    samples = {}
    for e in entries:
        samples.setdefault((e['appId'], e['voice'], e['provenance'].get('audioKind')), e)
    def probe(e):
        url = e['url']
        with request(url, range_probe=True) as response:
            content_type = response.headers.get('Content-Type', '')
            head = response.read(32)
            assert response.status in (200, 206) and content_type.startswith('audio/'), (url, response.status, content_type)
            assert b'ftyp' in head or head.startswith(b'ID3') or head[:1] == b'\xff', (url, head)
            status = response.status
        # Bundled samples are tiny; confirm deployed bytes match pinned source
        # hashes. Books probes stay range-only, avoiding full chapter downloads.
        if e['provenance']['kind'] == 'bundled-generated':
            with request(url) as response:
                data = response.read(1024 * 1024 + 1)
                assert len(data) <= 1024 * 1024, 'Unexpectedly large sample'
                assert hashlib.sha256(data).hexdigest() == e['sha256'], (url, 'deployed digest differs from pinned source')
            return url, status, content_type, 'hosted SHA-256 matches pinned bytes'
        return url, status, content_type, 'range probe only'
    with ThreadPoolExecutor(6) as pool:
        for result in pool.map(probe, samples.values()):
            print('verified', *result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apps-root', type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[2] / 'apps')
    parser.add_argument('--output', type=pathlib.Path, default=pathlib.Path(__file__).resolve().parents[1] / 'packages/backend/config/legacy-audio-library.json')
    parser.add_argument('--verify', action='store_true')
    args = parser.parse_args()
    sys.dont_write_bytecode = True
    entries = []
    for app, build in [('books', books), ('sayback', sayback), ('dialogue', dialogue), ('hanzi-practice', hanzi)]:
        rows = build(Source(args.apps_root, app))
        print(app, len(rows), 'entries; hashes', sum(e['sha256'] is not None for e in rows), flush=True)
        entries.extend(rows)
    assert len({e['id'] for e in entries}) == len(entries)
    assert len({e['url'] for e in entries}) == len(entries)
    assert all(len(e['text']) <= 500 and e['textChars'] >= len(e['text']) for e in entries)
    assert all(e['sha256'] is None or re.fullmatch('[0-9a-f]{64}', e['sha256']) for e in entries)
    if args.verify:
        verify(entries)
    args.output.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + '\n')
    print('wrote', args.output, dict(Counter(e['appId'] for e in entries)), flush=True)


if __name__ == '__main__':
    main()
