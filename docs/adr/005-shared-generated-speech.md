# ADR-005 — Shared generated speech

## Status

Proposed. Start with public vocabulary and dialogue clips. Add shared narration when
two apps need the same rendition of a work.

## Context

[Community generation](../community-generation.md) already lets contributors' devices
generate audio using approved models. Today a job ID includes the app's set ID and
item key. Sayback queues phrases by lesson entry or conversation line. Dialogue queues
lines by voice and text. Both request Kokoro v1.0 Mandarin audio with `zm_yunxi`, so
the same line can get two jobs and two files.

Books uses narration with text offsets for read-along and seeking. Poetry publishes
whole-poem readings with timings. Both can use the same generation and storage
infrastructure, with a larger unit of reuse.

## Decision

The platform owns a public speech catalog. An app maps its own item IDs to catalog
entries. The same spoken input and synthesis settings resolve to one clip ID,
one generation job and one current audio rendition across apps. For example, if
Sayback and Dialogue both ask for `你好` under the same Mandarin voice profile,
they receive the same clip ID and, once ready, the same audio URL.

### Clip identity

A clip ID is the SHA-256 of the UTF-8 JSON array
`["speech-clip-v1", profileId, canonicalText]` serialized without whitespace
between values. The platform publishes the available immutable profiles.
Each profile fixes the BCP 47 language or locale, model and immutable model package
version, voice, generation speed, pronunciation frontend, and output format.
A profile can admit several runners once they produce equivalent speech from the
same input. A distinct frontend that changes how text is read needs its own profile.
For the pilot, use one Mandarin profile that Sayback and Dialogue both use, with
Kokoro v1.0, `zm_yunxi`, normal speed and AAC in MP4. Pin the compatible runner
configuration before enabling claims. Playback speed is an app setting and leaves the
clip ID unchanged.

For standalone words and sentences, normalize to Unicode NFC and trim surrounding
whitespace. Preserve case, punctuation, accents, and internal spacing. Synthesize
the canonical text used for the ID. Word and sentence labels live with the app's
item. A standalone `你好` can be reused wherever that reading fits. `你好？`
has its own identity. A context-dependent reading, such as Mandarin `行`, should
use the full line or an explicit pronunciation variant once the selected profile
supports it. Version the identity schema before accepting pronunciation overrides,
and include the override in the ID.

### App API

| Proposed API | Access | Result |
|---|---|---|
| `GET /v1/generation/speech/profiles` | Public, read-only | List available profiles and their synthesis settings |
| `POST /v1/generation/speech/lookup` | Public, read-only | Resolve a batch of `{ text, profileId }` for known public app content |
| `POST /v1/apps/:appId/generation/speech/requests` | App owner or pinned `main` workflow via existing owner authorization | Resolve the same batch and queue missing entries in one operation |
| `GET /v1/generation/speech/:clipId` | Public, read-only | Refresh the state of a known clip ID |

Lookup and request return entries in input order. Each includes `clipId` and a
state. `missing` means no job exists, `pending` covers queued work through
verification, and `ready` includes the versioned URL, MIME type, duration, checksum
and review status. `unavailable` covers held or blocked entries and jobs that
exhausted retries. An unknown ID on GET returns 404. Requests are idempotent:
they reuse ready and pending entries, and concurrent misses create one job for the
clip ID via a database uniqueness constraint. Record each requesting app's
reference in the same transaction. Repeat requests for an unavailable
entry return its state. The platform controls reopening.

Expose batch lookup and request through `fas.generation.speech` and let the app
carry its item-to-clip mapping in its pack or deployment output. An app can
look up an entire lesson at once and use its existing playback fallbacks while
clips are pending or unreachable. Creator workflows request misses on behalf of
the app. Use BCP 47 and text validation, cap batches and clip length, and enforce
both per-app and platform-wide queue budgets. Count newly queued jobs against the
generation budget and rate-limit reads and write requests separately.

As with [ADR-004](004-no-server-app-data.md), this service is for
publisher-curated public assets with redistribution rights. User-entered text,
private lessons, conversations and personal documents stay on device. App code
must keep that text out of both lookup and request calls. Read-only lookup creates
no rows, and request bodies stay out of access logs.

### Generation, storage and review

Add a platform-owned queue lane with its own contributor opt-in. Start with a
first-party runner that supports the pinned profile. Reuse the existing catalogue,
lease and quarantine flow, and audio validation. A shared job has one active
lease or one submission awaiting verification in the pilot. Expired leases and
failed submissions allow retries within the shared queue's per-job budget.
Keep scoped app work and its contribution settings independent.

Store shared entries and app request references in D1 and shared audio in the
existing generated R2 bucket under a catalog prefix. The database's current
rendition pointer is authoritative. Write verified bytes under a rendition-specific
key before publishing the pointer. Make promotion conditional on the current job
attempt so a retry or outdated lease cannot publish over a newer rendition.
Reconcile staged objects that never became reachable. Serve audio and any sidecars
through versioned URLs. Use a short cache lifetime for catalog state and purge
managed caches on takedown where possible. Copies already saved offline can persist.

Accepted means the audio passed integrity checks. Reviewers judge pronunciation
and quality by listening. Record the review against the exact rendition. Each app
can choose whether to play unreviewed audio. Any consuming app can report a
problem or stop using a rendition. A platform reviewer can withdraw it across the
catalog and reopen generation if appropriate. The replacement gets a new audio
URL and starts unreviewed. Removing an app removes its request references.
Accepted catalog clips can continue to serve other apps or future adopters.
Cancel queued work with no active requester unless the platform has adopted it
for the catalog.

### Books and Poetry

Share at the unit that was directed and recorded together. For Books that is
usually a chapter or existing narration segment. For Poetry it is usually the
whole poem, including line breaks and stanza pauses. Reuse a long-form rendition
when the same edition and passage, exact synthesis input, voice profile and
rendering instructions match. Couple its timing sidecars to the version of the
audio and the exact reader text, including layout and character offsets. A
different edition, segmentation, voice direction or reading needs its own rendition.

Use a separate narration identity within the same architecture because prosody
depends on surrounding text. For example, a poem's line can be played from the
poem using its timings, and a vocabulary app can independently request a standalone
reading of those words. A poetry anthology and a reading app can share the whole
poem file if they want the same performance. Human readings retain their separate
provenance and permissions.

### Rollout

1. Pilot a small batch of overlapping public Mandarin words and lines from Sayback
   and Dialogue on the same profile. Verify concurrent requests converge on one
   job, an opted-in runner can complete it, and both apps get the same URL. Cover
   punctuation and profile differences, lease expiry, retry and withdrawal.
2. Import accepted legacy clips selectively, with explicit source permission,
   matching text and profile provenance, and verified bytes. Copy each chosen
   rendition to a catalog-owned object so legacy cleanup cannot break its URL.
   Check that unpublishing a requester leaves the clip playable in the other app.
   Prefer the shared lookup for new short clips while existing players keep their
   fallbacks and legacy manifests during migration.
3. Add long-form sharing when a second consumer wants the same chapter or poem
   rendition. Verify audio, seeks and highlighting across both consumers using
   the same versioned bundle before migrating any existing narration.
