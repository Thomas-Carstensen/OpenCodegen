# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.0] - unreleased

0.4.0 was tried as an NSwag replacement against four real APIs, three of them third-party, in both languages. This release answers everything that trial found. Upgrading regenerates into several breaking renames, listed under Changed.

### Security

- **A spec could inject code into the generated client, in both languages.** Spec text reached the output unescaped: a `*/` in a description ended a TypeScript comment, an enum value with a quote ended a TypeScript string literal, and a lone carriage return (or U+0085, U+2028, U+2029) in a description ended a C# `///` comment line, after which the rest of the line compiled as code. With a spec fetched from a third party, that code ran in your build and your application. Every piece of spec text now reaches the output through one escaper per place it lands (comment, string literal or identifier), and a fixture with injection payloads in every text position is compiled by both smoke builds. Regenerate any client made from a spec you do not control.

### Added

- **Swagger 2.0 specs** are converted in memory when the optional peer dependency `swagger2openapi` is installed. Without it, the error names the install command.
- **Stale generated files are removed.** After a successful run, a file in the target folder with the run's extension and the generated header that this run did not write (the client of a renamed tag) is deleted and logged. `cleanTarget: false` or `--no-clean` turns it off.
- **`--source` and `--target`** on the command line replace the config's values.
- **Naming hooks** `operationName`, `schemaName` and `tagName`, in both languages, rename what a third-party spec names without editing it.
- **`acknowledgedBodylessOperations`** silences the bodyless-response warning for the listed operations, by operationId or `METHOD /path`.
- **`openEnums`**, in both languages: TypeScript widens enum types with `| (string & {})`, C# gives string enums an `Unknown` member for unlisted values.
- **C# client interfaces and an aggregate client** (`clientInterfaces`, `aggregateClientName`): each client implements `I{Tag}Client`, and one aggregate client exposes every client through its interface, building each the first time it is read. Register it with `services.AddHttpClient<IXClient, XClient>(...)`.
- **C# partial hooks on `BaseClient`** with NSwag's System.Text.Json signatures: `PrepareRequest`, `ProcessResponse` and the static `UpdateJsonSerializerSettings`.
- **C# options for NSwag parity:** `numberType` (`'double'` or `'decimal'`), `dateTimeType` (`'DateTimeOffset'` or `'DateTime'`), `additionalProperties: 'extensionData'` and `omitNullProperties`.
- **`[EnumMember(Value = ...)]`** on every C# string-enum member, and string enums read a differently cased value when exactly one member matches.
- **C# `TimeSpan`** for ASP.NET's exact `TimeSpan` pattern, sent as `ToString("c")`.
- **`Accept` is sent** in both languages, listing the content types the client reads from the success response (the JSON types only when JSON is offered beside XML). A header of your own overrides it.
- **C# `Content-*` header parameters** (`Content-Disposition`, `Content-Range`) are sent with the request body.
- **Documentation in the generated code.** TypeScript methods carry the summary, then the description, an `@param` for every argument and `@returns` with the success response's description. C# methods carry `<summary>`, `<remarks>`, `<param>` and `<returns>`, and each client class its tag's description.
- **`RequestOptions` and `ApiHeaders`** are exported from the TypeScript `base.ts`.
- **`ApiException` in C#** exposes the response `Headers`, adds the declared response description to its message when the body is empty (`HTTP 404: Not Found - Upload session not found`, so NSwag's `default` responses described as `Error` give `HTTP 401: Unauthorized - Error`), and has a constructor taking an inner exception.
- **C# out-of-order discriminators** are read on .NET 9 and later (`AllowOutOfOrderMetadataProperties`).
- **NSwag's spec extensions are read**, in both languages. `x-enumNames` names enum members when `x-enum-varnames` is absent, and `x-dictionaryKey` (`{"$ref": ...}`, also after Swagger 2.0 conversion as `#/definitions/X`) types a dictionary's keys like `x-dictionary-key`. Ours win when a schema carries both. An NSwag spec no longer comes out with `_0`/`_1` enum members and string-keyed dictionaries. A dereferenced `x-dictionaryKey`, the enum inlined without a `$ref`, stops generation naming the dictionary, since the key enum has no name. An `x-dictionaryKey` whose enum cannot key a dictionary, such as a string enum, which NSwag also marks, leaves the dictionary string-keyed with a warning.
- **TypeScript `ApiConfig.fetch` and `ApiConfig.requestInit`.** `fetch` replaces the global one for the client's requests. `requestInit` holds defaults merged into every request, such as `credentials: 'include'` for cookie authentication. The method, body, headers and a per-request signal always win.
- **C# `FileResponse` exposes `StatusCode` and `Headers`** (response and content headers, by case-insensitive name), as NSwag's does.
- **C# `format: guid` is a `Guid`**, as `format: uuid` is, in types and on the wire. `format: duration` stays `string`.
- **A pre-release acceptance script**, `bun run acceptance`, which generates real specs in both languages and fails on any compile error or warning. See Releasing in the README.

### Changed

- **TypeScript type names are identifiers, not raw schema keys.** `pet` gives `Pet`, `user_profile` gives `UserProfile` and `Page«List«Item»»` gives `PageListItem`, in both languages by one rule. Tags that are not identifiers (`Energy reports`, `v1.0`) generate in TypeScript too, and client file names keep acronyms whole (`IoTData` gives `iot-data-client.ts`).
- **Two schemas or tags that become the same name stop generation** in both languages, naming both and pointing at the naming hooks. A schema or tag taking a name C# generates itself (`ApiException`, `BaseClient`, `FileResponse`) stops C# generation.
- **A synthesised inline name that is already taken gets a numeral suffix** (`MeasureType2`) with one warning, in location order, instead of stopping generation. Inline enums with the same values share one type, named after the property alone (`MeasureType`) when it sits under the same property name at every location and that name is free, else after its first location. Properties and C# enum members that become the same name (`user_id`, `userId`) get a suffix too, keeping their wire names. In C#, a property named like its type beside one named `{Type}Value` now suffixes instead of throwing.
- **TypeScript `HeadersInit` is now `ApiHeaders`**, since the old name shadowed the DOM type.
- **TypeScript inline operation schemas are named types** in `types.ts` (`PostContactPersonsBody`, `GetEnergyReportListMeasureType`), with the names C# uses, instead of `unknown` or `string`.
- **C# synthesised operation type names have no `Async`**: `PostContactPersonsBody`, was `PostContactPersonsAsyncBody`.
- **Every C# type is in `Types.cs`.** Inline operation types moved there from the client files, which now hold only clients.
- **Generated C# has no `using` directives**, every .NET type is written `global::`-qualified, so a schema named `Task` or `Stream` no longer breaks the build.
- **Every C# property carries `[JsonPropertyName]`**, so a PascalCase wire name is no longer camelCased on the way out.
- **C# `BaseClient.HttpClient` and `JsonOptions` are protected properties**, and `BaseClient` gained `AddContentHeader`, `ResponseHeaders`, `DeserializeResponse` and `DeriveJsonOptions`. `SendAsync` now calls the partial hooks.
- **C# `ApiException` constructors take the response headers**, and `EnsureSuccessAsync` takes a status-description lookup. Code that constructs an `ApiException` itself must pass them.
- **An empty or `null` body for a non-nullable C# response is an `ApiException`** with the status, as with NSwag. It was a `JsonException`. A body that cannot be read as the declared type is an `ApiException` too, naming the request URI, with the `JsonException` inside.
- **A C# string-enum converter reading a non-string token throws `JsonException`**, not `InvalidOperationException`.
- **C# `format: decimal` and `float` map to `decimal` and `float`**, where they were `double`.
- **C# `x-enum-varnames` entries are used as written**, as TypeScript already did: `off_mode` stays `off_mode`, where 0.4.0 made it `OffMode`. Every entry must be a valid identifier, or generation stops naming it.
- **C# member names keep non-ASCII letters** (`æble` gives `Æble`), and some enum member names change in both languages: `"200_ok"` gives `_200Ok`, `""` gives `Empty`.
- **TypeScript method and argument names follow the identifier rule of C#**, keeping non-ASCII letters: `hent_ørred` gives `hentØrred`, was `hentRred`, and a leading separator no longer capitalises the first word (`_leading_separator` gives `leadingSeparator`).
- **An inline type that would take a generated enum companion's name** (C# `<Enum>JsonConverter`, TypeScript `<Enum>Key`) gets a numeral suffix, where it stopped generation. A schema or tag holding one still stops generation, naming both.
- **TypeScript nested inline enums are named under their inline object**: `Pet.owner.status` gives `PetOwnerStatus`, was `PetStatus`.
- **A TypeScript request body the spec does not mark `required` is optional** (`body?`).
- **A declared upload content type wins over `Blob.type`** in TypeScript. The `Blob`'s type is used only for a wildcard declaration. This reverses 0.4.0.
- **Header parameters named `Accept`, `Content-Type` or `Authorization`** generate no argument in either language, as OpenAPI requires.
- **Required-and-nullable properties are optional under `nullableType: 'undefined'`** (`weight?: number`).
- **A `format: binary` schema is a TypeScript `Blob`.**
- **`2XX`, `206` and a lone `default` response return their body.** The success response is the first success code with content: explicit 2xx codes ascending, then `2XX`, then `default` when it is the only response. A `204` beside a `206` with content returns the 206 body.
- **A `type: object` path, query or header parameter** that declares nothing is a `string` in both languages. One with properties stops generation.
- **An empty string C# path value throws `ArgumentException`**, so `/files/` cannot reach another endpoint.
- **The version log adds `v` only when the version lacks one**: `v1` stays `v1`.
- **A dangling `$ref`** stops generation naming the missing schema. It used to emit the bare name.
- **A TypeScript JSON response declared non-nullable throws `ApiError` on an empty body** (a 204, or no content), with the status, as the C# client does. It returned `undefined`, which its type did not admit. A nullable response returns `null` under `nullableType: 'null'` and `undefined` under `'undefined'`. `ApiError`'s constructor takes an optional sixth argument, the message.
- **A success code declared without content beside one with a body makes the result nullable**, in both languages. `200` with `Pet` beside `204` gives `Promise<Pet | null>` (`| undefined` under `nullableType: 'undefined'`) and `Task<Pet?>`, and an empty body returns `null`. The 204 the spec documents threw before.
- **A C# `Content-*` header on an operation whose body is optional is skipped when the body is left null**, since it describes the body. It threw `InvalidOperationException`.

### Fixed

- **Own properties beside `allOf` were dropped**, which left most Dalux types empty. They are kept in both languages, and `dates.ts` covers their dates.
- **`allOf` with several refs**: TypeScript extends all of them (`interface X extends A, B`), and C# keeps the first as the base class and flattens the others through every level of their own `allOf`.
- **An inline type in an inherited schema was generated once per inheriting type.** It is generated once, under the schema that owns the property.
- **Percent-encoded and `~0`/`~1`-escaped `$ref` names** resolve to their schema. A `$ref` that writes a key's `%` or `~` unencoded (`#/components/schemas/Discount%`) still resolves to that key as written, as in 0.4.0.
- **A parameter's `examples` was read as an array**, so its `@example` JSDoc was missing or taken from `example` instead. It is read as the map OpenAPI declares: the first entry with a `value`, a `$ref` to `components.examples` resolved.
- **TypeScript inline objects inherited the enclosing discriminator narrowing.**
- **A TypeScript date query parameter with an identifier-shaped name** generated a quoted key and a redundant `params?.` after a `params ?` test.
- **C# `ApiException.ReadBodyAs<T>()` threw for an empty or non-JSON error body**, from inside the catch block it is meant for, which masked the original exception for a bare 404, most 401s and an HTML 502 from a proxy. It returns the type's default for an empty, blank or unreadable body, as its best-effort promise says.
- **A C# polymorphic response without its type discriminator threw a bare `NotSupportedException`.** It is an `ApiException` naming the request URI and status, with the `NotSupportedException` inside, as a `JsonException` already was. On .NET 8 this also covers a discriminator that is not the first property. An unknown discriminator value was already a `JsonException` and so already wrapped.
- **A TypeScript error response whose schema is named `Error` broke `base.ts`**, since importing it there shadowed the global `Error` that `ApiError` extends. `ApiErrorBody` is now declared in `types.ts` and re-exported from `base.ts`, so imports of it keep working.
- **A HEAD operation that declares a response body returns nothing**, in both languages, since a HEAD response never has one. It was typed as the declared body, which C# then failed to read.
- **A generated file could overwrite another.** Two C# tags whose client files differ only in case (`PetStore`, `Petstore`) wrote one file on Windows and macOS, and `aggregateClientName: 'Types'` replaced `Types.cs`. Every generated file name is now checked ignoring case, and a clash stops generation naming both files' sources and the `tagName` hook or `aggregateClientName` that renames one.

## [0.4.0] - 2026-11-29

### Added

- **C# client generation** (`language: 'csharp'`). From the same spec, generates `Types.cs` (DTOs as `class` or `record`, real enums, `System.Text.Json` polymorphism for discriminated unions, generic templates), `BaseClient.cs` (`ApiException` and `ApiException<TError>`, streamed `FileResponse` downloads) and one `{Tag}Client.cs` per tag, for net8.0 with no NuGet dependencies. Every generated class is `partial`, so clients and DTOs can be extended in a separate file. Configure it with `codegen.namespace` (required), `objectStyle`, `setterStyle` and `clientSuffix`. Shapes C# cannot express, such as undiscriminated unions or `deepObject` query parameters, stop generation with an error naming the schema or operation.
- **Schema-aware dates** for `dateType: 'Date'` and `'dayjs'`. Responses convert `date` and `date-time` values into `Date` or `Dayjs` exactly where the schema declares them, through references, arrays, dictionaries, `allOf`, discriminated unions and generics. Plain strings that only look like dates stay strings. Date parameters are sent as ISO strings, and `date` values in request bodies as `YYYY-MM-DD`. A `date` is a calendar day in the user's local time zone in both directions.
- **Enum-keyed dictionaries** through the `x-dictionary-key` extension. A dictionary schema carrying `"x-dictionary-key": "#/components/schemas/<Enum>"` (an integer enum with `x-enum-varnames`) is typed `Partial<Record<<Enum>Key, V>>` in TypeScript, with a generated `<Enum>Key` type, and `Dictionary<Enum, V>` in C#.
- **Inline discriminated union members** are resolved through the discriminator mapping, in both languages. `Microsoft.AspNetCore.OpenApi` writes the variants of a discriminated `oneOf`/`anyOf` as inline copies and names them only in the mapping, which previously produced anonymous object types.
- **ASP.NET quoted numbers** in C#: `type: ["integer", "string"]` with a numeric `format` is generated as the number type, matching how `System.Text.Json` reads it.
- **File and text responses in TypeScript** follow the same content-type families as C#: JSON is the schema's type, `text/*` is `string`, and any other declared content type, such as an Excel export, is a `Blob`. A success response with an empty body returns `undefined` instead of failing in `JSON.parse`, or an empty string or `Blob` when the method returns text or a file.
- **Error messages carry the server's text.** `ApiError` and `ApiException` append the response body, cut at 500 characters, to `HTTP 400: Bad Request`, so logs show what the server said.
- **`nullableType: 'undefined'` now holds at runtime.** JSON `null` in a response or error body arrives as `undefined`, matching the generated types. The `reviver` hook still sees the raw value.
- **Config validation.** An unknown `language`, a missing `codegen` object, a missing or invalid C# `namespace`, or a value outside an option's legal set (`enumType`, `dateType`, `objectStyle` and the rest) stops with a named error that lists the legal values. It used to generate the wrong language, `namespace undefined;` or silently wrong output.
- **`format: uuid` is `Guid` in C#** (`Guid?` when nullable), as NSwag generated it. TypeScript keeps `string`.
- **A warning for success responses that declare no content.** Such an operation returns `void` or `Task`, so a body the server does send, such as a PDF, is unreachable. Generation lists every such operation and says to declare the content type in the spec.
- **Downloads keep their file name in TypeScript.** When a binary response carries `Content-Disposition` with a file name, the client returns a `File` (a `Blob` with `.name`), preferring `filename*`. Browsers only expose that header cross-origin when the server lists it in `Access-Control-Expose-Headers`.
- **`ApiError.headers`** exposes the response headers in TypeScript, so a caller can read `WWW-Authenticate` or `Retry-After`.
- **`ApiError.bodyText`** keeps the whole response text in TypeScript, so a body the spec does not declare, such as an ASP.NET validation 400, can still be read. The README shows how in both languages.
- **Binary request bodies in TypeScript.** A request body with a non-JSON, non-text content type, such as `application/octet-stream`, is a `Blob` parameter sent as-is. It used to be dropped.
- **README sections** on RTK Query, file responses, method names, error bodies and using the C# client (auth, base addresses, serializer options, testing, migrating from NSwag).

### Changed

- **Client file names are kebab-case** per word: the tag `AuditLog` now produces `audit-log-client.ts`, not `auditlog-client.ts`.
- **The automatic dayjs reviver and replacer are removed.** They converted every string that looked like a date. Schema-aware conversion replaces them. The `reviver` and `replacer` options remain as hooks.
- **The implicit discriminator value is the exact schema name**, as OpenAPI specifies, not the lower-cased name.
- **A missing `operationId` that produces the same method name twice in one client now stops generation**, naming both operations. It previously generated a client that did not compile. In C#, two such operations in different clients stop generation too when they have inline body, response or enum types, which would otherwise share one generated type.
- **`{Tag}_` operationId prefixes are stripped,** which renames existing TypeScript methods. An operationId like `AuditLog_Query`, NSwag's `{Controller}_{Action}` convention that keeps ids unique document-wide, becomes `query` in `AuditLogClient` (`QueryAsync` in C#), where it used to be `AuditLog_Query`. The prefix stays when the rest starts with a digit, when stripping would give a name the generated base class already uses, such as `Messages_Send` and C#'s `SendAsync`, or when two operations of one client would share the stripped name.
- **`ApiError`'s constructor takes the response headers third:** `new ApiError(status, statusText, headers, body?, bodyText?)`. Code that constructs an `ApiError` itself, such as a test double, must pass a `Headers` object before the body.
- **TypeScript method names are always camelCase.** A declared operationId such as `GetFaculties` now gives `getFaculties`. It used to pass through verbatim.
- **The grouped `params` argument is required when any query parameter is required**, so leaving out a required query parameter is a compile error instead of a 400 from the server.
- **Client files import from `types.ts` with `import type`**, so they compile under `verbatimModuleSyntax` and `isolatedModules`, which Vite's React template turns on.
- **Two tags that would produce the same client file stop generation**, naming both tags. One of them was previously overwritten without a word.
- **A method name that collides with a member of the generated base class stops generation**, naming the operation and suggesting an `operationId`. In TypeScript an operation named `request` broke the client, and in C# a path ending in `/send` produced `SendAsync`, hiding `BaseClient.SendAsync`.
- **An inline enum whose synthesized name collides with a schema stops generation** in TypeScript, as it already did in C#. It used to emit the same name twice.
- **TypeScript rejects what it cannot send,** like C#: a `text/*`, `application/x-www-form-urlencoded` or `text/event-stream` body, and a response offering only `text/event-stream`, stop generation with the operation named. When a supported content type is offered alongside, that one is used.

### Fixed

- Date-typed query parameters were imported from `types.ts`, and `dayjs` parameters were typed `dayjs` instead of `Dayjs`, so the client did not compile.
- A declared `default` (or other) error response made `request()` pass an `unknown` body to `ApiError`, which did not compile under `strict`.
- Path parameters were inserted into the URL unencoded and only at their first occurrence. They are now percent-encoded at every occurrence, array items one by one.
- A path, header or cookie parameter named like a generated argument (`body`, `params`, `requestOptions`) or not a valid identifier (`pet-id`) produced a client that did not compile.
- Cookie values are percent-encoded.
- Date parameters were sent through `String(value)`, producing locale text instead of an ISO string.
- The ASP.NET nullable-reference shape, `oneOf: [{type: 'null'}, {$ref: X}]`, was typed `unknown | X`, which is `unknown`. It is now `X` with the usual nullability.
- Optional header and cookie parameters produced headers typed `string | undefined`, which did not compile under `strict`.
- Named types and `Dayjs` used in multipart fields were not imported, and a multipart field referencing an enum was typed by its underlying primitive.
- A dictionary declared with `additionalProperties` but no `type: object` was typed `unknown`.
- An error response whose schema was an array or a generic produced an invalid import in `base.ts`.
- An operation with an explicit empty `tags: []` was left out of every client. It now goes to the default client.
- A request body declared as `application/json; charset=utf-8` or a `+json` type, or as JSON with no schema, got no `body` parameter, so the body was never sent.
- A multipart field name that is not an identifier, such as `file-name`, produced invalid TypeScript.
- A JSON request body was always sent as `application/json`, overwriting a `Content-Type` the caller set. A declared type such as `application/json-patch+json`, which ASP.NET answers with 415 when it arrives as `application/json`, is now sent as declared (a wildcard such as `application/*+json` never is). A `Content-Type` passed for the request is kept, while one set in `ApiConfig.headers` gives way to what the body needs, so a global `application/json` no longer breaks uploads. A binary body without a type of its own is sent with its declared type.
- A path, header or cookie parameter named like a JavaScript reserved word (`new`, `class`, `default`) produced a client that did not parse. It is now renamed with a `Param` suffix.
- An operationId starting with a digit, such as `2025Totals`, produced a method name that did not parse. It now gets a leading underscore.
- An error body was parsed without the `reviver`, so `ApiError.body` saw values a success body never would. Both now go through it.
- A response declared as binary or text was read by the content type the server sent. A download served without a content type went through `JSON.parse` and threw. It is now read as declared.
- A parameter whose schema is a `$ref`, or an OAS 3.1 `type: ['array', 'null']` header or cookie, lost its array serialization style.
- A `$ref` outside `#/components/` was typed `unknown` at TypeScript call sites instead of being rejected like everywhere else.
- A relative `baseUrl` such as `'/api'`, common behind a dev proxy, threw `Invalid URL` on the first request.
- An `ApiError` from an HTTP/2 response, where browsers give no status text, read `HTTP 401: ` with a dangling colon.

## [0.3.1] - 2026-05-05

### Added

- **`engines` field** declared in `package.json` (`node: ">=20.0.0"`) so unsupported Node versions surface as install-time warnings instead of cryptic runtime errors.
- **Optional `dayjs` peer dependency** declared (`^1.11.0`, optional). No effect for users on `dateType: 'string' | 'Date'`; users on `dateType: 'dayjs'` now get an install-time warning if `dayjs` isn't already a dep.
- **CLI smoke test** (`tests/smoke/cli.test.ts`) and `test:smoke` script that builds and exercises `dist/cli/index.js` end-to-end. Catches bundle breakages that `bun link` masks (the link uses source files, never the built bundle).
- **README rewrite** — opinionated-output note up front; Method signatures section showing the fixed argument order; Limitations section listing what throws (external/URL `$ref`, Swagger 2.0, `style: deepObject`, multipart with nested objects); "Working with .NET specs" section covering `operationId` fallback and `x-enum-varnames`; typed `ApiErrorBody` shown in the catch example.

## [0.3.0] - 2026-05-05

### Added

- **`x-enum-varnames` extension** — integer enums in the spec can now declare member identifiers via the de-facto-standard `x-enum-varnames` array (positionally aligned with `enum`). Used as keys in `constObject` and members in `enum` styles; ignored by `union` (no place for names in a value-only union). Length mismatch throws a clear error. Pairs with backends emitting the OpenAPI Generator convention (e.g. ASP.NET Core's `Microsoft.AspNetCore.OpenApi` with a custom `IOpenApiSchemaTransformer`).
- **CLI progress spinner** — `opencodegen` now shows an animated spinner per phase (load config → parse spec → generate → write & format). Resolves to a green ✓ on success or red ✗ on failure. `--verbose` keeps the existing plain-text logs. Non-TTY environments (CI, piped output) degrade to plain status lines, no animation frames.

### Changed

- **Optional + nullable + `nullableType: 'undefined'`** no longer emits a redundant `| undefined`. The `?:` modifier already implies `undefined` under `strictNullChecks`, so `name?: string | undefined` is now just `name?: string`. Required-but-nullable still emits `name: string | undefined` (no `?:` to imply it). Behavior under `nullableType: 'null'` is unchanged.

## [0.2.0] - 2026-05-05

Initial public release.

### Added

#### CLI & config

- `opencodegen` CLI with `--help`, `--version`, `--config`, `--verbose` flags
- `defineConfig()` helper for type-safe `opencodegen.config.ts` files
- TypeScript / JavaScript config loading via Bun native imports

#### OpenAPI parsing

- OpenAPI 3.0 and 3.1 support (feature-driven detection — cross-version constructs work either way)
- Parse from local file (JSON or YAML) or HTTP/HTTPS URL
- Spec validation with friendly error messages (Swagger 2.0 detection, schema-name hints on missing `$ref`s)
- `$ref` resolution including circular references; external file/URL refs throw a clear error

#### Type generation

- TypeScript `interface` per schema with JSDoc from `description`, `@example`, `@deprecated`
- Configurable enum style: `constObject` (default), `union`, or native `enum`
- Configurable property naming (`original` | `camelCase`) and nullable representation (`null` | `undefined`)
- `allOf` → `interface extends`; `oneOf` / `anyOf` → union types
- `discriminator` → tagged unions with literal types for narrowing
- `additionalProperties` → `Record<string, T>` or index signatures
- OAS 3.1: `type: ["string", "null"]` nullability, `null` in `enum`, `const` keyword, `prefixItems` tuples
- Generics via `$dynamicRef` / `$dynamicAnchor` → `interface PagedResult<T>` with arbitrary arity
- Inline generic bindings (eliminates wrapper schemas like `StringResult`, `ArrayOfFoo`)
- `format: int64` → configurable `number` | `bigint` | `string` via `int64Type` (avoids precision loss on C# `long` IDs)
- `format: date` / `date-time` → configurable `string` | `Date` | `dayjs` via `dateType`
- `format: binary` → `Blob`
- Quoted property names for invalid identifiers (`@type`, `kebab-case`, etc.)

#### Client generation

- `BaseClient` class with `request()` method, `ApiConfig`, `ApiError`
- One client class per OpenAPI tag (`{Tag}Client`, suffix configurable)
- Method names from `operationId`; falls back to camelCased last path segment
- Path, query, header, and cookie parameters fully supported
- Query array serialization respects `style` / `explode` (`form`, `spaceDelimited`, `pipeDelimited`); `deepObject` errors at codegen
- Header arrays joined with `,` (simple style); cookie params serialized to `Cookie` header
- Async dynamic `HeadersInit` (sync function, async function, or static object) for token refresh
- Per-request `requestOptions` with `headers` and `signal` (AbortController)
- Typed error responses: `ApiErrorBody` union from declared 4xx / 5xx schemas
- Binary responses (`application/octet-stream`) → `Blob`; runtime branches on response `Content-Type`
- Multipart uploads (`multipart/form-data`) → typed body object; library serializes to `FormData` at runtime (handles `Blob`, `Date`/Dayjs, arrays, primitives)
- JSDoc on methods with `@param`, `@returns`, `@deprecated`
- Custom `reviver` / `replacer` in `ApiConfig`; auto-generated dayjs reviver/replacer when `dateType: 'dayjs'`

#### Output

- Generated files: `base.ts`, `types.ts`, `<tag>-client.ts` (no barrel `index.ts` — direct imports)
- Prettier formatting (resolves user's `.prettierrc`, falls back to defaults)
- Auto-imported types per file; TypeScript built-ins (`Record`, `Partial`, etc.) excluded from imports

[Unreleased]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Thomas-Carstensen/OpenCodegen/releases/tag/v0.2.0
