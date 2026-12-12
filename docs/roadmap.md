# Roadmap

What's being worked on, and what isn't. **This page decides.** Other docs
describe plans and unfinished work in more detail; if one disagrees with
this page about whether something is going ahead, this page is right.

_Decided 2026-12-06. Replaces the 2026-11-30 freeze on paid sync._

## The direction

Pernce is **fully free**, now and later: no paid sync, no subscriptions, no
billing and no donations. So hosting has to stay near zero. Sync goes into
every build, the store app and pernce.com included, and the server becomes
a **relay**, like WhatsApp's. It holds undelivered changes and the list of
devices, while the full history lives on the devices and in encrypted
backups in the user's own iCloud or Google Drive.

The research is in [whatsapp-research.md](whatsapp-research.md). The
detailed design for linked devices is still
[sync-v2-plan.md](sync-v2-plan.md), as that research refines it. The work
is tracked in the GitHub epic "Free, end-to-end encrypted sync and backups".

## Now

1. **Money first.** Currencies follow their ISO 4217 decimals without
   rounding anything ([CHANGELOG.md](../CHANGELOG.md)). This lands before sync
   goes public, so public sync starts on the final money format.
2. **Free sync with a relay, and backups.** Linked devices, the relay
   server, encrypted backups in iCloud or Google Drive (and from the browser),
   and copy across the app, site and docs that calls sync free.
3. **The public API Worker** (api.pernce.com, Cloudflare free plan), when
   sync goes public. These come first: password hashing within the free
   plan's CPU limit, rate limiting that works across isolates (a Cloudflare
   rule in front), and sending email from a Worker
   ([web-deployment.md](web-deployment.md)).

Always welcome: fixes for security, data loss, wrong numbers and
compatibility.

## Not planned

| What | Why |
| --- | --- |
| Paid sync, billing, subscriptions | Pernce is free. [mobile-scope.md](mobile-scope.md) decision 6 and §9.5 are history. |
| Full history stored on the server | It's a relay; history lives on devices and in the user's backups. |
| App Store and Google Play releases | Not before sync and backups are ready. |
