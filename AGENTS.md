# FreeAppStore platform — agent instructions

## Delivery mode

**Straight to `main`. No branches, no pull requests.** Declared 2026-08-16.

### Hard rule: No branches. No pull requests. Ever.

Commit directly to `main` and push completed work to `origin/main`. Do not run `git checkout -b`,
`git switch -c`, or `gh pr create`. If you find yourself on a non-`main` branch, stop and report it.

## Build execution

Run all builds and packaging on GitHub Actions runners. Do not build locally or use Android Studio
or Xcode to compile apps. Use artifacts from the verified Actions run for emulator/device checks
and store submissions.

Browser development previews (#974) are the exception: the builder may compile an app's draft
inside an isolated browser workspace so creators can preview edits before publishing. Tests of
that browser runtime may do the same. Production builds, platform releases, native packaging and
the final publish checks still run on GitHub Actions.

## Issue placement: where issues belong

- App issues (epics, features, bugs, compliance, deploy) **must** go on the app's repo,
  `freeappstore-online/<app-id>`, **never** on platform (#265).
- Platform issues (SDK, `fas` CLI, workers/backend, storefront, CI, docs) → file in
  `freeappstore-online/platform`.
- New app: provision with `fas publish` first (it creates the app repo), then open the epic and
  tickets there with `gh issue create --repo freeappstore-online/<app-id> …`.
- Exception: a provisioning ticket filed before the app repo exists may live in platform. It is the
  only app-related issue that does.

See `CONTRIBUTING.md` → "Issue placement".
