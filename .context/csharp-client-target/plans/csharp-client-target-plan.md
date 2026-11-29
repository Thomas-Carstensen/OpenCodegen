# C# Client Target Plan

**Created:** 2026-08-21
**Spec:** .context/csharp-client-target/specs/csharp-client-target-design.md

## After this plan

When this is done, `opencodegen.config.ts` accepts `language: 'csharp'`, and a run against an OpenAPI 3.0/3.1 spec writes `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs` per tag — compiling warning-free under net8.0 with no NuGet dependencies. Existing configs (no `language` field) behave exactly as today.

Shape delta, in pipeline order: the config layer gains a discriminated union on `language`; the parser is untouched; `src/codegen/` splits into `typescript/` (the existing generator, moved) and `csharp/` (new, mirroring the same internal structure: identifiers / types / base / clients), with the language-neutral analysis modules (generics classification, operation parsing) staying at their current paths and imported by both sides; the write step skips Prettier for `.cs` files. Tests mirror the new tree, and a new `test:smoke:csharp` script compiles generated output with `dotnet build` against a fixture project. Roughly 10–15 new source files, no breaking changes to the published API.

## Decisions of record

- **Phase 1 (restructure) is mechanical-only.** Nothing rides along — no shared-module extraction, no renames beyond the directory move, no drive-by cleanups. Rejected: combining the move with shared-analysis extraction — a green-suite failure after a combined phase can't be attributed, and the spec explicitly defers extraction until the C# side demonstrably needs a module.
- **`CodegenConfig` stays exported and bound to the TypeScript options** (the union arms get new names). It's a published type; rebinding it to the union would silently break direct importers. Rejected: renaming it to `TypeScriptCodegenConfig` only — same break, no gain.
- **`test:smoke:csharp` is a separate script, excluded from `bun test`, and hard-requires a local .NET SDK** (fails with a pointed message, no silent skip). Mirrors the existing `test:smoke` pattern; a skip-if-missing would let the only compile-correctness gate rot unnoticed.
- **C# emitter build order: types before clients.** Client emission resolves schema references to already-decided C# type names (including generic instantiations), so the type-name registry from the types emitter is an input to the clients emitter — same dependency the TS generator has via its shared classification.
- **The C# fixture spec is new, not a reused TS fixture.** It must exercise the C#-decision matrix the TS fixtures never needed: the ASP.NET nullable-wrapper `oneOf` shape, discriminated polymorphism, binary request/response, string enums with non-identifier wire values, and a guard-clause trigger. Rejected: extending an existing fixture — those anchor TS snapshot expectations.

## Invariants & danger zones

- The existing unit suite (303 tests) is the Phase 1 regression gate: assertions must not change, only import paths. Any assertion edit in Phase 1 is a defect signal, not a fix-forward.
- `src/codegen/index.ts` is the only consumer boundary the CLI sees (`generateCode`, `writeGeneratedFiles`); the language dispatch lands there and nowhere upstream.
- The Prettier failure-is-a-codegen-bug contract applies to TS output only; `.cs` files must bypass Prettier entirely, not fail through it.
- The `x-enum-varnames` and `$dynamicRef` handling are backend contracts with the consumer's schema transformers — the C# side consumes the same shared classification, and must not fork its own interpretation of either.
- Bodyless-response (`Task`), nullable-wrapper unwrap, and content-type family precedence (JSON → text → multipart → binary) are spec-fixed algorithms; they look like implementation freedom but are decisions already made.

## Phases

1. **Restructure** `[done]` — move the TS generator under a language directory, tests mirror. Boundary: no behavior change, no new code beyond import fixes. Done-when: `bun test`, `bun run typecheck`, `bun run test:smoke` all green with unchanged assertions.
2. **Config union** `[done]` — `language` discriminator, C# options + defaults, back-compat default to TypeScript. Boundary: no C# emission yet. Done-when: `bun run typecheck` + existing tests green, new config tests cover both arms and the no-`language` default.
3. **C# types emitter** `[done]` — identifiers/sanitization, DTOs (objectStyle/setterStyle, required/nullable cross-product), enums + converters, discriminated polymorphism, nullable-wrapper unwrap, generics templates, undiscriminated-union error. Done-when: unit tests green against the new fixture's schemas.
4. **C# base + clients emitters** `[done]` — BaseClient/ApiException(+generic)/FileResponse emission, operation methods (flattened params, Async naming, signature order), content-type families, multipart/binary, query/header/cookie serialization, guard clauses. Done-when: unit tests green; full generation of the fixture spec succeeds end-to-end via `bun run dev`.
5. **Smoke + docs** `[done]` — fixture `.csproj`, `test:smoke:csharp` script, CLAUDE.md/README updates. Done-when: `bun run test:smoke:csharp` compiles the generated output clean.

## Reuse

- Shared classification (`generics`), operation parsing, and the parser/resolver are consumed as-is — don't re-derive generic detection or ref resolution in the C# side.
- The TS `identifiers` sanitization rules are the reference behavior for C# member-name sanitization (PascalCase variant) — port the rules, don't invent new ones.
- The existing smoke-test pattern (build then run against `dist/`) is the template for the C# smoke script.

## Out of scope

Everything the spec's Out of scope lists (Swagger 2.0, union wrappers, per-request headers, form-urlencoded/SSE, csproj emission, multi-target runs, TS guard-clause fixes, OAS 3.2 guard). Additionally: no CI wiring for the new smoke script (CI itself is a separate backlog item).

## Open questions

None.
