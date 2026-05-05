# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/Thomas-Carstensen/OpenCodegen/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Thomas-Carstensen/OpenCodegen/releases/tag/v0.2.0
