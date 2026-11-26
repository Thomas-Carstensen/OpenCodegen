---
updated: 2026-11-26
by: Thomas Carstensen
---
# Schema-aware dates

## What it is

The TypeScript generator converts `date` and `date-time` values into `Date` or `Dayjs` exactly where the schema declares them, in responses, request bodies and parameters, driven by a generated layout map and one runtime walker.

## Why

A consumer's frontend is replacing NSwag with this generator and relies on real date objects. Before this, `dateType: 'Date'` typed fields as `Date` while they stayed strings, `dayjs` converted any date-looking string, and date parameters went out as locale text.

## Where it stands

Spec `specs/schema-aware-dates-design.md` is active, after a cold read and a critic review. Not built yet. Part of the 0.4.0 release on branch `feature/0.4.0-release`.

## Live decisions & open questions

- Unverified: `dayjs('2026-11-26')` parses as local midnight. To be checked in a scratch directory before building the dayjs adapter.
