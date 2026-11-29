---
updated: 2026-11-27
by: Thomas Carstensen
---
# C# client target

## What it is

`language: 'csharp'` generates a typed C# client from the same OpenAPI spec as the TypeScript target: `Types.cs` (DTOs, enums with converters, generic templates), `BaseClient.cs` (`BaseClient`, `ApiException` and `ApiException<TError>`, `FileResponse`) and one `{Tag}Client.cs` per tag, for net8.0 with no NuGet dependencies. Design in `specs/csharp-client-target-design.md`, route in `plans/csharp-client-target-plan.md`.

## Why

It serves internal specs produced by `Microsoft.AspNetCore.OpenApi` with the consumer's schema transformers, and external third-party specs, so one generator replaces NSwag for both languages.

## Where it stands

Built and verified on branch `feature/0.4.0-release`, first shipping in the 0.4.0 release. A real consumer spec (251 schemas, 112 operations) compiles with 0 warnings. The final pre-merge review found that `{Tag}_` stripping let two clients share inline operation types. A second round found request content types sent as `application/json` regardless of the declared type, and C# array path parameters escaped as one string. Both are fixed (see `decision-log.md`) and were not yet committed when this BRIEF was written.

## Live decisions & open questions

- Inline operation types are named from the declared operationId, not the stripped method name.
- `Types.cs` and the client files still build separate generation contexts, so a synthesized name in one can collide with one in the other (see `backlog.md`).
