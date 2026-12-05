import { HttpError } from './auth.js';
import { setProblem } from './generation-models.js';

// IDs pin every synthesis setting. Changing a frontend or voice requires a new ID.
export const SPEECH_PROFILES = [
  {
    id: 'zh-kokoro-v1-yunxi-v1',
    language: 'zh',
    model: 'kokoro',
    modelVersion: 'v1.0',
    voice: 'zm_yunxi',
    speed: 1,
    frontend: 'sherpa-onnx-2.0.3-kokoro-zh-lexicon-fsts',
    contentType: 'audio/mp4',
  },
] as const;

export const SPEECH_MAX_BYTES = 1_000_000;
export const SPEECH_ATTEMPTS = 3;

export function checkedSpeechProfile(id: unknown) {
  const profile = SPEECH_PROFILES.find((p) => p.id === id);
  if (!profile || setProblem(profile.model, profile.modelVersion, profile, profile.language))
    throw new HttpError(400, 'unknown or unavailable speech profile');
  return profile;
}
