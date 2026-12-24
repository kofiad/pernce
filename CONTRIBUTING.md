# Contributing to Pernce

Thanks for helping. Pernce is a small, offline-first, multi-currency
finance app, so changes are judged on correctness first (money must add
up), then simplicity.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
Found a security problem? Don't open an issue; see [SECURITY.md](SECURITY.md).

## Before you start

- **Bugs**: open an issue with steps to reproduce, unless it's a small,
  obvious fix you can send straight as a PR.
- **Features, UI changes, schema or sync changes**: open an issue first and
  agree the approach before writing code. It saves you redoing work.
- **Design changes** start in [`docs/design/`](docs/design/): the design
  doc and the artboard are the source of truth for colours, type, spacing
  and components on every platform. Code ports them; when they disagree,
  the docs win.

## Setup

You need Node 22 and pnpm (the version in `packageManager`; `corepack
enable` picks it up). The repo has three packages; see the
[README](README.md) for the full tour.

```bash
pnpm install              # root workspace: core + web
cd mobile && pnpm install # mobile is its own workspace with its own lockfile
```

Read the package guide before touching a package:
[`web/AGENTS.md`](web/AGENTS.md), [`mobile/AGENTS.md`](mobile/AGENTS.md)
and [`mobile/README.md`](mobile/README.md). They're written for people
and for coding agents alike.

## Checks

CI runs all of these on every PR; please run the ones for what you
changed before pushing.

```bash
# from the repo root
pnpm test                            # core
pnpm run lint
pnpm --filter @pernce/web typecheck
pnpm --filter @pernce/web build
pnpm run test:web                    # server HTTP tests (and Worker on local D1)
pnpm run db:verify                   # sync server checks (libSQL)
pnpm run db:verify:d1                # the same on local D1

# from mobile/
pnpm run typecheck
pnpm run lint
pnpm test
```

Add or update tests with your change: core logic in `core/src/*.test.ts`,
the mobile data and sync layers in `mobile/src/**/*.test.ts` (plain Node,
on `node:sqlite`), the server in `web/test/`.

## Rules worth knowing

These come up most in review. The full list is in the package guides.

- **Amounts are stored as integer minor units**, in each currency's own
  decimals (`currencyDecimals`, `toMinor` / `fromMinor` in `core`). Convert
  only at the UI edges, and keep balances and anything stored in integers.
  Only currency conversion and reports use floats, for display.
- **Every currency conversion takes a date** (`convertAmount`), and can fail:
  an amount with no rate is left out and named, never guessed.
- **Mobile balances are never stored**: they're derived from the opening
  balance and the transactions. Every read filters out `deleted` rows, and
  writes go through core's `resolveTransactionInput`.
- **Keep `mobile/src/data/` and `mobile/src/sync/` free of React Native and
  Expo imports**; their tests run in plain Node.
- **The server schema must stay D1-compatible**: no `.transaction(` (use
  `runBatch()`), and keep inserts under 100 bound parameters (`chunkRows()`).
- **Dependencies**: in `mobile/`, add them with `pnpm expo install <pkg>`,
  never plain `pnpm add`. Declare every package a file imports in that
  package's own `package.json` (pnpm doesn't hoist). Anything the server
  needs at runtime or to build goes in `web`'s `dependencies`.
- **Builds stay warning-free**; see "Keeping builds warning-free" in
  [`docs/development.md`](docs/development.md#keeping-builds-warning-free).
- **Schema changes**: after editing a schema, run `pnpm run db:generate` in
  that package and commit the generated migrations.
- **`mobile/ios` and `mobile/android` are generated**; configure native
  behaviour through `app.json` plugins.
- **UI text**: add strings to both `mobile/src/i18n/en.ts` and `fr.ts`, and
  use `showAlert()` rather than `Alert.alert` so messages show on the web.

## Pull requests

- Branch from `main` and keep each PR to one change.
- Start the title with the area it touches, as in the history:
  `mobile: …`, `web: …`, `core: …`, `design: …`, `docs: …`, `ci: …` (or
  several, `core, mobile: …`).
- Add a line to `CHANGELOG.md` under **Unreleased** for anything users or
  self-hosters will notice. Write it for them, not for developers.
- **Don't bump versions**; maintainers do that when releasing
  (`pnpm run version:set`).
- UI changes: include screenshots in light and dark mode (and a wide web
  screenshot if the web layout changes).
- Fill in the PR template's checklist.

## Releases

Versions are CalVer, `YYYY.MM.PATCH`, and web, core and mobile always share
one version. Release notes live in `CHANGELOG.md`.

To cut a release:

```bash
pnpm run version:set 2026.10.1   # bumps every package.json, app.json, lockfiles
# add a "## [2026.10.1] - <date>" section to CHANGELOG.md, then commit and merge
git tag v2026.10.1 && git push origin v2026.10.1
```

Pushing the tag runs `.github/workflows/release.yml`, which checks that
every package is at the tagged version, runs the tests, lint, typecheck and
`db:verify`, and then:

- creates the GitHub Release from that version's CHANGELOG section,
- publishes `@pernce/core` to GitHub Packages as `@kofiad/pernce-core`
  and attaches the tarball to the release (see `core/README.md` for how to
  install it),
- builds the mobile app with EAS and attaches both builds to the release:
  a signed Android APK (`production-apk` profile in `mobile/eas.json`, the
  `production` build as an APK, with an auto-incremented versionCode) and an
  iOS simulator build (`preview` profile).

The web app isn't a release artifact: the owner deploys pernce.com and the
API by hand (`docs/web-deployment.md`).

**Mobile builds.** The EAS project is linked (`extra.eas.projectId` in
`mobile/app.json`). The job needs an `EXPO_TOKEN` repository secret (an
access token from expo.dev, Account settings → Access tokens) and is skipped
with a warning without one. CI builds run non-interactively, so they use
the Android signing key EAS already holds and can't generate one. To build
a release again, use Actions → Release → Run workflow with its tag.

A fork needs its own project, key and token: set `EAS_OWNER` and
`EAS_PROJECT_ID` (`mobile/README.md`, "App ID, EAS project and the old
name"), then create a key once with
`cd mobile && pnpm dlx eas-cli@latest credentials -p android`.

## License

Pernce is licensed under the [GNU Affero General Public License v3.0
only](LICENSE) (AGPL-3.0-only). Anything you submit for inclusion is
licensed under the same terms (inbound = outbound).

Sign off every commit to certify the [Developer Certificate of
Origin](https://developercertificate.org/): that you wrote the change or
otherwise have the right to submit it under the project's license. Add the
line with `git commit -s`:

```
Signed-off-by: Your Name <you@example.com>
```

Mark anything that comes from somewhere else, with its license.

New source files start with an SPDX header naming the license, in the
file's comment style:

```ts
// SPDX-License-Identifier: AGPL-3.0-only
```

CI checks it (`pnpm run spdx`); `pnpm run spdx:fix` adds any that are
missing. Config files, patched third-party code, generated files and test
fixtures are left out (`scripts/check-spdx.mjs`).

The Pernce name and icon aren't covered by the code license; see
[TRADEMARKS.md](TRADEMARKS.md).
