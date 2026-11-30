/**
 * The voice packages this desktop runs, each pinned to an approved entry of the model catalogue
 * (`packages/backend/config/generation-models.json`, #886). The URL, size and checksum are pinned
 * here and never read from a job or from the server: a job names only a model and version.
 * `voices.test.ts` checks every package against the catalogue.
 */
export type Engine = 'kokoro' | 'melo';

export interface VoicePackage {
  /** `model@version`, the key of the catalogue entry. */
  id: string;
  model: string;
  version: string;
  engine: Engine;
  /** Shown in Contribute. */
  name: string;
  /** What it speaks, for Contribute. */
  languages: string;
  url: string;
  sha256: string;
  downloadBytes: number;
  installedBytes: number;
  /** The folder in userData it installs into (Kokoro v1.0 keeps `kokoro`, where it was first installed). */
  dir: string;
  /** The folder the archive unpacks into, under `dir`. */
  root: string;
  /** Speaker names in the package's speaker order: a voice's index is its speaker id. */
  voices: string[];
  /** Text normalisers in the package: dates, phone numbers, then other numbers read as Chinese. */
  rules: string[];
}

const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/';
const KOKORO_RULES = ['date-zh.fst', 'phone-zh.fst', 'number-zh.fst'];

/** Speaker ids of `kokoro-multi-lang-v1_0`'s `voices.bin`, from the sherpa-onnx model docs (android `KokoroModel.VOICES`). */
// biome-ignore format: ten speaker ids a row
const KOKORO_V1_0 = [
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore', 'af_nicole', 'af_nova', 'af_river', 'af_sarah',
  'af_sky', 'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael', 'am_onyx', 'am_puck', 'am_santa',
  'bf_alice', 'bf_emma', 'bf_isabella', 'bf_lily', 'bm_daniel', 'bm_fable', 'bm_george', 'bm_lewis', 'ef_dora', 'em_alex',
  'ff_siwis', 'hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi', 'if_sara', 'im_nicola', 'jf_alpha', 'jf_gongitsune', 'jf_nezumi',
  'jf_tebukuro', 'jm_kumo', 'pf_dora', 'pm_alex', 'pm_santa', 'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi', 'zm_yunjian',
  'zm_yunxi', 'zm_yunxia', 'zm_yunyang', 'em_santa',
];

/** `kokoro-multi-lang-v1_1`: 103 speakers, in the sorted order of the model's `voices` folder. */
// biome-ignore format: eight speaker ids a row
const KOKORO_V1_1 = [
  'af_maple', 'af_sol', 'bf_vale', 'zf_001', 'zf_002', 'zf_003', 'zf_004', 'zf_005',
  'zf_006', 'zf_007', 'zf_008', 'zf_017', 'zf_018', 'zf_019', 'zf_021', 'zf_022',
  'zf_023', 'zf_024', 'zf_026', 'zf_027', 'zf_028', 'zf_032', 'zf_036', 'zf_038',
  'zf_039', 'zf_040', 'zf_042', 'zf_043', 'zf_044', 'zf_046', 'zf_047', 'zf_048',
  'zf_049', 'zf_051', 'zf_059', 'zf_060', 'zf_067', 'zf_070', 'zf_071', 'zf_072',
  'zf_073', 'zf_074', 'zf_075', 'zf_076', 'zf_077', 'zf_078', 'zf_079', 'zf_083',
  'zf_084', 'zf_085', 'zf_086', 'zf_087', 'zf_088', 'zf_090', 'zf_092', 'zf_093',
  'zf_094', 'zf_099', 'zm_009', 'zm_010', 'zm_011', 'zm_012', 'zm_013', 'zm_014',
  'zm_015', 'zm_016', 'zm_020', 'zm_025', 'zm_029', 'zm_030', 'zm_031', 'zm_033',
  'zm_034', 'zm_035', 'zm_037', 'zm_041', 'zm_045', 'zm_050', 'zm_052', 'zm_053',
  'zm_054', 'zm_055', 'zm_056', 'zm_057', 'zm_058', 'zm_061', 'zm_062', 'zm_063',
  'zm_064', 'zm_065', 'zm_066', 'zm_068', 'zm_069', 'zm_080', 'zm_081', 'zm_082',
  'zm_089', 'zm_091', 'zm_095', 'zm_096', 'zm_097', 'zm_098', 'zm_100',
];

export const VOICE_PACKAGES: VoicePackage[] = [
  {
    id: 'kokoro@v1.0',
    model: 'kokoro',
    version: 'v1.0',
    engine: 'kokoro',
    name: 'Kokoro v1.0',
    languages: 'English, Spanish, Mandarin',
    url: `${RELEASE}kokoro-multi-lang-v1_0.tar.bz2`,
    sha256: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
    downloadBytes: 349_886_476,
    installedBytes: 401_239_297,
    dir: 'kokoro',
    root: 'kokoro-multi-lang-v1_0',
    voices: KOKORO_V1_0,
    rules: KOKORO_RULES,
  },
  {
    id: 'kokoro@v1.1-zh',
    model: 'kokoro',
    version: 'v1.1-zh',
    engine: 'kokoro',
    name: 'Kokoro v1.1-zh',
    languages: 'Mandarin (about 100 voices), English',
    url: `${RELEASE}kokoro-multi-lang-v1_1.tar.bz2`,
    sha256: 'b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed',
    downloadBytes: 364_855_331,
    installedBytes: 426_584_734,
    dir: 'voices-kokoro-v1.1-zh',
    root: 'kokoro-multi-lang-v1_1',
    voices: KOKORO_V1_1,
    rules: KOKORO_RULES,
  },
  {
    id: 'melotts@zh_en',
    model: 'melotts',
    version: 'zh_en',
    engine: 'melo',
    name: 'MeloTTS Chinese and English',
    languages: 'Mandarin with English',
    url: `${RELEASE}vits-melo-tts-zh_en.tar.bz2`,
    sha256: 'e58351ed7149f290a54534538badd4077cdbe6fddc964b24d0bee870415d1514',
    downloadBytes: 167_006_755,
    installedBytes: 191_246_256,
    dir: 'voices-melotts-zh_en',
    root: 'vits-melo-tts-zh_en',
    voices: ['melo'],
    rules: ['date.fst', 'phone.fst', 'number.fst', 'new_heteronym.fst'],
  },
];

/** The package for a set or job's model and version, or undefined. */
export const voicePackage = (model: string, version: string): VoicePackage | undefined =>
  VOICE_PACKAGES.find((p) => p.model === model && p.version === version);

export const packageById = (id: string): VoicePackage => {
  const found = VOICE_PACKAGES.find((p) => p.id === id);
  if (!found) throw new Error(`unknown voice package ${id}`);
  return found;
};

/** Free storage a download waits for (#792): the archive and the unpacked model side by side, and 1 GB left over. */
export const spaceNeeded = (p: VoicePackage) => p.downloadBytes + p.installedBytes + 1_000_000_000;
