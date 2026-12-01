---
updated: 2026-12-01
by: Thomas Carstensen
---
# DataPlatform trial fixes (0.5.0)

## What it is

Release 0.5.0 of opencodegen, built from the feedback of the DataPlatformAU trial of 0.4.0 (48 items in `C:\Users\ThomasCarstensen\Git\DataPlatformAU\.local\opencodegen-0.4.x\feedback.md`, with the four trial specs beside it). It covers spec-text escaping in both languages, shared naming, `allOf` inheritance, one C# generation context, hoisted TypeScript operation types, `Accept` and header handling, new C# options for NSwag parity, client interfaces with an aggregate client, Swagger 2.0 input, stale-file cleanup and a pre-release acceptance gate.

## Why

The trial found a code-injection hole in both generators, a schema bug that empties most Dalux types, and gaps that keep DataPlatformAU's Dalux and EnergyKey C# clients on NSwag. The bar is equal to or better than NSwag.

## Where it stands

Built and reviewed on branch `feature/0.5.0`, committed locally, not pushed and with no PR yet. Plan `plans/dataplatform-trial-fixes-plan.md` is done. Every gate is green (970 unit tests, 77 smoke tests, the C# smoke build on net8.0 and net10.0 in both object styles), and `bun run acceptance` passed on all five trial specs. A comparison with 0.4.0 shows 0 empty Dalux C# types (was 57) and DataPlatformAU's 112 TypeScript method names unchanged. Before publishing: the cold consumer review from the root `CLAUDE.md` release rules, then the npm release.

## Live decisions & open questions

- Everything, the injection fix included, ships as one release, 0.5.0, with no separate advisory.
- Swagger 2.0 is read through `swagger2openapi` as an optional peer dependency.
- C# client interfaces and the aggregate client sit behind `clientInterfaces`, with no generated registration helper, since it would need a NuGet package.
- `cleanTarget` defaults to true.
- See `decision-log.md` for the reasoning behind each.
