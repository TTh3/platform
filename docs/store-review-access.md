# Store reviewer access

The companion uses two dedicated ordinary identities: `apple-review` (`review:apple`)
and `google-review` (`review:google`). They have separate generated passwords, no
inbox/OTP dependency, no GitHub credentials, and no automatic creator/admin privileges.
This is a real account sign-in, not a simulation of successful contribution or location sharing.

## Verified deployment — 2026-11-29

Source `96f00abdf027424ee21bba469b004d6572107b5d` is deployed on `freeappstore-api`.
[Deployment](https://github.com/freeappstore-online/platform/actions/runs/46209085945)
and [platform CI](https://github.com/freeappstore-online/platform/actions/runs/46209085967)
passed. All 1,323 backend tests and backend type checking passed locally.

Both independently generated credentials are encrypted in ops and their verifiers are
placed on the Worker. Live API checks completed the actual native PKCE flow, explicit
device approval and Run browser sign-in for each account, verified `user` role only and
location sharing off by default, and rejected wrong passwords, cross-site form posts
and replayed sign-ins. Verification devices were revoked afterward; the two accounts
remain available. No location was recorded or contribution work claimed by these checks.

Google private console placement is **saved**, following explicit owner approval on
2026-11-29. The OpenFrontier.One Play Console lists **Google review — ordinary user**
with username, password and instructions, confirms **Change saved**, and marks
Sign-in details complete. The optional reuse of credentials for feedback testing on
Google and trusted partner devices was switched **off** and saved. Credentials were
retrieved through the ops TTY clipboard path and pasted into the verified private field;
password-bearing accessibility output was suppressed. No raw value entered source,
tool arguments, screenshots or audit comments. Placement is recorded in
[ops#64](https://github.com/serge-ivo/ops/issues/64).

Apple placement remains **pending**: App Store Connect redirected to owner sign-in.
A physical-iPhone walk-through of the steps below, the route-recording video and real review
work remain separate checks; saved credentials and API success are not Apple/Google review approval.

Apple requires working review access; Google requires reusable credentials available
regardless of reviewer location. Keep these identities available for review and subsequent
compliance checks. Do not expire or rotate them silently after submission. Update the private
console fields and verify access whenever credentials change.

Sources: [Apple review access](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/),
[Google sign-in requirements](https://support.google.com/googleplay/android-developer/answer/15748846).

## Review instructions

Works from a fresh iPhone or Android phone with no prior state. Sign-in has two separate
browsers: the phone's pairing session (private to the app on iOS) and the phone's normal
browser (for Run and account pages). Reviewer sign-in is offered in each of them separately.

1. In the companion, choose **Sign in to FreeAppStore** (Sharing) or **Connect account**. The
   pairing page offers **Reviewer sign-in** whenever the review accounts are provisioned. Use the
   username and password in the private review fields.
2. Check the device code and approve **Connect this phone**. Return to the companion.
   The usual device proof and explicit location consent still apply. The pairing session is
   ephemeral on iOS, so it shares no cookies with Safari; nothing below depends on it.
3. For Contribute, choose an app, download the model and select **Run now**. See
   [Review jobs for Contribute](#review-jobs-for-contribute).
4. For Sharing, enable Run and the OS location permissions (Always on iOS). Then, in Safari
   (Chrome on Android), first open `https://api.freeappstore.online/v1/auth/reviewer/enter`.
   That page switches reviewer sign-in on in that browser (it sets a cookie that only selects the
   login screen) and links to Run. In Run, use its normal sign-in button: it now shows the reviewer
   sign-in. Use the same review credentials, then record a real route.
5. Account settings and deletion: **Settings** in the companion deletes the account in the app. The
   web console uses the same browser procedure as step 4. Account deletion remains real. A later
   successful login recreates only that store's review identity, with the normal session revocation
   marker; it does not restore deleted data.
6. **Use normal sign-in instead** on the reviewer sign-in page exits reviewer mode in that browser.
   The mode cookie chooses a login screen only; it contains no password/session and grants no access.

Why the extra step: the review state is a cookie on the API origin, and the cookie set during
pairing never reaches Safari after an ephemeral session (this was the old step 4, which could not
work on iOS). Rather than tie review state to an account (which would need an account to exist
before it can sign in) or to a device credential (web sessions carry none), the browser opts in
once through `GET /v1/auth/reviewer/enter`. The route 404s when no reviewer account is
provisioned, and it grants nothing: signing in still needs the review password.

The browser-specific chooser preserves existing SDK client state and app audiences.
Native pairing uses the existing one-time authorization code with PKCE and explicit
device approval. No new phone binary or SDK release is needed for this path.

## Review jobs for Contribute

Contribute lists work that app owners queued, and the review account can claim any of it like
any contributor (native devices of `review:*` accounts have no extra or reduced rights).
Nothing is queued for review specifically, and no production job is created by hand.

The existing, safe source is the Books app: its workflow
[`community-narration.yml`](https://github.com/freeappstore-online/books/actions/workflows/community-narration.yml)
queues every chapter without narration from the edition's public-domain texts (the edition's
rights bar is US public domain, `docs/adding-books.md` in that repo), runs daily at about 03:23
UTC and on every change to the texts, and is idempotent (re-sending the same jobs changes nothing).
It authenticates with the app's own GitHub OIDC token, so no credential is involved.

Owner step, before submission (and again if the review window is long, since real contributors
also consume jobs):

1. Check the latest scheduled run of that workflow succeeded, or start one:
   `gh workflow run community-narration.yml --repo freeappstore-online/books --ref main`.
2. On a phone connected as `apple-review`, open Contribute and confirm the Books set shows open jobs
   in its upcoming list (the same list backs `GET /v1/generation/backlog`). Run one job with
   **Run now** and confirm it uploads and reaches Activity.
3. If the queue is empty, no accepted job is owed to the reviewer: the app shows that state.
   Keep the Books queue topped up through the review window and mention it only as
   "available when queued" in the notes.

## Provisioning and revocation

Secrets are managed only through `~/dev/ops/bin/ops`, tracked in
[ops#64](https://github.com/serge-ivo/ops/issues/64). Raw passwords belong in the encrypted
ops store and private App Store Connect/TestFlight or Play Console access fields only.
They must never enter source, issue comments, logs, shell arguments or screenshots.

- `fas/APPLE_REVIEW_PASSWORD`: private Apple review credential.
- `fas/GOOGLE_REVIEW_PASSWORD`: private Google review credential.
- `fas/REVIEWER_ACCOUNTS`: JSON Worker secret on `freeappstore-api`; only the two fixed
  username keys, each with `enabled`, a 32-byte hex salt, and a 32-byte hex PBKDF2-SHA256
  hash. Derivation uses 100,000 iterations (the Workers limit); passwords have 256 random
  bits and are never human-selected. No raw password is stored on the Worker.

Missing, malformed or disabled verifiers fail closed. Set one entry's `enabled` to
`false` through ops to disable its login, existing HTTP sessions, and native credentials.
This does not erase data or close already-established room connections. For permanent
revocation/rotation, also advance that user's `sessions_valid_after`, delete its
`native_devices` and pending native pairings, and invalidate any app-specific active
connections before re-enabling. Disabling and later re-enabling the same configuration
alone is a temporary suspension, not permanent token revocation.

Each successful login logs only the fixed user ID and destination app ID. Requests use
no-store responses, same-origin POSTs, bounded forms, browser-bound single-use state and
20 attempts per IP per 15-minute window, enforced in D1. Failed attempts do not globally
lock an account and prevent reviewers on other networks from using it.

The accounts use ordinary account-scoped data and published app permissions. Do not
grant ownership of production apps, admin roles, personal data or funding credentials.
Shared reviewer identities mean reviewers for the same store can see that identity's
test data; do not collect personal information into them. Store submission still needs
accurate audience/privacy/content answers, real reviewer contact details, and verified
feature instructions. Creating these accounts does not itself submit or pass review.
