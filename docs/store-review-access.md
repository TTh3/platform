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
Browser rendering/physical-device feature review and real review work remain separate
checks; saved credentials and API success are not Apple/Google review approval.

Apple requires working review access; Google requires reusable credentials available
regardless of reviewer location. Keep these identities available for review and subsequent
compliance checks. Do not expire or rotate them silently after submission. Update the private
console fields and verify access whenever credentials change.

Sources: [Apple review access](https://developer.apple.com/help/app-review/before-submitting-for-review/complete-review/),
[Google sign-in requirements](https://support.google.com/googleplay/android-developer/answer/15748846).

## Review instructions

1. In the companion, choose **Connect account**, then **Reviewer sign-in** on the
   browser connection page. Use the username and password in the private review fields.
2. Check the device code and approve **Connect this phone**. Return to the companion.
   The usual device proof and explicit location consent still apply.
3. For Contribute, choose an app, download the model and select **Run now**. Inspect
   the real queue and activity. If no work exists, the app displays that state; arrange
   licensed review work before submission if generation must be exercised.
4. For Sharing, enable Run and the appropriate OS permissions. Open Run in the **same
   browser** used for pairing. Choose its normal sign-in button: that browser now offers
   reviewer sign-in. Use the same review credentials, then test a real recording.
5. Account settings and deletion use that same browser sign-in procedure. Account
   deletion remains real. A later successful login recreates only that store's review
   identity, with the normal session revocation marker; it does not restore deleted data.
6. **Use normal sign-in instead** exits reviewer mode in the browser. The mode cookie
   chooses a login screen only; it contains no password/session and grants no access.

The browser-specific chooser preserves existing SDK client state and app audiences.
Native pairing uses the existing one-time authorization code with PKCE and explicit
device approval. No new phone binary or SDK release is needed for this path. A different
browser must first connect a device through Reviewer sign-in to enable its chooser.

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
