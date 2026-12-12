# Memo

**To:** VP of Engineering, Copperline
**Subject:** Should we turn on model routing for our coding agents?
**Date:** 12 December 2026

**Recommendation: do not roll out the router yet. First run a pilot on your own code with the cheapest
model, Claude Haiku, next to the router and today's setup.** In our test the router cost far less than
running everything on the strongest model, but Haiku alone cost less still and fixed the same bugs. Keep
payments and auth work on the strongest model during the pilot.

## What we measured

We ran five real GitHub bugs once each. Each repository's own tests decided whether the bug was fixed.

| Setup | Bugs fixed | Total cost | Cost per fix |
|---|---|---|---|
| Strongest model only (Opus, like today) | 2 of 5 | $1.41 | $0.71 |
| Router | 2 of 5 | $0.27 | $0.13 |
| Cheapest model only (Haiku) | 2 of 5 | $0.06 | $0.03 |

- **What routing saved:** 81% of the cost of the strongest model. Part of that came from shorter sessions,
  not only from cheaper models.
- **What routing cost:** no fixes were lost. On one bug that no setup fixed, the router's change also broke
  a test that the other two left working.
- **What went wrong:** the router moved to a stronger model once, and it was a false alarm. It mistook
  harmless failed commands for a stuck agent, and that one step was 29% of its total bill.

Five bugs are too few to say that quality is equal: the router could fail where Opus succeeds on up to
45% of bugs and still look like this. They are enough to show that a router should be compared with the
cheapest model too. Ask any vendor for that comparison.

## The pilot

Run at least 50 closed tickets from your own repositories through all three setups, several times each.
Choose the router only if it fixes more than Haiku alone, by enough to justify its extra cost. Use a paid
account for the small helper model: we used Google's free tier, which failed on 3 of 5 tasks and is not
suitable for private code.

## What an engineer will see

- **Every choice can be checked.** `/route` lists the last five decisions, with the reason and the cost of each.
- **A receipt** at the end of each task shows the cost and an estimate for the strongest model alone.
- **Sensitive folders are only partly protected.** The main agent moves to the strongest model once it touches
  `payments/`, `auth/` or `billing/`. The small helper and automatic summaries do not yet follow that
  rule, so keep the router off for that code until they do.

## How to turn it off

Type `/route off`. The session goes back to the strongest model from the next step, and `/route on`
resumes routing. To turn it off for a whole run, set `COPPERLINE_ROUTING=off`.

Full results are in `RESULTS.md`, and the limits are in `KNOWN_GAPS.md`.
