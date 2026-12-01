---
status: superseded
superseded: 2026-12-01
branch: feature/0.5.0
---
# DataPlatform Trial Fixes Design

**Created:** 2026-11-30
**Updated:** 2026-12-01

## Why

opencodegen 0.4.0 was tried against four real APIs (DataPlatformAU's own, Dalux 2.1.0 and 2.5.0, EnergyKey) as a replacement for NSwag, in both languages. The trial found a code-injection hole, a schema bug that empties most Dalux types, generation failures on third-party naming, and a set of gaps that keep the Dalux and EnergyKey C# clients on NSwag. The bar is that opencodegen is equal to or better than NSwag. Every finding in the trial's feedback is agreed and ships in one release, 0.5.0.

The feedback lives at `C:\Users\ThomasCarstensen\Git\DataPlatformAU\.local\opencodegen-0.4.x\feedback.md`, with the four specs beside it. Item IDs in Part 2 (S1, T3, C12 and so on) are that file's, and each is restated where it is used.

## What it must do

- Escape every piece of spec text that reaches generated code, in both languages, so that a spec can never inject code that runs.
- Turn every tag, schema name, enum value and inline name into a valid, unique identifier, so that any third-party spec generates and compiles.
- Keep a schema's own properties beside `allOf`, and inherit through every level of `allOf`, so that Dalux types are no longer empty.
- Synthesise an inline type once, under the schema that owns it, and name inline operation schemas in TypeScript as C# already does, so that callers get one shared type instead of copies or `unknown`.
- Send `Accept` for the declared response types, and put `Content-*` headers where .NET accepts them, so that servers answer in a format the client can read.
- Carry `[EnumMember]` on C# string-enum members, so that code reading wire values by reflection keeps working after leaving NSwag.
- Treat every declared success response as success, and an empty non-nullable body as an `ApiException`, so that no response body is dropped and no failure surfaces as a JSON error.
- Offer C# options for `decimal`, `DateTime`, extension data, open enums, leaving nulls out of bodies, and interfaces with an aggregate client, so that NSwag consumers can move over without rewriting their code.
- Read Swagger 2.0 when `swagger2openapi` is installed, so that EnergyKey needs no separate conversion step.
- Remove files an earlier run generated and this run did not, so that renamed clients leave no dead files.
- Document every parameter, body and return in both languages, from summary and description, so that the spec's documentation reaches the caller.
- Close the remaining small fixes and improvements in the feedback, listed in Part 2, so that 0.5.0 answers the whole trial.

## How it works, front to back

1. **CLI entry** (*changed*). Takes `--source` and `--target` beside `--config`, and they override the config's values. `--no-clean` turns off the cleanup in stage 7. The version log no longer doubles its `v`.
2. **Load config** (*changed*). Accepts the new options: in both languages, open enums, acknowledged bodyless operations, the cleanup switch and naming hooks for operations, schemas and tags, and for C# also number type, date-time type, extension data, null omission and client interfaces. An absent option keeps today's output, and an illegal value is rejected as today.
3. **Parse spec** (*changed*). A Swagger 2.0 document is converted in memory when `swagger2openapi` is installed. Without it, the current error stays, now naming the install command.
4. **Analyse the document** (*changed*). It also settles every name once. Tags, schema names and inline names become identifiers. Two schema or tag names that become the same identifier after casing stop generation with an error naming both and pointing at the naming hooks. Inline enums with identical values share one name, and any other clash between inline names gets a numeral suffix with a warning. The naming hooks run here. Both generators read these names instead of deriving their own.
5. **Generate TypeScript** (*changed*). Types keep their own properties beside `allOf`, extend several refs with `interface extends`, and name inline operation schemas. Enum keys are unique, and every comment and literal is escaped. The base sends `Accept`, exports `RequestOptions` and `ApiHeaders`, and formats form-data dates by their declared format. Methods document every argument. DataPlatformAU's TypeScript client picks these up on its next regeneration, with the breaking renames listed in the changelog.
6. **Generate C#** (*changed*). One generation context runs through types and clients, so every type lands in `Types.cs` and synthesised names cannot clash across files. With several refs, the first stays the base class and the rest are flattened through every level. String-enum members get `[EnumMember]`, and properties always get `[JsonPropertyName]`. Clients send `Accept`, route `Content-*` headers, guard path parameters and wrap failures in a richer `ApiException`. With the interfaces option on, each client gets an interface, and an aggregate client with its own interface wraps them all. This is what lets DataPlatformAU's Dalux and EnergyKey clients leave NSwag.
7. **Format and write** (*changed*). Once every file is written, it deletes each file of the same language in the target folder that carries the generated header and was not produced by this run, and logs each deletion. Every release since 0.2.0 wrote that header. A file without it is never touched, a failed run deletes nothing, and a file that cannot be deleted stops the run with its path.

## Choices that shape the code

- **Spec text is untrusted input, escaped at one place per output context.** Generated files run as code, and a spec is often fetched from a third party, so every spec string reaches the output through an escaper chosen by where it lands: a comment, a string literal or an identifier. TypeScript comments replace `*/` with `*\/`. C# doc comments split on every line terminator C# recognises (CR, LF, CRLF, U+0085, U+2028, U+2029), so each line keeps its `///`. String literals go through `JSON.stringify` in TypeScript and a C# literal escaper that also escapes those terminators and other control characters. `x-enum-varnames` entries (and NSwag's `x-enumNames`, read when `x-enum-varnames` is absent) must already be valid identifiers, or generation stops naming the entry. Rejected: escaping at each call site, which is how the TypeScript enum literals and the C# lone-CR case slipped through in 0.4.0.

  *In the code:* `formatJsDoc` and `formatEnumValue` (TypeScript `types/identifiers.ts`), `formatXmlDoc` and `formatCsharpStringLiteral` (C# `identifiers.ts`) become the only paths for spec text, and every raw `'${...}'` or `"${...}"` built from spec text in either generator is routed through them. `readEnumVarNames` validates identifiers. The sweep covers the whole of both generators, not only the places named here. Rules out any new emission of spec text that bypasses these helpers.

- **Names are settled once, in the document analysis, and both generators read them.** Today each generator derives its own identifiers and file names, which is why TypeScript breaks on `Energy reports` while C# handles it. One identifier function splits on anything that is not a letter or digit (Unicode letters kept), uppercases the first letter of each segment while keeping its inner casing (`HTTPRequest` stays `HTTPRequest`, `userDTO` gives `UserDTO`), prefixes a leading digit with `_`, and the file name is derived from the same result with acronym-aware kebab-casing (`IoTData` gives `iot-data`). The shared module settles word splitting, collisions and file names. Each language keeps a thin layer of its own for reserved words and escaping (`@class` in C#, a `Param` suffix in TypeScript), so no name is valid in only one language. The names of the generated C# types (`BaseClient`, `ApiException`, `FileResponse`, the client interfaces and the aggregate) enter the same table, so a tag or schema that would take one of them is a collision. Component schema names and tags that collide stop generation naming both, since the spec author owns them, and the error points at two new config hooks, `schemaName` and `tagName`, shaped like the operation-name hook, which let a consumer rename either without editing a third-party spec. Synthesised inline names that collide get a numeral suffix and a warning, since nobody can rename them in a spec. Suffixes are assigned in sorted location order, not discovery order, so reordering a spec does not rename a type, and the warning prints each location with its name. This reverses the documented "synthesised-name collision throws" policy. Properties and C# enum members that collide after casing (`user_id` and `userId`) get the same suffix and warning, which is safe because every C# property now carries its wire name. Inline enums with identical ordered value lists (and identical member names) share one name: the property's alone (`MeasureType`) when every location has the same property name, none is an operation's body or response, and the name is still free, else the name of the first location in sorted order. Rejected: a per-language fix of each naming bug, which keeps the drift that produced them.

  *In the code:* `src/codegen/naming.ts`, run from `analyseDocument`, builds the `NameTable` in `DocumentAnalysis.names`: schema identifiers, per-tag class names and file stems (`toIdentifier`, `toFileStem`), operation base names after the hooks, client interface and aggregate names, the `taken` map of every claimed name, and the settled inline names. A pre-pass, `src/codegen/inline-sites.ts`, finds every inline enum, object and operation-root union site once, so suffixes follow sorted location order rather than discovery order. `stripTagPrefix`, `operationBaseName` and `methodNamesForTag` moved there from `operations.ts`, and `resolveClientFileNames`, TypeScript's `toKebabCase` and C#'s `toPascalCase` are gone. `claimSynthesizedName` now only stops a name being emitted twice. Reserved names are per language (`CSHARP_GENERATED_TYPE_NAMES`, `tsGeneratedTypeNames`). The enum-member rule `enumMemberIdentifier` is shared by both languages. Rules out a generator computing a schema or client identifier on its own.

- **`allOf` merges own properties last, and C# keeps the first ref as the base.** A schema's own `properties` and `required` beside `allOf` win over its members in both languages: on a name clash the own property replaces the member's. In TypeScript, several refs become `interface X extends A, B`, falling back to an intersection (with the warning kept only for the fallback) when a member is inline or is a ref to a schema not emitted as an interface. In C#, the first ref stays the base class, as NSwag does, and every other ref is flattened with its full property set, recursing through its own `allOf`. A flattened property the base chain already declares is skipped when the resolved C# type strings match and stops generation naming both when they do not, because `TreatWarningsAsErrors` turns member hiding into a build failure. Rejected: flattening everything (0.4.0), which loses the shared `Response` base.

  *In the code:* one language-neutral merge, `mergeAllOf` in `src/parser/resolver.ts`, returns `MergedProperty` entries (members first, recursively, own properties last, each tagged with its owning schema, `required` as the union of all parts). TypeScript's `generateAllOfInterface` uses it with `extends A, B`, `Omit<Member, "x">` when an own property replaces a member's, and a codegen error when two members declare one property differently. C#'s `generateAllOfType` keeps the first ref as base and flattens the rest through `splitAllOfMembers`, skipping or throwing on base-chain clashes. The date analysis follows the merged list. `mergeAllOfProperties` is removed.

- **An inline type is synthesised under the schema that owns the property.** When C# flattens `Asset` into `AssetResponse`, `Asset.data` still synthesises `AssetData`, so list items and single responses share one class. Rejected: naming after the flattened parent (0.4.0), which gives `AssetResponseData` beside `AssetData` once own properties are kept.

  *In the code:* the owner travels from `mergeAllOf` into `generateProperties`, which resolves each property's type under `schemaScope(owner)`. No new module.

- **One C# generation context, and every type in `Types.cs`.** Today the types pass and the clients pass each build a context, so their synthesised names cannot see each other, and inline types from operations land in client files. One context is created once, operations are resolved before `Types.cs` is rendered, and `Types.cs` holds every type. This closes the cross-pass collision gap recorded in `CLAUDE.md`, and the per-tag drain and its cursor disappear. Synthesised operation names drop the method's `Async` (`PostContactPersonsBody`). Rejected: seeding a second context from the first, which keeps two passes that must agree.

  *In the code:* `generateCsharpCode` (C# `index.ts`) creates the one context, which also carries the resolved config, and generates the clients first so every operation's inline types are queued before `Types.cs` is rendered (component schemas, then inline objects, then inline enums). `generateCsharpTypes` and `generateCsharpClients` require it. `InlineTypeCursor` and the per-tag drain are removed. Every BCL reference is `global::`-qualified, so generated files carry no `using` directives, and `Enumerable.Select` is called statically.

- **TypeScript operation schemas go through the type emitter, and inline ones are hoisted to named types.** The client-side resolver has no case for inline objects, enums or unions, so they become `unknown` or `string`. Operation schemas are resolved by the same emitter as component schemas, with the operation as the parent, so inline shapes become named types in `types.ts` with the C# names (`PostContactPersonsBody`, `GetEnergyReportListMeasureType`). This retires most of the two-resolver split recorded in `src/codegen/CLAUDE.md`. Rejected: adding the missing cases to the client resolver, which deepens the drift.

  *In the code:* `getTypeFromSchema` (`clients/type-resolution.ts`) keeps its callers but is a thin wrapper with no shape handling: at an operation site it calls `operationTypeString` (new `typescript/types/operation-types.ts`), elsewhere `schemaToTypeString`. One `GenerationContext` serves schemas, error types and clients, and `types.ts` is rendered last (`declareSchemas`, `renderTypesFile`), with a new `// Operation schemas` section. Only operation roots are hoisted. Inline objects nested in component properties stay inline as in 0.4.0. `extractImportedTypes` keeps working on the plain names. The date analysis agreement test still passes.

- **`Accept` lists the media types of the response family the client reads.** When an operation declares JSON beside XML, only the JSON types go out, so the server never picks one the client cannot parse. Text and binary responses send their declared types. Several types are comma-joined in declared order, with no q-values. No declared response content sends no `Accept`. In TypeScript, config and per-request headers override it. In C#, a consumer overrides it in the `PrepareRequest` partial hook or a `DelegatingHandler`, since a request header wins over `HttpClient.DefaultRequestHeaders`. Rejected: a fixed `application/json` as NSwag sends, which is wrong for text and file responses.

  *In the code:* both languages read `acceptedContentTypes` (`src/codegen/content-types.ts`, built on the non-throwing `pickContentType`). TypeScript passes it as `accept` in the `request()` options, C# sets it per method. The shared `successResponseCodes`/`findSuccessContent` in `operations.ts` decide which response that is.

- **C# interfaces and the aggregate client, without a registration helper.** With `clientInterfaces` on, each tag client implements `I{Tag}Client`, and one aggregate client takes one `HttpClient`. It is named `aggregateClientName` when set, else the identifier of `info.title` plus the `clientSuffix`. It and exposes every tag client through its interface. It is registered with one standard call, `services.AddHttpClient<IDaluxClient, DaluxClient>(...)`, which the README shows. Rejected: a generated `AddDaluxClient` helper, because it needs the `Microsoft.Extensions.Http` package and would break the generated code's no-NuGet contract. That one call already does what the helper would.

  *In the code:* `csharp/clients.ts` emits each interface in its client file and the aggregate (class and interface) in its own file, exposing each client as a property named by the tag identifier. `csharp/method.ts` builds a method as `CsharpMethod` data rendered either as a class member or an interface member. Interface and aggregate names claim in the name table (`ClientInterfaceNames`). `aggregateClientName` without `clientInterfaces` is a loader error.

- **Stale files are found by the generated header, after every write has succeeded.** Once every file of the run is written and formatted, a file in the target folder with the current language's extension (`.ts` or `.cs`), whose first five lines contain that language's exact header line, and which this run did not write, is deleted. Each deletion is logged at normal verbosity. A failed run deletes nothing. `cleanTarget: false` in the config, or `--no-clean` on the command line, turns the cleanup off, for a folder shared by two configs. Rejected: a manifest file, which earlier runs never wrote, so the header scan would still be needed for the 0.3.0 and 0.4.0 leftovers, and the manifest would add a file to the consumer's folder.

  *In the code:* `removeStaleFiles` (`src/codegen/index.ts`), called by the CLI's generate command after the write step. Whether two files of one run would overwrite each other is a separate check on the names themselves, ignoring case, in `src/codegen/generated-files.ts`, through which every generated file of both languages is added. Only the target folder itself is scanned, since output is flat, and this run's names are compared ignoring case so a case-only rename on Windows never deletes the new file. The header lines are shared constants in new `src/codegen/file-headers.ts`, read by the emitters and the scan.

- **Swagger 2.0 goes through an optional peer dependency.** `swagger2openapi` is loaded on demand only when a document declares `swagger: "2.0"`. When it is missing, the current error remains with the install command. Rejected: a built-in converter, a large body of code for a format the tool does not otherwise support, and a hard dependency, which every OpenAPI 3 user would carry.

  *In the code:* the parser calls the adapter in new `src/parser/swagger2.ts`, which dynamically imports the package (types in `src/parser/swagger2openapi.d.ts`). `package.json` gains it as an optional peer and a dev dependency pinned at 7.0.8, and `build:cli` marks it external. swagger2openapi renames springfox names (`Page«Report»` to `Page_Report_`), which the name table then turns into identifiers. The adapter takes its loader as a parameter, so a test drives the not-installed path even though the dev dependency is installed. Converted springfox names reach `$ref`s percent-encoded or JSON-Pointer-escaped (`~0`, `~1`), so `extractRefName` and `schemaRef` decode and encode both forms.

## Total footprint

| What | Count | Which |
|---|---|---|
| New source files | 9 | `src/codegen/{naming,inline-sites,file-headers,generated-files}.ts`, `src/codegen/csharp/bcl.ts`, `src/codegen/typescript/types/operation-types.ts`, `src/parser/{swagger2.ts,swagger2openapi.d.ts}`, `src/errors.ts` |
| Changed source files | 40 | all of `src/codegen/csharp/`, most of `src/codegen/typescript/`, `src/codegen/{index,operations,content-types,document-analysis,schema-extensions}.ts`, `src/config/{schema,loader,csharp-namespace}.ts`, `src/parser/{index,resolver}.ts`, `src/cli/`, `src/index.ts` |
| New test files | 9 | `tests/codegen/{naming,operations,stale-files}.test.ts`, `tests/codegen/csharp/{options,client-surface}.test.ts`, `tests/codegen/typescript/operation-types.test.ts`, `tests/parser/swagger2.test.ts`, `tests/smoke/{hostile-text,third-party-shapes}.test.ts` |
| New test fixtures and helpers | 6 | `tests/fixtures/{hostile-text-spec,third-party-shapes-spec}.json`, `tests/helpers/{tsc,dotnet,documents}.ts`, `tests/smoke/csharp-fixture/Program.cs` (the smoke project is now an executable targeting net8.0 and net10.0), and `tests/fixtures/swagger-2.json` enriched |
| Changed tests | most suites | every golden the renames, `Accept`, `[JsonPropertyName]`, `global::`, JSDoc and the `Types.cs` move touch |
| Docs | 5 | `README.md`, `CHANGELOG.md` (tracked), root `CLAUDE.md`, `src/codegen/CLAUDE.md`, `src/parser/CLAUDE.md` (local, git-ignored) |
| New script | 1 | `scripts/acceptance.ts` (`bun run acceptance`), reading `.local/acceptance-specs.json` or paths as arguments |
| Package | 3 | `package.json` (0.5.0, optional peer and dev dependency `swagger2openapi`), `bun.lock`, `package-lock.json` |

## Deliberately not here

- **A registration helper for the aggregate client.** It needs a NuGet package in the consumer's generated code, and one `AddHttpClient<I, T>` line does the same.
- **A prefix or suffix option for schema names that shadow DOM globals.** A consumer can alias the import (`import type {Response as DaluxResponse}`). Only the generated `HeadersInit` is renamed, since it is ours.
- **Changing the reviver order.** A reviver returning `undefined` deletes a key or leaves an array hole, so null conversion cannot run inside the parse. The order is documented in the `reviver` JSDoc instead.
- **Committing the four real specs as fixtures.** They are third-party documents. Minimal fixtures rebuild each shape, and the real specs are run locally as the acceptance check.
- **Workarounds for DataPlatformAU's own spec issues.** The feedback's "Not for opencodegen" list is fixed in that repo.

---

# Part 2: for the agent that builds it

## Behaviour

### 1. CLI entry

- **Source and target flags (T12).** When `--source` or `--target` is given, then it overrides the config's value, and the README states that paths in a config resolve from the config file's folder.
- **Version log (T5).** When `info.version` is `v1`, then the log reads `v1`. When it is `1.1`, then it reads `v1.1`.

### 2. Load config

- **Defaults keep today's output.** When none of the new options is set, then the generated output differs from 0.4.0 only by the fixes in this spec, never by a new option's effect.
- **New options in both languages.** `openEnums: boolean` (default false), `acknowledgedBodylessOperations: string[]` (default empty), `cleanTarget: boolean` (default true), and three naming hooks (default absent): `operationName(op)`, where `op` is `{operationId?: string, method: string, path: string, tags: string[]}`, `schemaName(name: string)` and `tagName(tag: string)`. Each hook returns a base name before language casing (and before C#'s `Async`), or `undefined` for the default.
- **New C# options.** Besides those, `numberType: 'double' | 'decimal'` (default `'double'`), `dateTimeType: 'DateTimeOffset' | 'DateTime'` (default `'DateTimeOffset'`), `additionalProperties: 'ignore' | 'extensionData'` (default `'ignore'`), `omitNullProperties: boolean` (default false), `clientInterfaces: boolean` (default false), `aggregateClientName?: string`.
- **Validation.** When an option holds an illegal value or a non-function hook, then loading stops naming the option and the legal values, as the existing checks do.

### 3. Parse spec

- **Swagger 2.0 converted (S4).** When the document is Swagger 2.0 and `swagger2openapi` is installed, then it is converted in memory (with its `patch` option) and generation continues. When it is not installed, then generation stops with the current message plus the install command, in the bundled CLI too.
- **Encoded `$ref` names.** When a `$ref` carries a percent-encoded or `~0`/`~1`-escaped schema name, then it resolves to the `components.schemas` key of the decoded name.

### 4. Analyse the document

- **One identifier rule (T2).** When a tag is `Energy reports`, `v1.0`, `Foo/Bar` or `1st`, or a schema is `Page«List«Item»»`, then both languages generate and compile, with the class names `EnergyReportsClient`, `V10Client`, `FooBarClient`, `_1stClient` and the type `PageListItem`.
- **File names follow the identifier (T2).** When tags are `IoTData`, `HTTPRequest`, `UserProfile` and `æbler`, then the TypeScript files are `iot-data-client.ts`, `http-request-client.ts`, `user-profile-client.ts` and `æbler-client.ts`, and each class name matches its file.
- **Component name collision (S3).** When two component schemas, or two tags, become the same identifier after casing (`Page_List_Foo_` and `PageListFoo`), or one takes a generated C# type's name (`ApiException`), then generation stops in both languages naming both and pointing at the `schemaName`/`tagName` hooks. With a hook renaming one of them, generation succeeds.
- **Inline name collision (S7).** When a synthesised inline name equals a component name or another synthesised name, then the synthesised one (never a component) gets a numeral suffix (`MeasureType2`), assigned in sorted location order, and one warning lists each location with its name. Reordering operations in the spec does not change the names.
- **Property and member collision.** When two properties of one type, or two C# enum members, become the same identifier (`user_id` and `userId`), then the later in sorted order gets a numeral suffix with a warning, and each keeps its wire name.
- **Inline enum dedupe (S7).** When inline enums at several locations have identical ordered value lists and identical member names (`x-enum-varnames` or `x-enumNames`), then one enum is emitted and every location uses it. It takes the property name alone when every location shares it, none is an operation's body or response, and the name is free once every other site is named, else the name of the first location in sorted order. EnergyKey's measure-type enum appears once per language.
- **Naming hooks (S8).** When `operationName`, `schemaName` or `tagName` returns a string, then that is the base name both languages case (TypeScript camelCase for methods, PascalCase for types, C# PascalCase plus `Async` for methods), and synthesised names use it. When it returns `undefined`, then the default naming applies.
- **Synthesised names without `Async` (C7).** When C# synthesises a type from an operation, then the name has no `Async` (`PostContactPersonsBody`, `GetEnergyReportListUsingGET1MeasureType`).

### 5. Generate TypeScript

- **No injection (T1).** When a description or summary contains `*/`, or an enum value, `const`, discriminator value or header name contains a quote, backslash or line break, then the generated file compiles and contains no live code from the spec text.
- **Own properties beside `allOf` (S1).** When a schema has one `$ref` in `allOf` and its own `properties`, then the interface extends the ref and declares the own properties. Dalux 2.1.0 has no empty `extends` interfaces, and `dates.ts` covers every date position in its component schemas (the feedback counted 6 of 38 covered in 0.4.0).
- **Several refs (T18).** When `allOf` holds several refs to object interfaces, then the output is `interface X extends A, B {...}` with no warning. Otherwise the output is an intersection and one warning is printed.
- **Inline operation schemas (T3).** When a parameter, body or response schema is an inline object, enum or union, or an array whose items are one, then it (or its item type) is emitted as a named type in `types.ts` and the method uses it. A free-form object with no properties keeps today's type. Dalux `postContactPersons` takes a named body type, and EnergyKey's 13 enum query parameters use enum types.
- **Enum keys (T4).** When enum values map to the same key (`"a b"`, `"a-b"`, `"a_b"`, or `"d"` and `"D"`), then later keys get `_2`, `_3` with one warning. An empty value gets the key `Empty`, and non-ASCII letters are kept (`"æble"` gives `Æble`).
- **JSDoc (T6).** When an operation has a summary and a description, then both appear, summary first. Every argument has an `@param` line. `@returns` carries the success response's description and is left out when there is none. Multi-line text keeps ` * ` on every line.
- **Form-data dates (T7).** When a multipart field is `format: date`, then it is sent as local `YYYY-MM-DD`, and `date-time` stays ISO.
- **Success codes (T8, both languages).** When an operation's success is declared as `2XX`, `206` or any 2xx code, then its body is typed and returned. The success response is the first with content in this order: explicit 2xx codes ascending, then `2XX`. When no response other than `default` is declared, then `default` is also the success response. The bodyless warning applies the same rule.
- **Optional body (T9).** When `requestBody.required` is not true, then the body argument is optional (`body?`), or `body: T | undefined` when the grouped `params` argument after it is required.
- **Upload content type (T10).** When a `Blob` is uploaded to an operation that declares a concrete content type, then the declared type is sent. The Blob's own type is used only when the declared type is a wildcard (`*/*`, `image/*`). The `contentType` comment matches the code.
- **Accept (S5).** When an operation declares JSON and XML responses, then `Accept: application/json` (the declared JSON types) is sent, and a config or per-request `Accept` overrides it. A declared wildcard (`*/*`) is sent as declared.
- **Reserved header parameters, both languages.** Header parameters named `Accept`, `Content-Type` or `Authorization` (any case) are ignored, as OpenAPI requires, and generate no argument.
- **Exports (T11, T14).** `base.ts` exports `RequestOptions`, which replaces the inline `{headers?, signal?}` in every method signature, and `ApiHeaders`. `HeadersInit` is no longer exported.
- **Plain query code (T13).** When a date query parameter has an identifier-shaped name, then the generated key is plain (`dateFrom:`), and no `params?.` follows a `params ?` test.
- **Bodyless warning acknowledged (T15, both languages).** When every flagged operation is listed in `acknowledgedBodylessOperations` (by operationId or `METHOD /path`), then no warning is printed. Unlisted ones still warn.
- **Reviver order documented (T16).** The `reviver` JSDoc states that null conversion runs after it.
- **Required and nullable (T17).** When `nullableType` is `'undefined'` and a property (not a parameter) is required and nullable, then it is emitted as optional (`weight?: number`). With `'null'`, the output is unchanged.
- **Binary alias (T19).** When a component schema is `format: binary`, then it is emitted as `Blob`, matching the body that uses it.
- **Object-typed parameters (S6).** When a header, query or path parameter is `type: object` with no `properties`, then it is typed `string`. Any other non-primitive, non-array parameter stops generation naming the operation and parameter.
- **Open enums (S9).** When `openEnums` is true, then each enum's type also accepts other values (`| (string & {})`, or `| (number & {})` for integer enums). Dictionary key types (`<Enum>Key`) are unaffected.

### 6. Generate C#

- **No injection.** When a description contains a lone CR, U+2028, U+2029 or U+0085, or any string literal source contains them or other control characters, then the generated code compiles and contains no live code from the spec text.
- **Own properties beside `allOf` (S1).** When a schema has one `$ref` in `allOf` and its own `properties`, then the class derives from the ref and declares the own properties. Round-tripping `{"items":[{"data":{"assetId":"1"}}]}` through `AssetResponseList` keeps `data.assetId`.
- **Several refs (C1).** When `allOf` is `[Response, Building]` and `Response` is itself `allOf[LinkList]`, then `BuildingResponse : Response` and declares `Building`'s full property set, and `Links` is reachable. A flattened property the base chain declares with the same type is skipped, and with a different type generation stops naming both.
- **One owner per inline type (C2).** When `Asset.data` is inline and `Asset` is flattened into `AssetResponse`, then only `AssetData` exists and both use it.
- **Every type in `Types.cs` (S7).** When operations carry inline schemas, then their types are in `Types.cs`, and client files hold only clients.
- **BCL names cannot be shadowed.** When a component schema is named like a BCL type the output uses (`Task`, `Stream`, `Uri`, `Guid`, `JsonElement`), then the output still compiles, because every BCL type reference in generated code is written `global::`-qualified.
- **`[JsonPropertyName]` always (C3).** Every property of every emitted type (DTOs, synthesised types, generic templates) carries `[JsonPropertyName("<wire name>")]`, so `OuterPolygon` is written as `OuterPolygon`.
- **`Content-*` headers (C4).** When a header parameter's name starts with `Content-` (any case, `Content-Type` excluded as above), then it is added to `request.Content.Headers`. When the operation has no request body, then generation stops naming the operation and header. A header that `TryAddWithoutValidation` rejects throws at call time naming the header.
- **Object-typed parameters (S6).** As in TypeScript: `type: object` with no `properties` is `string`, other non-primitive, non-array parameters stop generation.
- **`[EnumMember]` (C5).** When an enum is a string enum, then every member carries `[EnumMember(Value = "<wire value>")]`. Integer enums get none, since their wire value is the number.
- **Accept (S5).** As in TypeScript, the method sets `Accept` from the declared response family.
- **Empty non-nullable body (C6).** When a non-nullable response arrives empty, then an `ApiException` carrying the status is thrown, with a message saying the body was empty for a response declared non-nullable.
- **Converter exception (C8).** When a string-enum converter reads a non-string token, then it throws `JsonException`.
- **Open enums (S9).** String-enum converters match case-insensitively when no exact match exists and the case-insensitive match is unique. When `openEnums` is true, then each string enum has an `Unknown` member (`UnknownValue` if `Unknown` is taken) that unknown values read as.
- **Number type (C9).** `format: float` gives `float`, `double` gives `double`, `decimal` gives `decimal`, and a `number` with no format gives the `numberType` option's type.
- **Date-time type (C10).** When `dateTimeType` is `'DateTime'`, then `date-time` maps to `DateTime`. The README documents how each type handles a timestamp without an offset.
- **Extension data (C11).** When `additionalProperties` is `'extensionData'`, then the root type of each generated inheritance chain (never a derived type, since System.Text.Json rejects two extension-data members in one hierarchy) whose schema does not forbid additional properties has `[JsonExtensionData] public IDictionary<string, JsonElement> AdditionalProperties`, initialised empty, as NSwag names it. Unknown fields survive a round trip, also through a derived type. A schema that already has an `AdditionalProperties` property stops generation naming it.
- **Interfaces and aggregate (C12).** When `clientInterfaces` is true, then each client implements `I{Tag}Client`, and one aggregate client with its own interface exposes every tag client. Generated code registers nothing, and the README shows the one `AddHttpClient<I, T>` call. When false, the output is unchanged.
- **Partial hooks (C13).** `BaseClient` declares `partial void PrepareRequest(HttpClient client, HttpRequestMessage request, string url)`, `partial void ProcessResponse(HttpClient client, HttpResponseMessage response)` and `static partial void UpdateJsonSerializerSettings(JsonSerializerOptions settings)`, the declarations of NSwag's System.Text.Json mode, called at the same points. A consumer implements them in a `partial class BaseClient` of their own, and the README carries a migration table (including that `BaseUrl` is replaced by `HttpClient.BaseAddress`).
- **ApiException (C14).** It exposes the response `Headers`, uses the declared response description in its message (after the status and reason phrase, `HTTP 404: Not Found - Upload session not found`) only when the body is empty, has a constructor taking an inner exception, and a JSON read failure becomes an `ApiException` naming the request URI and status, with the `JsonException` inner.
- **XML docs (C15).** Methods carry `<summary>`, `<remarks>` (description when a summary exists), `<param>` per documented argument and `<returns>` from the success response description. Tag clients carry the tag description.
- **TimeSpan (C16).** When a string schema's `pattern` is exactly `^-?(\d+\.)?\d{2}:\d{2}:\d{2}(\.\d{1,7})?$`, then it maps to `TimeSpan`, sent as `ToString("c")`. TypeScript stays `string`.
- **Out-of-order discriminators (C17).** The derived options set `AllowOutOfOrderMetadataProperties = true` under `#if NET9_0_OR_GREATER`.
- **Path guards (C18).** A string path parameter that is null throws `ArgumentNullException`, and one that is empty throws `ArgumentException` (both from `ArgumentException.ThrowIfNullOrEmpty`).
- **Omit nulls (C19).** When `omitNullProperties` is true, then request bodies leave out null properties.
- **Small items (C20).** `BaseClient`'s `HttpClient` and `JsonOptions` are protected properties. No generated file has a `using` directive, since every BCL reference is `global::`-qualified, so none can be unused. No `.ToString()` on `string` values. The README states that enum members are renamed from wire values.

### 7. Format and write

- **Stale files removed (S2).** When the run has written every file and the target holds a file with the current language's extension and exact header line that this run did not write, then it is deleted and the deletion is logged at normal verbosity. A file without the header, such as `client.ts` or NSwag's `api.ts`, a file of the other language, and every file after a failed run are untouched. With `cleanTarget: false` or `--no-clean`, nothing is deleted. A failed deletion stops the run naming the file.

### Acceptance across the four specs

- **The trial's specs pass.** When the four specs beside the feedback are generated, then the TypeScript output compiles under `strict` and `verbatimModuleSyntax`, the C# output builds under net8.0 with zero warnings with default options and with `objectStyle: 'record'` plus `setterStyle: 'set'`, and the Swagger 2.0 EnergyKey spec generates when `swagger2openapi` is installed.
- **A repeatable pre-release acceptance gate.** A script reads a git-ignored list of spec paths, generates both languages for each, compiles the TypeScript under `strict` and `verbatimModuleSyntax`, and builds the C# under net8.0 in both object styles, failing on any error or warning. The README's release section and root `CLAUDE.md`'s "before every release" rule require running it on at least one third-party spec. This release's acceptance run is its first run.
- **Everything the feedback marks as "keep as is" still holds.** Method names on DataPlatformAU's API match 0.4.0's, `PagedResult<T>` and `x-dictionary-key` output is unchanged, and the date runtime tests pass.

## Where it's tested

- **Unit string tests, per generator.** Cover naming, escaping output, `allOf` shapes, hoisting, enum keys, options and every golden string change. Miss whether the output compiles. Imitate `tests/codegen/typescript/types.test.ts` and `tests/codegen/csharp/types.test.ts`.
- **Hostile-text fixture through both smoke builds.** A spec with injection payloads in every text position, including wire names that become identifiers. In TypeScript the payload throws when the module is imported, and in C# it is `#error injected`, so escaping is proven by the compiler, not by string matching. Imitate `tests/smoke/dates-runtime.test.ts` and `tests/smoke/csharp.test.ts`.
- **Third-party-shapes fixture through the C# smoke build and the TypeScript compile.** Rebuilds the Dalux and EnergyKey shapes minimally (`allOf` chains, own properties, spaced tags, springfox names, inline operation enums, `Content-*` headers, PascalCase wire names). Covers C1, C2, C4 and T2 end to end. Imitate `tests/fixtures/csharp-spec.json`.
- **The C# smoke project builds for `net8.0` and `net10.0`.** The second target compiles the `NET9_0_OR_GREATER` branch (C17), which a net8 build skips. The .NET 10 SDK is installed (checked 2026-11-30). Imitate `tests/smoke/csharp-fixture/csharp-fixture.csproj`.
- **Swagger 2.0 adapter with an injected loader.** Covers conversion and the not-installed error. Imitate `tests/parser/` tests.
- **Runtime checks with a stubbed fetch, and a fake handler in C# where the smoke project allows.** Cover `Accept`, upload content type, empty bodies and success codes. Imitate `tests/smoke/client-runtime.test.ts`.
- **Stale-file deletion against a temp folder.** Covers deletion, survival of header-less files and the log. Imitate `tests/smoke/cli.test.ts`.
- **Local acceptance run, not committed.** The four real specs from the DataPlatformAU feedback folder, both languages, both C# styles.

## Design decisions

- **`[EnumMember]` on string enums only** (Claude, 2026-11-30).
  - *Why:* the reflection use the feedback describes reads string wire values, and an integer enum's wire value is its number, so `Value = "1"` would mislead.
  - *Rejected:* the attribute on every member of every enum.
- **A `Content-*` header on a bodyless operation stops generation** (Claude, 2026-11-30).
  - *Why:* .NET has nowhere to put it without content, and both Dalux operations that declare one have a body.
  - *Rejected:* creating empty content to carry the header.
- **Case-insensitive enum matching is the default, `Unknown` is opt-in** (Claude, 2026-11-30).
  - *Why:* differently cased values (`District_Heating`) are the same value, matching NSwag, while mapping unknown values to a member hides data and should be chosen.
  - *Rejected:* both behind the opt-in.
- **`x-enum-varnames` entries must be valid identifiers** (Claude, 2026-11-30).
  - *Why:* they are a contract with the backend transformer, and silently sanitising them could merge two names.
  - *Rejected:* sanitising them like wire values.
- **`default` is the success response only when nothing else is declared** (Claude, 2026-11-30).
  - *Why:* the feedback asks for it (T8), and with no other response declared, `default` describes every outcome, so it types both the result and the error body. A `default` beside any other code stays an error response, as today.
  - *Rejected:* never treating `default` as success, which drops the body of a spec that declares nothing else.
- **An empty non-nullable body throws, as the feedback decided (C6)** (Claude, 2026-11-30).
  - *Why:* the feedback reproduced NSwag throwing here too, and DataPlatformAU fixes its 204-for-unknown-id endpoint on its side. The changelog calls it out as a behaviour change.
  - *Rejected:* returning `default`, which hides the server's answer behind a non-nullable type.
- **BCL references are `global::`-qualified** (Claude, 2026-11-30).
  - *Why:* a component named `Task` or `Stream` otherwise shadows the BCL type inside the generated namespace, and renaming third-party schemas is worse than one round of golden-string churn in a release that already changes most goldens.
  - *Rejected:* a reserved-names table that renames such schemas.
- **The `TimeSpan` mapping is an exact pattern match** (Claude, 2026-11-30).
  - *Why:* the backlog parked pattern-based `TimeSpan` detection as edging toward guessing. Matching only the exact string ASP.NET emits is recognising an emitter, not guessing.
  - *Rejected:* matching similar patterns.

## Known facts

- **The TypeScript injection** (checked 2026-11-30, code read): `formatJsDoc` never escapes `*/`, and `formatEnumValue` emits `'${value}'` unescaped.
- **The C# injection** (checked 2026-11-30, compiled repro): a description containing a lone CR ended the `///` line, and an injected `[ModuleInitializer]` ran before `Main`. `formatXmlDoc` splits on `\n` only.
- **C# string literals are escaped** (checked 2026-11-30, code read): `formatCsharpStringLiteral` escapes backslash, quote, CR, LF and tab, but not U+0085, U+2028 or U+2029.
- **NJsonSchema's default for `number`** (checked 2026-11-30, `CSharpGeneratorSettings.cs` on GitHub): `NumberType = "double"`, with `float`, `double` and `decimal` formats mapped separately. The feedback's claim that NJsonSchema maps `number` to `decimal` is wrong, and the Dalux NSwag client's `decimal?` came from its own settings.
- **The generated header** (checked 2026-11-30, git tags): every tag from v0.2.0 to v0.4.0 writes `Generated by OpenCodegen`.
- **Dalux `Content-*` headers** (checked 2026-11-30, `dalux-2.1.0.json`): `Content-Disposition` and `Content-Range` appear only on `POST /2.0/fileUpload/{uploadSessionId}` and `POST /2.0/filePartUpload/{uploadSessionId}`, both with a request body, both `type: object`.
- **0.4.0 is public on npm** (checked 2026-11-30, `npm view`): versions 0.1.0 to 0.4.0 are published.

## Constraints

- **No NuGet in generated C#.** The output stays BCL-only on net8.0, which the C# smoke project (no package references) enforces.
- **One release.** Everything ships as 0.5.0. The injection fix is not released separately (Thomas, 2026-11-30).

## Deviations

- 2026-11-30: added a pre-release acceptance script and release rule (Thomas chose it). 0.4.0 passed every gate because the fixtures only resembled the team's own API, and the trial's third-party specs found what the gates missed. A script makes that check one command per release.
- 2026-11-30: the `ApiException` message with an empty body keeps the status before the declared description (`HTTP 404: Upload session not found`) instead of the bare description, so a logged message still shows the code and matches the existing message format.
- 2026-12-01: the reason phrase stays too, before the declared description (`HTTP 404: Not Found - Upload session not found`), in the format of a message with a body. The 0.5.0 consumer review found that NSwag describes its `default` responses as `Error`, so a JwtBearer 401 read `HTTP 401: Error`. Without a description the message is `HTTP 401: Unauthorized`, as before.
- 2026-11-30: `UpdateJsonSerializerSettings` is `static partial void`, as NSwag's own template declares it, because the derived options are built and cached statically. An NSwag consumer's implementation therefore compiles unchanged.
- 2026-12-01: rulings by Thomas after the 0.5.0 cold consumer review. NSwag's `x-enumNames` and `x-dictionaryKey` (its object-with-`$ref` form) are read as fallbacks behind our extensions, reversing the earlier no-fallback-alias decision, so NSwag-produced specs get named enums and typed keys. TypeScript throws `ApiError` for an empty body on a non-nullable JSON response, matching C#. `ApiConfig` gains `fetch` and `requestInit`. A deduplicated inline enum whose locations share one property name is named after that property (`MeasureType`).
- 2026-12-01: fixes from the same review that needed no ruling. `format: guid` maps to `Guid` like `uuid`, `FileResponse` gains `StatusCode` and `Headers`, and an optional body left null skips its `Content-*` headers instead of throwing.
