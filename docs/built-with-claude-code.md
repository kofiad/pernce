# Built with Claude Code

Pernce was built with Claude Code as a main collaborator, and I'd rather say so than have you guess. I didn't want to spend hours on tutorials. I had a real need, a way to track money across several currencies while I travel for work, so the question became: how do I use the tools available to solve it? Pernce is the answer, and learning Claude Code was part of the point.

The fair question is whether the result is AI slop. This page doesn't ask you to take my word for it: it lists what the repo itself shows about how the agent is steered and checked, so you can verify each claim.

## How the repo steers the agent

The agent starts every session from instructions checked into the repo. You can read them and judge them.

- **Root [`CLAUDE.md`](../CLAUDE.md)** describes the three packages (`web/`, `core/`, `mobile/`), the commands, the architecture, and a "Rules" section. Rules that stand out:
  - Ask clarifying questions up front, in one batch, before writing code, unless the request leaves nothing open.
  - Never commit or push without explicit approval, every time; approval for one commit does not carry over to the next.
  - Keep work local: ask before creating, publishing or uploading anything to an external service.
  - Versions are bumped only with `pnpm run version:set`, never by hand.
  - Builds must stay warning-free (see "Keeping builds warning-free" in `docs/development.md`).
  - `docs/design/` is the single source of truth for design; when code and the docs disagree, the docs win. Design work happens in place there.
  - `mobile/src/data/` and `mobile/src/sync/` must stay free of React Native and Expo imports so their tests run in plain Node.
- **[`web/AGENTS.md`](../web/AGENTS.md)** (`web/CLAUDE.md` just includes it) holds the server rules: D1 compatibility (no interactive transactions, all-or-nothing writes through `runBatch()`, inserts under 100 bound parameters), no globals for config or the database, the same API on both hosts, and which dependencies must be production dependencies.
- **[`mobile/AGENTS.md`](../mobile/AGENTS.md)** tells the agent not to trust its training data for Expo APIs and to read the versioned docs first, to use `pnpm expo install` rather than `pnpm add`, never to hand-edit the generated `ios/` and `android/` folders, and to run lint and typecheck before declaring a task done.

The Claude Code features I leaned on most were plan mode, subagents, skills and MCP servers. Skills and `CLAUDE.md` together are what made Claude do what I needed, when and how I needed it.

## Guardrails

Instructions are only requests. These are the checks that don't depend on the agent remembering them.

**CI** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) runs on every pull request and on pushes to `main`, and a release tag runs it again before releasing. The `verify` job runs `pnpm audit` on the server and core packages, core tests, lint, the web typecheck and build, the web tests, `db:verify` (in-memory libSQL), `db:verify:d1` (a local Cloudflare D1), the Worker dry-run bundle, and the core build. It also checks that package versions match the tag and that the CHANGELOG has a section for it. The `mobile` job runs `pnpm audit` on the app's own packages, typecheck, lint and tests, and builds the personal web export. The `site` job builds the landing page and the store (offline-only) web app, fails if the store app contains the personal variant marker, and runs the browser tests. The root audit ignores one advisory, in build tooling with no fix yet (see `docs/development.md`).

**Tests.** Counts go out of date, so run them instead. These are tests, not a coverage figure:

| Package | What | Run |
| --- | --- | --- |
| core | One file per module (`core/src/*.test.ts`) | `pnpm test` |
| web | HTTP tests, and the Worker's handlers on a local D1 (`web/test/`) | `pnpm run test:web` |
| web | The sync server's checks (`web/scripts/sync-checks.ts`), on libSQL and on D1 | `pnpm run db:verify`, `pnpm run db:verify:d1` |
| mobile | The data layer, migrations and sync between devices (`mobile/src/**/*.test.ts`, on `node:sqlite`) | `cd mobile && pnpm test` |
| site | The landing page and the store web app in Chromium (`web/tests/site/`) | `pnpm run build:store-app`, then `pnpm run test:site` |

**Lint rules that encode architecture**, so a violation fails the build rather than relying on review:

- `web/eslint.config.mjs` bans `.transaction(` calls: "D1 has no interactive transactions: use runBatch() from src/db/batch.ts."
- Until sync went into every build (#38), `mobile/eslint.config.js` restricted imports of the sync wiring and its native modules: "Personal build only: reach the sync wiring through syncApp() (src/lib/syncFeature.ts)." That kept the offline-only store build from linking sync.

**Release cadence.** [`CHANGELOG.md`](../CHANGELOG.md) has a section for every release, starting with 2026.10.0 (2026-09-30).

## What I learned

**Who did what.** I made most of the product decisions myself. Claude did most of the execution, and I reviewed the work it did.

**How a feature went.** Plan first, then build. Because I planned before executing, and `CLAUDE.md` makes Claude ask its clarifying questions up front, there was very little back and forth: three rounds at most.

**What went wrong.** Sometimes Claude went off on a tangent and did things I hadn't asked for. That's why the guardrails exist: ask first, no commit or push without my approval each time, keep work local, and the architecture rules that lint enforces.

**How I check the work.** All of it: I read the diffs, the tests and CI run on every change, and I use the app myself every day. The guardrails don't catch everything. On 28 November 2026 I fixed a bug that could corrupt the web app's saved database when it was reopened. expo-sqlite was passing SQLite the wrong sizes. The fix came with checks on every saved copy, a recovery screen, and browser tests that reopen a growing database. The [changelog](../CHANGELOG.md) has the details.

**What surprised me.** How good the code Claude Code writes is. The quality impressed me.

**What I'd do differently.** Plan in even more detail up front, to cut the back and forth further.

**My advice.** Read the code and understand what's going on. Don't trust the AI blindly.

**For the record.** The first release, 2026.10.0, shipped on 2026-09-30. I've used Pernce daily since September 2026, and the repo went public in November 2026. Hosting runs on free tiers (Vercel Hobby, Turso, Cloudflare), so hosting has cost nothing beyond the domain. That doesn't include Claude Code.

## Try it yourself

The most reusable part of this repo is not the app, it is [`CLAUDE.md`](../CLAUDE.md). Copy it and keep what applies: the "Rules" section (clarifying questions, approval before commits, keeping work local) works in any repository, and the architecture rules that lint can enforce are better encoded as lint, as `web/eslint.config.mjs` does for D1. If you find something in this repo that looks like unreviewed generated code, please open an issue.
