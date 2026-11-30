---
updated: 2026-11-30
by: Thomas Carstensen
---
# DataPlatform trial fixes (0.5.0)

## What it is

Release 0.5.0 of opencodegen, built from the feedback of the DataPlatformAU trial of 0.4.0 (48 items in `C:\Users\ThomasCarstensen\Git\DataPlatformAU\.local\opencodegen-0.4.x\feedback.md`, with the four trial specs beside it). It covers spec-text escaping in both languages, shared naming, `allOf` inheritance, one C# generation context, hoisted TypeScript operation types, `Accept` and header handling, new C# options for NSwag parity, Swagger 2.0 input and stale-file cleanup.

## Why

The trial found a code-injection hole in both generators, a schema bug that empties most Dalux types, and gaps that keep DataPlatformAU's Dalux and EnergyKey C# clients on NSwag. The bar is equal to or better than NSwag.

## Where it stands

Spec `specs/dataplatform-trial-fixes-design.md` is active, reviewed by cold reader, critic and a domain expert. Implementation starts on branch `feature/0.5.0`, injection fix first.

## Live decisions & open questions

- Swagger 2.0 is read through `swagger2openapi` as an optional peer dependency.
- C# gets tag-client interfaces plus an aggregate client behind `clientInterfaces`, with no generated registration helper, since it would need a NuGet package.
- Everything, the injection fix included, ships as one release, 0.5.0.
- `cleanTarget` defaults to true, so stale generated files are removed unless turned off.
