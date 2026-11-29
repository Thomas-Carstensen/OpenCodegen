# C# Client Target Design

**Created:** 2026-08-21
**Updated:** 2026-08-21

## Goal

Add C# as a second output language to OpenCodegen: from an OpenAPI 3.0/3.1 spec, generate a typed C# API client (DTOs, base client, per-tag resource clients) with the same output-shape philosophy as the TypeScript target. Serves both internal specs (produced by `Microsoft.AspNetCore.OpenApi` + the consumer's schema transformers) and external third-party specs.

## Approach

Same package, same CLI, same parser — the config gains a `language: 'typescript' | 'csharp'` discriminator (absent = `'typescript'`, so existing configs are untouched). The codegen layer becomes language-scoped: existing modules move to `src/codegen/typescript/` (mechanical move, tests move with them), and a new `src/codegen/csharp/` mirrors that internal structure (identifiers / types / base / clients). Genuinely language-neutral analysis (e.g. `classifyGenerics`, operation parsing) is promoted into a shared layer *opportunistically* — extracted when the C# generator demonstrably needs it, not designed up front as an IR.

Generated output is loose `.cs` files into the target directory of a consumer-owned project: `Types.cs` (all DTOs, enums, enum converters, and generic templates), `BaseClient.cs` (base class, `ApiException`(+`<TError>`), `FileResponse`), one `{Tag}Client.cs` per tag. No `.csproj` is emitted. No C# formatter runs — the emitters are responsible for clean output, and compile-correctness is guarded by a `test:smoke:csharp` that drops generated output into a fixture `.csproj` kept under `tests/smoke/` and runs `dotnet build` (requires a local .NET SDK, documented as a prerequisite like Bun).

**Generated output shape (summary, mirroring the TS target):** one client class per OpenAPI tag (`{Tag}Client`, suffix configurable) inheriting the generated base class; one method per operation, named from `operationId` (path-segment fallback when absent) with the .NET-conventional `Async` suffix; methods return the response type directly (`Task<T>`, plain `Task` for bodyless responses like 204); non-2xx throws, never returns.

## Key decisions

- **Same package, parallel generators (not an IR).** Reuses the hard-won parser/$ref/generics machinery with near-zero regression risk to the TS path. Tradeoff: some doc-traversal duplication between generators, and the shared-analysis boundary emerges gradually.
- **OpenAPI 3.0/3.1 only; Swagger 2.0 stays rejected with the conversion hint.** 2.0 support was considered and dropped — the conversion is deceptively fiddly and the only sane route was a new dependency (`swagger2openapi`), which we don't want.
- **Generated code contract: net8.0 (C# 12), `HttpClient` via constructor injection (IHttpClientFactory-compatible typed-client pattern), System.Text.Json, nullable reference types enabled.** Tradeoff: no Newtonsoft.Json, no .NET Framework 4.x consumers.
- **C# config surface is deliberately minimal:** `namespace` (required — every generated file declares it), `objectStyle: 'record' | 'class'` (default `'class'`), `setterStyle: 'init' | 'set'` (default `'init'`), `clientSuffix: 'Client' | 'Api'` (default `'Client'`). Knobs that exist for TS *dissolve* in C#: `int64Type` (C# `long` is a true 64-bit int), `nullableType` (NRT `?`), `propertyNameStyle` (always PascalCase + `[JsonPropertyName]` when the wire name differs), `dateType` (`format: date-time` → `DateTimeOffset`, `format: date` → `DateOnly`; both native to System.Text.Json on net8).
- **Config is a discriminated union on `language`** so language-specific options are type-checked — `objectStyle` on a TS config is a compile error, per the repo's model-the-shape rule.
- **`oneOf`/`anyOf` with a `discriminator` → STJ polymorphism** (both keywords, same handling). Abstract base + `[JsonPolymorphic(TypeDiscriminatorPropertyName = ...)]` + `[JsonDerivedType(typeof(X), "x")]` per branch — the exact attributes `Microsoft.AspNetCore.OpenApi` consumed on the server, so internal specs round-trip. Pattern matching (`pet is Cat`) works natively.
- **Nullable-wrapper `oneOf`/`anyOf` is unwrapped, not treated as a union** (both keywords). The .NET generator emits `oneOf: [{type: "null"}, {$ref: X}]` for a nullable complex-type property (a `$ref` can't carry a type array); this maps to `X?`. Detection rule: exactly one non-null branch → nullability, not a union.
- **True undiscriminated `oneOf`/`anyOf` → codegen-time error naming the schema.** C# has no union types, and C# services structurally cannot produce this shape — it only arrives from external specs. A generated union-wrapper type (Match/TryPick + custom converter) was designed but deferred until a real external spec needs it; `JsonElement` as an escape hatch was rejected as untyped.
- **`allOf`: single `$ref` → class inheritance (`: Base`); multiple refs → warn + flatten properties into one type** (C# has no intersection types).
- **Generics:** `$dynamicRef`/`$dynamicAnchor` templates emit as real C# generic types (`public sealed class PagedResult<T>` / record per `objectStyle`); instantiations are substituted at call sites, never emitted as concrete types. Reuses the shared `classifyGenerics` unchanged.
- **Enums → real C# `enum`, always** (TS's `enumType` knob dissolves; so does `methodNameStyle` — operationId-with-fallback is the only naming). Integer enums honor `x-enum-varnames` (same backend contract as TS). String enums get a generated per-enum converter class in `Types.cs`, wired via `[JsonConverter(typeof(...))]` on the enum itself — so serialization works with zero consumer registration — because net8 lacks `[JsonStringEnumMemberName]` and wire values may not be valid C# identifiers. Member names derive from wire values via the same identifier-sanitization rules as the TS generator (PascalCased); `x-enum-varnames` names pass through the same sanitizer.
- **Required/nullable cross-product:** OpenAPI `required` → C# `required` modifier; nullable → `?`. Unlike TS, C# cannot distinguish "absent" from "null" on a property, so the optional+non-nullable case collapses to a nullable property without `required`. The full mapping:
  | | non-nullable | nullable |
  |---|---|---|
  | required | `required string Name { get; init; }` | `required string? Name { get; init; }` |
  | optional | `string? Name { get; init; }` (collapsed — accepts the loss of "never null when present") | `string? Name { get; init; }` |
- **Parameters are flattened into individual C# method parameters** (no grouped options objects — C# named/optional arguments cover that role). Fixed order: `(...pathParams, ...requiredHeaderParams, ...requiredQueryParams, body [required or optional per spec], ...optional query params = null, ...optional header params = null, ...optional cookie params = null, CancellationToken cancellationToken = default)`. `CancellationToken` replaces TS's `requestOptions.signal`. Tradeoff: param-heavy operations get long signatures; named arguments keep call sites readable.
- **Method names carry the `Async` suffix** (`FindPetsAsync`, fallback `GetMetersAsync`) — .NET convention for `Task`-returning methods.
- **No per-request header parameter.** `DelegatingHandler` / `HttpClient.DefaultRequestHeaders` are the idiomatic .NET seams for auth and header injection; the generated client does not reinvent them. (Spec-declared header/cookie parameters ARE generated as method args, same as TS.)
- **Error model:** non-2xx throws `ApiException` (`StatusCode`, `ReasonPhrase`, raw body, `ReadBodyAs<T>()`). When an operation's declared 4xx/5xx/default responses all share one schema (the common ASP.NET `ProblemDetails` case), the method throws `ApiException<TError>` with a typed `Body`. Mixed error schemas fall back to plain `ApiException` — C# can't union them. `HttpRequestException`/`OperationCanceledException` pass through unwrapped.
- **Content-type handling is family-based, decided at codegen time:**
  | Declared content type | Response | Request body |
  |---|---|---|
  | `application/json`, `*+json` | typed `T` | typed `T` |
  | `text/*` | `string` | codegen error |
  | binary family (`application/octet-stream`, `image/*`, `application/pdf`, `application/vnd.*`, other non-text) | `FileResponse` | `Stream` via `StreamContent` |
  | `multipart/form-data` | codegen error (as response) | supported; file parts → `Stream`, nested objects rejected |
  | `application/x-www-form-urlencoded`, `text/event-stream` | codegen error | codegen error |

  `FileResponse` is a generated type in `BaseClient.cs`: `Stream`, `ContentType`, `FileName` (from `Content-Disposition`), `IDisposable` (owns the `HttpResponseMessage`). Binary requests use `HttpCompletionOption.ResponseHeadersRead` so large files stream instead of buffering.
- **Codegen-time guard clauses from day one** (throw with operation/schema named): `deepObject` query style, nested multipart objects, undiscriminated unions, unsupported content types per the table above. This is *stricter* than the current TS generator (which silently drops some of these) — a known, intentional asymmetry; the TS fixes are a separate work item.
- **Query serialization** ports the TS `style`/`explode` rules unchanged (form/spaceDelimited/pipeDelimited; `deepObject` rejected). Method-name fallback (missing `operationId`) ports unchanged, PascalCased (`/api/Dalux/GetMeters` → `GetMeters`).
- **XML docs:** `description` → `/// <summary>`, `deprecated` → `[Obsolete]` (operations and properties).
- **`BaseClient` constructor:** `(HttpClient http, JsonSerializerOptions? options = null)`. There is no `baseUrl` parameter — the consumer sets `HttpClient.BaseAddress` (or lets IHttpClientFactory do it), per the typed-client pattern. Enum converters ride on `[JsonConverter]` attributes, so the options parameter exists only for consumer customization (naming policies, extra converters).
- **Object emission details:** records are property-style (`{ get; init; }` bodies), never positional. `setterStyle: 'set'` swaps `init` → `set` on every property, including `required` ones. Types are `sealed` unless another generated type derives from them (single-`$ref` `allOf` bases are unsealed; discriminated-union bases are `abstract`).
- **`ApiException<TError>` derives from `ApiException`**; "all error responses share one schema" means the same `$ref` target, not structural equality.
- **Header/cookie parameter serialization ports unchanged from TS:** array headers join with `,`; cookie params serialize to `name=value; name2=value2`.
- **Content-type family precedence** (for classification and when an operation declares multiple content types): JSON (`application/json` or `+json` suffix — checked first, so `application/vnd.api+json` is JSON, not binary) → `text/*` → `multipart/form-data` (requests) → binary catch-all. The first matching family in that order determines the operation's generated shape.

## Alternatives considered

- **Language-agnostic IR (parse → neutral model → emitters)** — rejected: heavy rewrite of working, interleaved traversal/emission code before any C# value; IR design would be speculative with one existing consumer. Parallel generators converge toward an IR organically via opportunistic extraction.
- **Separate npm package / .NET-native `dotnet tool`** — rejected: extraction refactor or full parser rewrite respectively; premature for one maintainer, zero reuse in the native case.
- **Swagger 2.0 support via `swagger2openapi` dependency or hand-rolled converter** — dropped by the user after weighing it: more complicated than expected and the dependency is unwanted. 2.0 keeps the existing reject-with-hint behavior.
- **`JsonElement` for undiscriminated unions** — rejected as an untyped escape hatch that punts to every call site.
- **Generated union wrapper type in v1** — deferred, not rejected: internal specs can't produce undiscriminated unions (C# has no union types to express them), so the most complex emitter in the generator would serve a case with no current consumer. Build it when a real external spec presents the shape.
- **`record` as the `objectStyle` default** — the user chose `class` as default with `record` available via the knob.
- **Running a C# formatter (dotnet format / CSharpier) on output** — rejected: external tool/runtime dependency; emitters produce formatted output directly, `dotnet build` smoke test guards correctness.
- **Per-request header overrides (TS `requestOptions.headers` parity)** — cut: idiomatic .NET already covers this via handlers/default headers.

## Acceptance criteria

- A config with `language: 'csharp'` and a valid fixture spec produces `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs` per tag in the target directory; `test:smoke:csharp` compiles that output with `dotnet build` and passes.
- An existing config with no `language` field generates TypeScript output identical to before the change (existing unit suite passes with assertions unchanged; only file locations/import paths may move).
- A config with `language: 'typescript'` and a C#-only option (e.g. `objectStyle`) fails TypeScript type-checking in the consumer's `opencodegen.config.ts`.
- Given a schema with all four required/nullable combinations, the generated DTO matches the cross-product table in Key decisions (required ⇒ `required` modifier; optional or nullable ⇒ `?` annotation), and deserializing a payload that omits a required property throws.
- With `objectStyle: 'record'` the same schema emits `public sealed record`; with `setterStyle: 'set'` properties use `set` instead of `init`.
- A spec with a discriminated `oneOf` (discriminator + mapping) generates an abstract base with `[JsonPolymorphic]`/`[JsonDerivedType]` such that deserializing a branch payload and testing `obj is Cat` works.
- A property emitted by ASP.NET as `oneOf: [{type: "null"}, {$ref: Address}]` generates `Address?` — no error, no union machinery.
- A spec with an undiscriminated multi-branch `oneOf` fails generation with an error message containing the schema name.
- A `$dynamicAnchor` template schema emits once as `PagedResult<T>`; an operation returning an instantiation has return type `Task<PagedResult<User>>`; no concrete `PagedResultOfUser`-style type exists in the output.
- An integer enum with `x-enum-varnames` emits a C# enum with those member names; a string enum whose values aren't valid C# identifiers still round-trips through the generated converter (serialize + deserialize yields the original wire value).
- An operation with a declared binary response (`application/pdf`, `image/*`, or octet-stream) returns `Task<FileResponse>`; disposing the `FileResponse` disposes the underlying response. An operation with a raw binary request body takes a `Stream` parameter.
- An operation whose declared error responses all reference one schema throws `ApiException<TError>` on a non-2xx status, with `Body` deserialized; mixed error schemas throw plain `ApiException` with the raw body readable via `ReadBodyAs<T>()`.
- An operation with `application/x-www-form-urlencoded` request body, a `text/event-stream` response, `deepObject` query style, or a nested-object multipart field fails generation with an error naming the operation.
- A Swagger 2.0 document is still rejected with the conversion hint, for both languages.
- Missing `operationId` falls back to the PascalCased path-segment name plus the `Async` suffix (`/api/Dalux/GetMeters` → `GetMetersAsync`).
- A method for an operation with required and optional query parameters has them as individual C# parameters (required positional, optional with `= null` defaults) — no generated options class exists in the output.

## Constraints

- Generated code compiles warning-free under `net8.0` with `<Nullable>enable</Nullable>` and default analyzers.
- No new runtime dependencies in the npm package; generated C# depends only on the BCL (no NuGet packages required by consumers).
- Large binary downloads must not buffer fully in memory (`ResponseHeadersRead`).

## Out of scope

- Swagger 2.0 conversion (retracted during design).
- Generated union-wrapper types for undiscriminated `oneOf`/`anyOf` (deferred until a real external spec needs it).
- Per-request header overrides on generated methods.
- `application/x-www-form-urlencoded` bodies, SSE (`text/event-stream`), multipart responses.
- Emitting a `.csproj` / NuGet packaging of generated output.
- Newtonsoft.Json support; .NET Framework 4.x consumers.
- Multi-target generation in a single run (run the CLI twice with two `--config` files).
- The TS-side guard-clause fixes for silently-dropped content types (separate work item; the asymmetry is documented here as intentional until then).
- OAS 3.2 features (the .NET generator only emits 3.2 from .NET 11; a version guard on the parser is part of the separate TS guard-clause item).

## Integration points

- `src/config/schema.ts` — discriminated union on `language`; `applyCodegenDefaults` gains a C# counterpart.
- `src/codegen/index.ts` — `generateCode` dispatches on language; `writeGeneratedFiles` skips Prettier for `.cs` files.
- `src/codegen/generics.ts`, operation parsing — shared analysis consumed by both generators; these modules stay at their current paths initially and are imported from both language directories (no up-front `shared/` directory — extraction happens when a second consumer actually needs a module).
- `tests/` — mirrors the new tree (`tests/codegen/csharp/`); `tests/smoke/` gains the `dotnet build` smoke test; .NET SDK becomes a documented dev prerequisite for smoke tests only.
- `CLAUDE.md` / `README.md` — pipeline, module map, and config schema sections gain the C# target.

## Deviations

- **2026-08-21 — Inline nested object schemas are emitted as synthesized named types, not rejected.** The spec as written left inline objects unaddressed, and the C# emitter's guard clause therefore threw on them (`type-map.ts`). Measured against real specs: the internal consumer spec has 0 such schemas, but Dalux FM 2.4.0 has 34, affecting 34 of its 158 top-level schemas (~22%) — so generation aborted outright for a spec of exactly the "external third-party" kind the Goal commits to serving. Resolution (user-approved): derive a name from the enclosing schema plus the property path (`Asset.data` → `AssetData`) and emit it as its own class/record, the same convention NSwag uses so C# consumers already expect the shape. A synthesized name that collides with an existing `components.schemas` entry **throws**, naming both — deterministic derivation is not the "guessing" the repo's no-implicit-defaults rule targets, but silently disambiguating a collision would be.
- **2026-08-21 — Internal `$ref`s are resolved everywhere, not silently skipped (8 sites).** Reviewing real-spec output found that `$ref`'d parameters, request bodies, success responses, error responses, path items, and multipart schema refs were each silently dropped rather than resolved — in both generators. Worst case measured: 77 of 77 templated Dalux FM operations emitted a method with no path parameter and a literal `{buildingId}` left in the URL, in C# *and* TypeScript (the TS instance predated this feature; `git show HEAD` confirms the same `if (!isRef(param))` filter). All eight sites now resolve via `resolveIfRef`/`resolveRef`. Rationale for resolving rather than throwing: this project throws only for shapes the target language cannot express (undiscriminated unions, `deepObject`, nested multipart, unsupported content types), and root `CLAUDE.md` documents internal `#/components/...` refs as *supported* — so a dropped internal ref was the generator failing its own contract, not a guard clause. External/URL refs keep their existing loud rejection.
- **2026-08-21 — Deferred, not overlooked: single-hop ref resolution.** `resolveIfRef`/`resolveRef` resolve exactly one `$ref` hop, so a doubly-aliased schema (`Foo = {$ref: Bar}`) still lands on a raw reference and falls through to a placeholder at multipart positions. Bad refs now throw and are tested; valid alias-of-alias chains are not chased. By the deterministic-answer standard this *should* be fixed, but the fix belongs in shared parser machinery that every path in both generators depends on, against zero incidence in either real spec — a poor risk trade to take at the end of this work. Backlog item, not an accepted limitation.
