---
updated: 2026-11-26
by: Thomas Carstensen
---
# Schema-aware dates

## What it is

The TypeScript generator converts `date` and `date-time` values into `Date` or `Dayjs` exactly where the schema declares them, in responses, request bodies and parameters, driven by a generated layout map (`dates.ts`) and one runtime walker in the generated `base.ts`.

## Why

A consumer's frontend is replacing NSwag with this generator and relies on real date objects. Before this, `dateType: 'Date'` typed fields as `Date` while they stayed strings, `dayjs` converted any date-looking string, and date parameters went out as locale text.

## Where it stands

Built and verified on branch `feature/0.4.0-release`, waiting for the 0.4.0 release. Spec `specs/schema-aware-dates-design.md` and plan `plans/schema-aware-dates-plan.md` (status done) record what was built, including two dated deviations to the layout grammar. Verified by `tests/codegen/typescript/dates.test.ts`, the runtime tests `tests/smoke/dates-runtime.test.ts` and `client-runtime.test.ts`, and by a real consumer's generated client against a stubbed `fetch` (paged audit log arrives as `Date`, look-alike strings stay strings, date filters go out as ISO).

## Live decisions & open questions

- A `date` is a local calendar day in both directions. A `date-time` is an instant.
- An unresolvable union or unmodelled shape that reaches a date stops generation. `dateType: 'string'` is the way out.
- The date analysis is a third reading of schemas next to the two TypeScript resolvers. A shared normalisation step that all three consume is in the repo backlog (`CLAUDE.md`, Open Backlog).
