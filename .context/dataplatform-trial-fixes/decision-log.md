# Decision log

## 2026-11-30: everything ships as one release, 0.5.0

- **Context:** the trial found a code-injection hole in both generators, in a package that is public on npm, beside 47 other fixes and improvements.
- **Decided:** one release, 0.5.0, with the escaping fix inside it (Thomas). The minor version, because renames such as `ApiHeaders` and synthesised names without `Async` break consumers.
- **Rejected:** a 0.4.1 security patch first, with npm deprecation and a GitHub advisory.
- **Consequence:** 0.4.0 stays exploitable until 0.5.0 is published, and no advisory names the affected versions.

## 2026-11-30: Swagger 2.0 is read through an optional peer dependency

- **Context:** EnergyKey publishes only Swagger 2.0, which NSwag reads directly and opencodegen rejected.
- **Decided:** `swagger2openapi` as an optional peer, imported on demand when a document declares `swagger: "2.0"`, external in the CLI bundle (Thomas).
- **Rejected:** a `preprocess` hook alone, and a converter written in-house.
- **Consequence:** one install makes Swagger 2.0 work. Without it the error names the install command.

## 2026-11-30: C# gets client interfaces and an aggregate client, without a registration helper

- **Context:** DataPlatformAU injects NSwag's `IDaluxApiV2Client`, and 15 tag clients would need 15 `AddHttpClient` registrations.
- **Decided:** with `clientInterfaces`, an `I{Tag}Client` per client and one aggregate client with its own interface, built from one `HttpClient`, creating each client on first use (Thomas chose interfaces plus aggregate).
- **Rejected:** a generated `AddXClient` helper, which needs `Microsoft.Extensions.Http` and breaks the no-NuGet contract.
- **Consequence:** one `services.AddHttpClient<IX, X>(...)` registers everything.

## 2026-11-30: every name is settled once, in a name table both generators read

- **Context:** each generator derived its own identifiers, so TypeScript broke on EnergyKey's `Energy reports` while C# handled it.
- **Decided:** `buildNameTable` in `src/codegen/naming.ts`, run by `analyseDocument`, with one identifier rule (Unicode letters kept), acronym-aware file stems and `operationName`/`schemaName`/`tagName` hooks. Inline sites are found by a pre-pass, `inline-sites.ts`, so names follow sorted location order.
- **Rejected:** fixing each naming bug per language, and lazy naming in discovery order.
- **Consequence:** `inline-sites.ts` is a third reading of schema shapes, kept in step through `classifyInlineSchema`.

## 2026-11-30: inline name collisions suffix, component and tag collisions throw

- **Context:** a synthesised-name collision threw in 0.4.0, which a user cannot fix in a third-party spec.
- **Decided:** inline names get a numeral suffix in sorted location order with one warning, and identical inline enums share one name. Component schemas and tags that collide stop generation naming both and the hook that renames one.
- **Rejected:** the 0.4.0 throw-on-collision policy.
- **Consequence:** reordering a spec renames nothing, and EnergyKey's duplicated enums become one type.

## 2026-11-30: C# keeps the first `allOf` ref as the base class

- **Context:** 0.4.0 flattened several refs, losing `Links` and the shared `Response` base in Dalux.
- **Decided:** the first ref is the base, the others are flattened through their own `allOf`, own properties win, and a base-chain clash with another type stops generation.
- **Rejected:** flattening everything.
- **Consequence:** `BuildingResponse : Response`, as NSwag generates it.

## 2026-11-30: generated C# qualifies every BCL reference with `global::`

- **Context:** a component schema named `Task` or `Stream` shadows the BCL type inside the generated namespace.
- **Decided:** every BCL reference is `global::`-qualified, so generated files carry no `using` directives.
- **Rejected:** a reserved-names table that renames such schemas.
- **Consequence:** one round of golden churn, and third-party schemas keep their names.

## 2026-11-30: stale generated files are removed by header, on by default

- **Context:** renamed TypeScript clients left 12 dead files in DataPlatformAU after the 0.3.0 upgrade.
- **Decided:** after a successful run, delete each file of the run's language whose first lines carry the generated header and which the run did not write. `cleanTarget` defaults to true (Thomas), with `--no-clean` to turn it off.
- **Rejected:** a manifest file, which earlier runs never wrote.
- **Consequence:** hand-written files in the target folder survive, and a failed run deletes nothing.

## 2026-11-30: a pre-release acceptance gate runs real third-party specs

- **Context:** 0.4.0 passed every gate because the fixtures only resembled the team's own API, and the trial's third-party specs found what the gates missed.
- **Decided:** `scripts/acceptance.ts` (`bun run acceptance`) generates and compiles both languages from a git-ignored spec list, and the release rule requires one third-party spec (Thomas chose the script over a one-off run).
- **Rejected:** a manual acceptance run for this release only.
- **Consequence:** the four trial specs passed it before the review.

## 2026-12-01: output file names are checked by one file set

- **Context:** the end-of-work review found `aggregateClientName: 'Types'` silently overwriting `Types.cs`, and C# tags `PetStore`/`Petstore` writing one file on Windows.
- **Decided:** every generated file goes through `generated-files.ts`, which refuses a name an earlier file holds, ignoring case (Thomas approved the fix).
- **Rejected:** the name table's file-name proxies (a stem map, an aggregate case check).
- **Consequence:** a new output file must be added through the file set.

## 2026-12-01: a `$ref` written with a literal `%` still resolves as written

- **Context:** strict percent-decoding of `$ref`s, added for springfox names, rejected keys such as `Discount%` that 0.4.0 matched literally.
- **Decided:** `normalizeLiteralRefs` rewrites each `$ref` that resolves only when read as written to its standard encoding before generation (Thomas approved the fix).
- **Rejected:** decoding leniently at every reader.
- **Consequence:** readers decode strictly, and specs that worked in 0.4.0 still work.

## 2026-12-01: NSwag's spec extensions are read as fallbacks

- **Context:** the consumer review fed an NSwag-produced spec, whose 65 enums came out as `_0`, `_1` because only `x-enum-varnames` was read.
- **Decided:** read `x-enumNames` behind `x-enum-varnames`, and `x-dictionaryKey` in NSwag's object form behind `x-dictionary-key`. A dereferenced key enum stops generation (Thomas).
- **Rejected:** a README note that NSwag-produced specs lose enum names, and the earlier no-fallback-alias decision.
- **Consequence:** NSwag-produced specs get named enums and typed dictionary keys, and our own extensions still win.

## 2026-12-01: TypeScript throws on an empty body for a non-nullable response

- **Context:** `request()` returned `undefined` for a 204 or empty body while the method was typed `Promise<T>`, and C# already throws for the same case.
- **Decided:** throw `ApiError` with C#'s wording. A nullable response returns `null` or `undefined` per `nullableType` (Thomas).
- **Rejected:** keeping `undefined` and documenting the difference.
- **Consequence:** a wrong server answer fails at the call. DataPlatformAU's `GetFilterById` throws until it answers 404.

## 2026-12-01: the TypeScript client takes a custom fetch and request defaults

- **Context:** cookie-authenticated apps need `credentials: 'include'`, and tests need an injected fetch.
- **Decided:** optional `ApiConfig.fetch` and `ApiConfig.requestInit`, merged under the generated method, body, headers and signal (Thomas).
- **Rejected:** `fetch` alone, and leaving it in the backlog.
- **Consequence:** cookie auth is one config line.

## 2026-12-01: a shared inline enum is named after its common property

- **Context:** a deduplicated enum took the first location's name, so EnergyKey's measure type read `EnergyReportMeasureType` everywhere.
- **Decided:** when every location uses one property name, the enum takes that name if free. Otherwise the first-location name stays (Thomas).
- **Rejected:** always the first-location name.
- **Consequence:** NSwag-like names in the common case. Locations with different property names (`consumptionType`, `metricType`) keep the first-location name.
