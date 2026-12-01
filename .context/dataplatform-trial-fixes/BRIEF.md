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

Built and reviewed on branch `feature/0.5.0`, 11 commits, the last holding the fixes from PR review runs 10 and 11 and a `/code-review` of `be35e7e`, local only, not pushed and with no PR yet. Plan `plans/dataplatform-trial-fixes-plan.md` is done. Every gate is green with those fixes (997 unit tests, 79 smoke tests, the C# smoke build on net8.0 and net10.0 in both object styles), and `bun run acceptance` passed on the six specs listed in `.local/acceptance-specs.json` (the five trial specs plus DataPlatformAU's NSwag Swagger 2.0 file). Every finding of runs 10 and 11 is fixed (`.prreview/runs/10.json`, `11.json`), the 200 plus 204 one by Thomas's ruling. The second cold consumer review (`.local/consumer-review-0.5.0-r2/report.md`, on the OpenAPI 3.1 spec) said it would adopt the output. Remaining before publishing: push, a PR to `main`, and the npm release with the CHANGELOG date set.

## Live decisions & open questions

- Everything, the injection fix included, ships as one release, 0.5.0, with no separate advisory.
- Swagger 2.0 is read through `swagger2openapi` as an optional peer dependency.
- C# client interfaces and the aggregate client sit behind `clientInterfaces`, with no generated registration helper, since it would need a NuGet package.
- `cleanTarget` defaults to true.
- NSwag's `x-enumNames` and `x-dictionaryKey` are read as fallbacks, TypeScript throws on an empty non-nullable body, and `ApiConfig` takes `fetch` and `requestInit`.
- An `openEnums` `Unknown` value is read-only.
- An NSwag `x-dictionaryKey` whose enum cannot be used leaves the dictionary string-keyed with a warning, and a HEAD operation returns nothing in both languages.
- TypeScript `ApiErrorBody` is declared in `types.ts` and re-exported from `base.ts`, so an `Error` schema cannot shadow the global.
- A success code declared without content beside one with a body (`200: Pet` and `204`) makes the result nullable in both languages.
- See `decision-log.md` for the reasoning behind each.
