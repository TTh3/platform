# ADR-006 — Publisher-curated human audio contributions

Accepted, 2026-12-05. Requested in poetry#14; platform#937.

The platform accepts human performances of specific public works defined by an
app publisher. This is a bounded public-asset publication service, alongside
community generation, and an explicit narrow exception to ADR-004. It is never
a general upload store, a private document store, or user-to-user collaboration.

Only the current app owner or that app's pinned main workflow can register the
catalog. Each entry identifies a work, language and SHA-256 of its exact text.
Changing or removing a work makes old readings inaccessible. Contributors sign
in, name the reader, and explicitly confirm that it is their own performance and
license it under CC BY 4.0. The immutable submission records that attribution and
license. Only the live owner can approve publication. Pending audio is visible
only to its contributor and the owner, and expires after 30 days. Rejected and
withdrawn audio is deleted. Each work has at most one approved current recording.
Public audio rechecks publication on every request; responses are not cached.

Uploads are limited to 25 MB, 1 second to 30 minutes, five per user/app/day,
three pending per user/app, 20 upload attempts per user/app/hour (including invalid
files), and 500 pending per app. Actual WAV, Ogg Opus or MP4
structure and duration are checked before storage. Integrity is not a quality
judgment: the owner listens before approving. Review notes are private.

Scheduled pruning also reconciles a bounded page of staged audio with no database
reference. It skips objects uploaded within the last hour, rechecks each database
reference before deletion, and persists a cursor to eventually visit every page.
This removes abandoned uploads even if a worker stops between the object write
and the submission transaction.

Account deletion removes the contributor's recordings and attribution; app
deprovision removes its catalog and audio. Withdrawal immediately revokes public
access, although copies people already downloaded may remain. The deployment
source and generated English fallbacks remain independent of this service.
