// Deterministic build-time conversion of BSD CMUdict to Kokoro's pinned token alphabet.
// All platform builds consume this file. Never download a dictionary during synthesis.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CMUDICT_COMMIT = '74790861f652b15e4ac49015a90074ad62a27690';
export const ENGLISH_LEXICON = 'lexicon-en-us-cmudict-74790861-kokoro-v1.txt';
const SOURCE_SHA = '81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22';
const LICENSE_SHA = 'bd4ce8e44170a5f9f481310ca85c51de3c4f851a65e679b40e603b143bd3542a';
const ROOT = `https://raw.githubusercontent.com/cmusphinx/cmudict/${CMUDICT_COMMIT}/`;
const sha = (data) => createHash('sha256').update(data).digest('hex');

// Kokoro represents diphthongs and affricates with these model token aliases.
const PHONES = {
  AA: 'ɑ',
  AE: 'æ',
  AH: 'ʌ',
  AO: 'ɔ',
  AW: 'W',
  AY: 'I',
  B: 'b',
  CH: 'ʧ',
  D: 'd',
  DH: 'ð',
  EH: 'ɛ',
  ER: 'ɜɹ',
  EY: 'A',
  F: 'f',
  G: 'ɡ',
  HH: 'h',
  IH: 'ɪ',
  IY: 'i',
  JH: 'ʤ',
  K: 'k',
  L: 'l',
  M: 'm',
  N: 'n',
  NG: 'ŋ',
  OW: 'O',
  OY: 'Y',
  P: 'p',
  R: 'ɹ',
  S: 's',
  SH: 'ʃ',
  T: 't',
  TH: 'θ',
  UH: 'ʊ',
  UW: 'u',
  V: 'v',
  W: 'w',
  Y: 'j',
  Z: 'z',
  ZH: 'ʒ',
};

export function convertCmudict(source) {
  const entries = new Map();
  for (const raw of source.split(/\r?\n/u)) {
    const line = raw.replace(/\s+#.*$/u, '').trim();
    if (!line || line.startsWith(';;;')) continue;
    const [word, ...phones] = line.split(/\s+/u);
    if (/\(\d+\)$/u.test(word)) continue; // use the dictionary's primary pronunciation
    if (entries.has(word)) throw new Error(`Duplicate CMUdict word: ${word}`);
    const converted = phones.map((phone) => {
      const match = /^([A-Z]+)([012]?)$/u.exec(phone);
      const base = match && PHONES[match[1]];
      if (!base) throw new Error(`Unsupported CMUdict phone: ${phone}`);
      const stress = match[2] === '1' ? 'ˈ' : match[2] === '2' ? 'ˌ' : '';
      const vowel = phone === 'AH0' ? 'ə' : phone === 'ER0' ? 'əɹ' : base;
      // Separate every token: sherpa treats joined stress + ASCII aliases as pinyin.
      return [stress, ...vowel].filter(Boolean).join(' ');
    });
    if (!converted.length) throw new Error(`CMUdict entry has no phones: ${word}`);
    entries.set(word, converted.join(' '));
  }
  return `# CMUdict ${CMUDICT_COMMIT}; Kokoro token mapping v1; see LICENSE-cmudict.txt\n${[
    ...entries,
  ]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([word, phones]) => `${word} || ${phones}`)
    .join('\n')}\n`;
}

async function pinnedFile(name, expected) {
  const response = await fetch(`${ROOT}${name}`, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`CMUdict ${name}: HTTP ${response.status}`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 5_000_000) throw new Error(`CMUdict ${name} exceeds build download limit`);
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (sha(data) !== expected) throw new Error(`CMUdict ${name}: pinned SHA-256 mismatch`);
  return data;
}

export async function prepareEnglishLexicon(directory) {
  const [source, license] = await Promise.all([
    pinnedFile('cmudict.dict', SOURCE_SHA),
    pinnedFile('LICENSE', LICENSE_SHA),
  ]);
  const lexicon = convertCmudict(source.toString('utf8'));
  const notice = `English supplemental pronunciation dictionary\n\nSource: ${ROOT}cmudict.dict\nSource SHA-256: ${SOURCE_SHA}\nCopyright (C) 1993-2015 Carnegie Mellon University. All rights reserved.\nLicense: BSD-style, reproduced in LICENSE-cmudict.txt.\n\nModified by FreeAppStore: deterministic ARPABET-to-Kokoro token conversion v1,\nprimary pronunciations only; source words retained unchanged.\nKokoro diphthong and affricate token aliases are used. No model weights changed.\nLoaded before the original model dictionaries so existing pronunciations win.\nNo eSpeak runtime, generated eSpeak data, or other dictionary data is included.\nOutput SHA-256: ${sha(lexicon)}\n`;
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, ENGLISH_LEXICON), lexicon);
  await writeFile(resolve(directory, 'LICENSE-cmudict.txt'), license);
  await writeFile(resolve(directory, 'english-lexicon-NOTICE.txt'), notice);
  console.log(`Prepared ${ENGLISH_LEXICON}, SHA-256 ${sha(lexicon)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Pass the build output resource directory');
  await prepareEnglishLexicon(resolve(process.argv[2]));
}
