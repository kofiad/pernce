# Pernce

A multi-currency, offline-first personal finance tracker. Free and open source (AGPL-3.0).

[![CI](https://github.com/kofiad/pernce/actions/workflows/ci.yml/badge.svg)](https://github.com/kofiad/pernce/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/kofiad/pernce)](LICENSE)
[![Release](https://img.shields.io/github/v/release/kofiad/pernce)](https://github.com/kofiad/pernce/releases)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.png">
  <img src="docs/screenshots/home.png" width="800" alt="Pernce home screen: net worth in US dollars across USD, GBP, GHS, EUR and CAD accounts, with recent activity and budget health">
</picture>

<p>
  <img src="docs/screenshots/transactions.png" width="264" alt="Activity: transactions across accounts and currencies">
  <img src="docs/screenshots/budgets.png" width="264" alt="Budgets: one over, one near its limit, the rest on track">
  <img src="docs/screenshots/insights.png" width="264" alt="Insights: spending trends and net worth over time">
</p>

<sub>Screenshots use made-up demo data ([`docs/demo/`](docs/demo/), [`docs/screenshots/`](docs/screenshots/)).</sub>

## Try it

Open **<https://pernce.com/app>** (the site at <https://pernce.com> links to it)
and choose "Get started". No sign-up: the app
runs entirely in your browser, your data stays in that browser, and you can
export a backup at any time. It also installs as an app from the browser
(on iPhone: Share, then Add to Home Screen).

**Keep backups.** Browsers can delete a site's data, so export one regularly
(Settings → Your data) and keep the file somewhere else. On iPhone and iPad,
use the Home Screen app, but don't count on it instead of a backup.

**Android:** download the signed APK (`pernce-<version>-android.apk`) from
the [latest release](https://github.com/kofiad/pernce/releases/latest) and
open it on your phone. Android asks you to allow installs from your browser
or file manager the first time, because it isn't from the Play Store. It's the
same offline app as pernce.com/app, and your data stays on the phone.

**iPhone:** there's no App Store build yet; use pernce.com/app and add it to your
Home Screen. The iOS and Android apps come from the same Expo code, so you can
also build your own as described in [`mobile/README.md`](mobile/README.md).

## Why I built this

I'm a Forward Deployed Engineer and I travel between countries for work. I
hold money in several currencies across wallets and bank accounts, and I
needed one place to track all of it, set budgets and see where my money
goes. I wanted multi-currency tracking, offline use and encrypted sync
together, and I wanted to learn Claude Code, so I built it. I've used it
daily since September 2026.

## Features

- About 150 ISO 4217 currencies, with net worth in your base currency
- Daily exchange rates, plus manual rates when you want your own; past
  amounts use the market rate from then (weekly and month-end rates, back to
  March 2024)
- Amounts stored as integer minor units with each currency's own decimals
  (converting between currencies and reports use floating point)
- Accounts of any kind, including mobile money
- Income, expenses and transfers, including cross-currency transfers with fees
- Budgets, analytics and spending trends
- CSV and JSON backup, import and export
- English and French, light and dark themes
- Optional end-to-end encrypted sync between devices: the server only ever
  sees ciphertext (personal build for now; held back from the store build)
- One Expo codebase for iOS, Android and the web

## How it's put together

```mermaid
flowchart LR
  subgraph device["Your device"]
    app["Expo app: iOS, Android, web<br/>local SQLite"]
    core["@pernce/core<br/>shared money logic"]
    app --- core
  end
  subgraph server["web/: one Hono app"]
    sync["Sync API<br/>stores ciphertext only"]
    fx["FX rates API<br/>daily cron (not used by the app)"]
  end
  rates["jsDelivr, or its mirror<br/>public exchange rates"] -->|"today's and past rates"| app
  rates --> fx
  app <-->|"encrypted records (optional)"| sync
  server -.- hosts["Hosts: Vercel + Turso (personal, live)<br/>Cloudflare Workers + D1 (built, not deployed)"]
  site["pernce.com: landing page, and the offline app at /app<br/>as static files on Cloudflare"] -.->|"serves"| app
```

- `core/` (`@pernce/core`): framework-free money logic (currencies,
  formatting, CSV, balances, reports) shared by the app and the server.
- `mobile/` (`@pernce/mobile`): the offline-first Expo app for iOS, Android
  and the web. Everything lives in a local SQLite database; balances are
  derived from the ledger.
- `web/` (`@pernce/web`): one Hono app serving the sync API, public FX rates
  and the crons. It stores only ciphertext for sync, and on Vercel also
  hosts the personal web app.

## Developer quick start

```bash
pnpm install                                  # core + web (pnpm only)
pnpm test                                     # core tests
cd mobile && pnpm install && pnpm expo start --web
```

You need Node 22 and pnpm. More in [`docs/development.md`](docs/development.md) (server setup, checks,
project structure), [`mobile/README.md`](mobile/README.md) and
[`web/AGENTS.md`](web/AGENTS.md).

## Docs

| Topic | Where |
|---|---|
| Design system | [`docs/design/`](docs/design/) |
| Sync design | [`docs/sync.md`](docs/sync.md) |
| Deployment | [`docs/deployment.md`](docs/deployment.md), [`docs/web-deployment.md`](docs/web-deployment.md) |
| Development | [`docs/development.md`](docs/development.md) |
| Mobile app | [`mobile/README.md`](mobile/README.md) |
| What's being worked on, and what isn't | [`docs/roadmap.md`](docs/roadmap.md) |
| Release notes | [`CHANGELOG.md`](CHANGELOG.md) |

## Built with Claude Code

I built Pernce while learning Claude Code. The repo's
[`CLAUDE.md`](CLAUDE.md), [`web/AGENTS.md`](web/AGENTS.md) and
[`mobile/AGENTS.md`](mobile/AGENTS.md) are the instructions the agent worked from, so they double as a record of the
project's conventions and rules.
How that went, what went wrong and what I'd do differently:
[`docs/built-with-claude-code.md`](docs/built-with-claude-code.md).

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) for setup,
checks and the rules reviews look for, and the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please don't open a public issue for a vulnerability. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

Copyright 2026 Gilbert A. Henyo and Pernce contributors.

Pernce is licensed under the [GNU Affero General Public License v3.0
only](LICENSE) (AGPL-3.0-only); see also [NOTICE](NOTICE). If you run a
modified version as a service others use over a network, the license asks
you to offer them its source code. The Pernce name, logo and app icon are not covered by the
license: if you publish your own build, give it a different name and icon
(see [TRADEMARKS.md](TRADEMARKS.md)).
