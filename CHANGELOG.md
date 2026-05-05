# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Thomas-Carstensen/OpenCodegen/releases/tag/v0.2.0
