# OAS 3.1 Compatibility Plan

**Created:** 2026-05-04

## Goal

Bring OpenCodegen to feature-parity with OpenAPI 3.1, covering every spec-level difference between 3.0 and 3.1 that affects code generation. Required because .NET's OpenAPI emitter targets 3.1 by default and the in-progress generics work introduces 3.1-only constructs.

## Prerequisite

The `$dynamicRef` / generics work (`.plans/generics-plan.md`) must be merged first. This plan touches the same files (`src/codegen/types.ts`, `src/codegen/clients.ts`, tests) and would conflict if attempted in parallel.

## Differences in scope

Spec items that affect generated TypeScript output. Items that exist in 3.1 but don't influence codegen are listed under "Out of scope" with rationale.

### 1. Nullability via `type` array — **must fix**

3.0: `{ type: 'string', nullable: true }`
3.1: `{ type: ['string', 'null'] }`

Currently only the 3.0 form is detected. 3.1 docs silently lose nullability — every nullable field becomes non-nullable in generated types.

Resolution rule: when `type` is an array containing `"null"`, the schema is nullable; the non-null element becomes the actual type. If multiple non-null types exist (`["string", "number", "null"]`), emit as union (`string | number | null`).

### 2. `null` in `enum` — **must fix**

3.0: requires `nullable: true` alongside `enum: ['a', 'b']` to allow null
3.1: `enum: ['a', 'b', null]` is valid directly

Currently `null` in the enum array would either produce `'null'` (string literal) or break enum-key generation. Treat `null` as a literal `null` type in unions; when using `constObject` enum style, exclude `null` from the const but include in the type union.

### 3. `const` keyword — **fix**

3.0: not supported
3.1: `{ const: 'active' }` is shorthand for `{ enum: ['active'] }`

Map `const: X` to a literal type `X`. Trivial — same emission path as a single-value enum.

### 4. `prefixItems` for tuples — **fix**

3.0: not supported (arrays were always homogeneous)
3.1: `{ type: 'array', prefixItems: [{type: 'string'}, {type: 'number'}] }` → `[string, number]`

If `items: false` is also set: closed tuple `[string, number]`.
If `items: <schema>` is set: open-ended tuple `[string, number, ...T[]]`.
If `items` is omitted: open with `unknown` rest — `[string, number, ...unknown[]]`.

### 5. `examples` array — **fix (small)**

3.0: parameters/headers use single `example`
3.1: parameters/headers use `examples` array (singular `example` deprecated but still valid)

Where JSDoc `@example` is emitted, prefer `examples[0]` if present, fall back to `example`. Schemas in both versions support `examples` (array), so the rule unifies.

### 6. Document version detection — **infrastructure**

Add a helper `getOasVersion(doc)` returning `'3.0' | '3.1'`. Used for diagnostic warnings only — codegen logic should be feature-driven (detect the actual schema shape), not version-driven, so a 3.0 doc that includes `prefixItems` still works.

## Out of scope

| Item | Reason |
|------|--------|
| `webhooks` top-level | Inverted client/server pattern; rare in C# code-first APIs and orthogonal to client generation |
| `unevaluatedProperties` / `unevaluatedItems` | Stricter validation hints; no codegen impact |
| `if` / `then` / `else` | Conditional schemas; rare in real specs and would require complex type discrimination |
| `dependentSchemas` / `dependentRequired` | Conditional required fields; mapped types could express but rarely worth it |
| `patternProperties` | Regex-keyed properties; no clean TS equivalent (`Record<string, T>` loses the pattern info) |
| `contentMediaType` / `contentEncoding` / `contentSchema` | Inline-encoded payloads; niche |
| `propertyNames` schema | Constrains key shape; no clean TS expression |
| `exclusiveMinimum` / `exclusiveMaximum` boolean→number change | Constraint hints not currently consumed at all |
| `info.summary`, `info.license.identifier` | Document metadata; no codegen impact |
| `$schema`, `$id` | JSON Schema metadata; not consumed |
| Path-less specs (webhooks-only) | Edge case; covered by existing "no operations" handling |
| Relaxed `format` validation semantics | We already treat formats advisorily |
| `requestBody` on GET/DELETE/HEAD | Already supported; nothing version-specific to do |

## Phases

### Phase 1: Nullability via `type` array

#### Task 1.1: Add nullable detection helper

- **Files:** `src/parser/resolver.ts`
- **Intent:** Export `isNullable(schema)` and `getNonNullTypes(schema)`. The first returns true if `nullable: true` (3.0) OR `type` array contains `"null"` (3.1). The second returns the non-null type members of the schema (or the original type if non-array). Keep both pure — no doc dependency.
- **Verification:** LSP
- **Tests:** `tests/parser/resolver.test.ts` — cover 3.0 nullable, 3.1 type-array nullable, 3.1 multi-type union with null, non-nullable cases.

#### Task 1.2: Use helpers in type generation

- **Files:** `src/codegen/types.ts`
- **Intent:** In `schemaToTypeString` and `generateProperty`, replace direct `schema.nullable` reads with `isNullable(schema)`. When a `type`-array is detected, route to a new branch that handles multi-type unions (existing code assumes scalar `type`).
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — add cases mirroring existing nullable tests using 3.1 form.

#### Task 1.3: Use helpers in client generation

- **Files:** `src/codegen/clients.ts`
- **Intent:** Same substitution in `getTypeFromSchema`.
- **Verification:** LSP
- **Tests:** `tests/codegen/clients.test.ts` — 3.1 nullable parameter and response case.

**Phase 1 verification:** `bun run build` and `bun test`.

### Phase 2: `null` in enum and `const` keyword

#### Task 2.1: Handle `null` in enum values

- **Files:** `src/codegen/types.ts`
- **Intent:** In enum emission, partition `null` from the rest. For `union` style: include `null` in the union directly. For `constObject` style: exclude `null` from the const object (no valid key) but include `null` in the derived type. For `enum` style: skip `null` and warn (TS enums can't have null members).
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — one test per enum style, schema with `enum: ['a', 'b', null]`.

#### Task 2.2: Handle `const` keyword

- **Files:** `src/codegen/types.ts`
- **Intent:** In `schemaToTypeString`, before the type-switch, check for `const` field and emit a literal type (string/number/boolean/null). At the interface level, `{ const: X }` becomes `type Name = X;`.
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — `const` as a property type, `const` as a top-level schema.

**Phase 2 verification:** `bun run build` and `bun test`.

### Phase 3: `prefixItems` tuples

#### Task 3.1: Detect and emit tuple types

- **Files:** `src/codegen/types.ts`
- **Intent:** In the `type: 'array'` branch, if `prefixItems` is present, emit `[T1, T2, ...]` instead of `T[]`. Combine with `items` per the rule:
  - `items: false` → closed: `[T1, T2]`
  - `items: <schema>` → open: `[T1, T2, ...U[]]`
  - `items` absent → open with unknown rest: `[T1, T2, ...unknown[]]`
- **Verification:** LSP
- **Tests:** `tests/codegen/types.test.ts` — closed tuple, open tuple with rest, open tuple unknown rest.

**Phase 3 verification:** `bun run build` and `bun test`.

### Phase 4: `examples` array preference

#### Task 4.1: Prefer `examples[0]` over `example` in JSDoc

- **Files:** `src/codegen/types.ts`, `src/codegen/clients.ts`
- **Intent:** Where description/example is read for JSDoc generation, also read `examples` array and prefer `examples[0]` if present. Currently neither is read — this task may need to add the read alongside the preference logic.
- **Verification:** LSP
- **Tests:** Add cases verifying `examples[0]` is used when both `example` and `examples` are present.

**Phase 4 verification:** `bun run build` and `bun test`.

### Phase 5: Version detection helper

#### Task 5.1: Add `getOasVersion`

- **Files:** `src/parser/index.ts`
- **Intent:** Export a small helper that reads `doc.openapi` and returns `'3.0'` or `'3.1'` (or throws on unsupported). Not used by codegen — exposed for diagnostic warnings (e.g., warn if a 3.0 doc uses `prefixItems`).
- **Verification:** LSP
- **Tests:** `tests/parser/index.test.ts` — version parse cases.

**Phase 5 verification:** `bun run build` and `bun test`.

## Open questions

- Whether `openapi-types` exposes `prefixItems` and array-typed `type` on `OpenAPIV3_1.SchemaObject` — local cast pattern (same as generics) is the fallback if not.
- Whether the .NET emitter actually produces 3.1 nullability (`type: [..., "null"]`) or hangs onto 3.0-style `nullable` — verify against a real document during integration testing.
