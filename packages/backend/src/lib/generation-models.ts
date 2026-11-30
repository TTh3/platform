/**
 * The approved local-model catalogue (#788, #886, ADR-003 decision 3). The file
 * `config/generation-models.json` is reviewed and changes only by commit; each entry is
 * immutable once published (a change is a new `version`). Sets are checked against it when
 * they are created, and discovery and claim carry the entry so a runner knows what to download.
 */
import catalogueFile from '../../config/generation-models.json';

export type GenerationModelState = 'approved' | 'disabled' | 'revoked';
export type GenerationRuntimeStatus = 'supported' | 'unproven' | 'unsupported';

export interface GenerationModelEntry {
  model: string;
  version: string;
  name: string;
  kinds: string[];
  /** The sherpa-onnx configuration a runner builds for this package. */
  engine: string;
  /** Primary language subtag to the voices the entry has for it. */
  languages: Record<string, string[]>;
  licence: { spdx: string; source: string; attribution: string; redistribution: string };
  files: { url: string; bytes: number; sha256: string }[];
  downloadBytes: number;
  installedBytes: number;
  runtimes: Record<
    'android' | 'ios' | 'desktop' | 'web',
    { runtime: string; version: string; status: GenerationRuntimeStatus; languages?: string[] }
  >;
  state: GenerationModelState;
  approvedBy: string;
  approvedAt: string;
  notes: string;
}

export const GENERATION_MODELS = (catalogueFile as { models: GenerationModelEntry[] }).models;

export type SetProblem = 'unknown_model' | 'unsupported_language' | 'unsupported_voice';

/** The approved entry for `model`/`version`, or undefined: an unknown, disabled or revoked model has none. */
export function approvedModel(model: string, version: string): GenerationModelEntry | undefined {
  return GENERATION_MODELS.find(
    (m) => m.model === model && m.version === version && m.state === 'approved',
  );
}

/**
 * Why a set naming `model`/`version`, `params.voice` and `language` cannot be run, or null. A
 * language is matched by its primary subtag (`zh-Hans` is `zh`); with none, the voice may be any
 * the entry lists.
 */
export function setProblem(
  model: string,
  version: string,
  params: Record<string, unknown>,
  language: string | null,
): SetProblem | null {
  const entry = approvedModel(model, version);
  if (!entry) return 'unknown_model';
  let voices = Object.values(entry.languages).flat();
  if (language !== null) {
    const listed = entry.languages[language.split('-')[0]!.toLowerCase()];
    if (!listed) return 'unsupported_language';
    voices = listed;
  }
  const voice = params.voice;
  return typeof voice === 'string' && voices.includes(voice) ? null : 'unsupported_voice';
}
