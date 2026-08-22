# Quick Wins Implementation Plan

**Created:** 2026-05-04

## Goal

Knock out three small, independent improvements from the correctness/quick-win backlog: `int64` precision safety, `deprecated` flag → JSDoc, and `application/octet-stream` → `Blob`. None require design discussion; all are bounded, additive changes.

## Conventions observed

- Arrow functions throughout. Match existing style in `src/codegen/types.ts` and `src/codegen/clients.ts`.
- Imports use `.js` ESM extension.
- Tests use `bun:test`, mirror `src/` structure under `tests/`.
- Config additions go in `src/config/schema.ts` with JSDoc and a default applied in `applyDefaults`/`applyCodegenDefaults`.
- New tests follow patterns in `tests/codegen/types.test.ts` (`createDoc` helper, `defaultConfig`).

## Phases

### Phase 1: `format: int64` precision safety

JS `number` loses precision above 2^53. C# `long` IDs hit this routinely. Add a config knob, keep the default backward-compatible, document the risk.

#### Task 1.1: Add `int64Type` config option

- **Files:** `src/config/schema.ts`, `src/codegen/index.ts`
- **Intent:** Add `int64Type?: 'number' | 'bigint' | 'string'` to `CodegenConfig` with JSDoc explaining the precision risk and recommended setting for C# `long` IDs. Default in `applyCodegenDefaults` is `'number'` (preserves current behavior — opt-in only). Mirror in `applyDefaults` in `src/codegen/types.ts`.
- **Verification:** LSP

#### Task 1.2: Use config in type generation

- **Files:** `src/codegen/types.ts`, `src/codegen/clients.ts`
- **Intent:** In `schemaToTypeString` (types.ts) and `getTypeFromSchema` (clients.ts), the `case 'integer'` branch maps `format: 'int64'` to the configured type instead of always `'number'`. Other `format` values on `integer`/`number` (`int32`, `float`, `double`) keep mapping to `'number'`.
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — three tests: `int64Type: 'number'` (default behavior), `'bigint'`, `'string'`. Add equivalent in `tests/codegen/clients.test.ts` for response/parameter types.

**Phase 1 verification:** `bun run build` and `bun test`.

### Phase 2: `deprecated` flag → `@deprecated` JSDoc

Operations and properties carrying `deprecated: true` should produce `@deprecated` in JSDoc. IDEs render this as strikethrough.

#### Task 2.1: Properties

- **Files:** `src/codegen/types.ts`
- **Intent:** In `generateProperty`, when the resolved schema has `deprecated: true`, add `@deprecated` to the JSDoc. If a description exists, the comment becomes the multi-line form; if not, emit `/** @deprecated */`.
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — `deprecated: true` alone, `deprecated: true` + description.

#### Task 2.2: Operations

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `generateMethod`, when `op.deprecated === true` (add to `ParsedOperation` interface), include `@deprecated` in the method JSDoc. Update `parseOperations` to read `operation.deprecated` and store it.
- **Verification:** LSP
- **Tests:** `tests/codegen/clients.test.ts` — operation with `deprecated: true`.

**Phase 2 verification:** `bun run build` and `bun test`.

### Phase 3: `application/octet-stream` → `Blob`

File-download endpoints currently return `Promise<unknown>`. Map `application/octet-stream` to `Blob`. Touches `base.ts`'s `request()` to return a Blob instead of attempting `.json()`.

#### Task 3.1: Detect binary response content type in client generation

- **Files:** `src/codegen/clients.ts`
- **Intent:** Extend `getResponseType` to check `application/octet-stream` (after the `application/json` check). When matched, return `'Blob'`. Track usage so the import set knows to skip it (it's a global, not a generated type — exclude from `typesUsed`).
- **Verification:** LSP

#### Task 3.2: Update generated `request()` to handle binary responses

- **Files:** `src/codegen/base.ts`
- **Intent:** The generated `request<T>()` currently calls `.json()` unconditionally. Branch on `response.headers.get('content-type')`: if it starts with `application/octet-stream`, call `response.blob()` and cast through `unknown` to `T`. JSON path unchanged otherwise. Reviver still applies only on JSON path.
- **Verification:** LSP

#### Task 3.3: Tests

- **Files:** `tests/codegen/clients.test.ts`, `tests/codegen/base.test.ts`
- **Intent:** Cover: response with `application/octet-stream` → method returns `Promise<Blob>`; `Blob` not in import set; existing JSON behavior unchanged. In base.ts test, verify the conditional content-type handling is emitted in the generated request method body.
- **Verification:** LSP, `bun test`

**Phase 3 verification:** `bun run build` and `bun test`.

## Out of scope

- Other binary content types (`application/pdf`, `image/*`, `audio/*`, `video/*`) — fall through to `unknown` for now; can extend later.
- File uploads (`multipart/form-data`) — separate plan, has design decisions.
- `readOnly`/`writeOnly` request/response split — separate brainstorm needed.
- `int32`/`float`/`double` precision — `number` is correct for these.
- Validation hint JSDoc (`@pattern`, `@minimum`) — separate quick win, not bundled here.

## Open questions

None — all three items are mechanical with well-defined inputs/outputs.
