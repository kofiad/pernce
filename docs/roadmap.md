# Roadmap

What's being worked on, and what isn't. **This page decides.** Other docs
describe plans and unfinished work in more detail; if one disagrees with
this page about whether something is going ahead, this page is right.

_Decided 2026-11-30._

## Now

Making the numbers and the data safe, then asking people whether they want
Pernce. No new features until that's done.

Always welcome, frozen or not: fixes for security, data loss, wrong numbers
and compatibility.

## Frozen

| What | Where it's described |
| --- | --- |
| Paid sync, and billing | [mobile-scope.md](mobile-scope.md), decision 6 and §9.5 |
| Sync v2 (linked devices) | [sync-v2-plan.md](sync-v2-plan.md) |
| Deploying the public API Worker (api.pernce.com) | [web-deployment.md](web-deployment.md) |
| App Store and Google Play releases | [mobile-scope.md](mobile-scope.md) |

Their code and tests stay, and CI keeps running them. Sync keeps working in
the personal build ([sync.md](sync.md)). Nothing more gets built or
deployed for them.

## What would unfreeze them

Both of these:

1. People who don't already know the maintainer use Pernce for their own
   money, and enough of them commit to paying for sync.
2. A new plan for the smallest thing worth trying, agreed first. Interest
   alone isn't a decision to build sync v2, which is 6 to 8 weeks of work.

If not, Pernce stays what it is: a free, open-source app that its
maintainer uses.

## Before anything paid

These would all need an answer first:

- **Hosting.** The personal instance is on Vercel Hobby, which is for
  non-commercial use, so it can't host a paid service.
- **The API Worker** ([web-deployment.md](web-deployment.md)): password
  hashing goes over the free plan's CPU limit, the rate limiters don't work
  across isolates, and sending email from a Worker is untested.
- **Billing**, through the app stores where they require it.
- **Support**, and a privacy notice that covers accounts and payments.
- **Start over** in sync v2: whether it needs a delay (decision D6).
