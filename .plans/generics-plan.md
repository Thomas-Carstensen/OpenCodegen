# Generics Implementation Plan

**Created:** 2026-05-04
**Spec:** [.plans/specs/generics-design.md](specs/generics-design.md)

## Goal

Add OpenAPI 3.1 `$dynamicRef` / `$dynamicAnchor` support to OpenCodegen so generic C# types like `PagedResult<T>` flowing through .NET's OpenAPI emitter become true TypeScript generics in generated code, with concrete instantiations skipped and substituted inline at use-sites. Arbitrary arity from day one.

## Conventions observed

- **Arrow functions throughout.** All exports and internal helpers use `const fn = (...) => ...`. See `src/codegen/types.ts:37` (`toCamelCase`), `src/codegen/clients.ts:43` (`extractRefName`).
- **`GenerationContext` threads accumulated state** through type generation (`src/codegen/types.ts:24-32`). Add new fields here rather than introducing parallel structures.
- **Pre-pass scans on `components.schemas`** before emission. Existing example: `collectDiscriminatorLiterals` (`src/codegen/types.ts:602-647`) — walks all schemas, builds a `Map`, attaches to context. The classifier follows this exact pattern.
- **Imports use `.js` ESM extension.** `import { ... } from './foo.js'` even for `.ts` source.
- **`$ref` resolution helpers in `src/parser/resolver.ts`.** Use `isRef()` guard and `extractRefName()` (mirrored at `src/codegen/clients.ts:43`) — do not parse `#/components/schemas/...` inline.
- **Tests live in `tests/` mirroring `src/`** (`tests/codegen/types.test.ts`, etc.). Use `bun:test` (`describe`/`test`/`expect`). `createDoc()` helper for minimal docs at top of each test file. `defaultConfig` constant for `CodegenConfig` defaults.
- **Multi-line user-friendly error messages** with newline-indented hints (`src/parser/resolver.ts:15-19`).
- **Two-phase generation orchestrated from `src/codegen/index.ts:71` (`generateCode`).** `generateTypes(doc, config)` → string; `generateClients(doc, config)` → `Map<filename, content>`.

## Reused components and utilities

- **Reusing `GenerationContext`** in `src/codegen/types.ts:24` — extend with two new fields, do not replace.
- **Reusing `extractRefName`** at `src/codegen/clients.ts:43` — same regex parse needed for `$defs.<anchor>.$ref`. Move to `src/parser/resolver.ts` so both files (and the new classifier) can import it.
- **Reusing `isRef`** from `src/parser/resolver.ts:58` for ref detection.
- **Reusing test patterns** from `tests/codegen/types.test.ts:7-20` (`createDoc`, `defaultConfig`).
- **Reusing the discriminator pre-pass pattern** (`collectDiscriminatorLiterals`) as the structural template for the new classifier — same shape, different keys.
- **Building new: `src/codegen/generics.ts`.** No existing classifier. Discriminator collection is inline-coupled to `types.ts`; the generics classifier needs to be consumed by both `types.ts` and `clients.ts`, so it doesn't fit either file.

## Phases

### Phase 1: Schema classifier

#### Task 1.1: Move `extractRefName` to resolver

- **Files:** `src/parser/resolver.ts`, `src/codegen/clients.ts`
- **Intent:** Promote `extractRefName` from a private helper in `clients.ts` to an exported function on `resolver.ts` so `clients.ts`, `types.ts`, and the new `generics.ts` can all share one implementation. Remove the duplicate in `clients.ts` and import from resolver.
- **Dependencies:** none
- **Verification:** LSP
- **Tests:** add a small test in `tests/parser/resolver.test.ts` covering the schema-ref form and a non-matching ref returning null.

#### Task 1.2: Define classifier types and entry point

- **Files:** `src/codegen/generics.ts`
- **Intent:** Create a new module exporting `classifyGenerics(doc)` that returns `{ genericTemplates: Set<string>, concreteInstantiations: Map<string, ConcreteInstantiation> }` where `ConcreteInstantiation` holds `{ template: string, typeParamRefs: string[] }`. The `typeParamRefs` are raw schema names from `$defs.<anchor>.$ref` in declaration order — resolution to TS type strings happens lazily at emission sites (so a concrete instantiation that references another concrete instantiation can be resolved recursively without ordering constraints).
- **Dependencies:** Task 1.1
- **Verification:** LSP
- **Tests:** none yet (empty function)

#### Task 1.3: Implement template detection

- **Files:** `src/codegen/generics.ts`
- **Intent:** Walk `doc.components.schemas`. A schema is a generic template when it has at least one `$defs.<key>` entry whose `$dynamicAnchor` matches `<key>`. Access `$defs` and `$dynamicAnchor` via a narrow local cast (define a `DynamicSchema` interface in this file rather than migrating the parser to `OpenAPIV3_1` types). Populate `genericTemplates`. Anchor names and order on the template are not stored here — they're discovered at emission time by re-walking `$defs` of the template schema.
- **Dependencies:** Task 1.2
- **Verification:** LSP

#### Task 1.4: Implement concrete instantiation detection

- **Files:** `src/codegen/generics.ts`
- **Intent:** For each schema not classified as a template, check if it has `allOf` with exactly one `$ref` pointing to a known template AND its own `$defs` where every entry has both a `$dynamicAnchor` and a `$ref`. The set of anchor keys must match the template's anchors. If so, populate `concreteInstantiations` with the template name and the ordered list of `$defs.<anchor>.$ref` schema names (declaration order of the instantiation's `$defs`). If anchor sets mismatch, emit a console warning and skip — falls back to existing `allOf`-extends behavior.
- **Dependencies:** Task 1.3
- **Verification:** LSP

#### Task 1.5: Tests for classifier

- **Files:** `tests/codegen/generics.test.ts`
- **Intent:** Cover: single-param template (`PagedResult` with `T`), multi-param template (`Dictionary` with `K`, `V`), single-param instantiation (`PagedResultOfUser`), multi-param instantiation (`DictionaryOfStringAndUser`), instantiation with mismatched anchors → warns and is not classified, schema using `allOf` without `$defs` → not classified (current `extends` behavior preserved), template with no `$dynamicAnchor` → not classified. Use the `createDoc` and `defaultConfig` helpers consistent with `tests/codegen/types.test.ts`.
- **Dependencies:** Task 1.4
- **Verification:** LSP, then `bun test tests/codegen/generics.test.ts`

**Phase 1 verification:** `bun run build` and `bun test`.

### Phase 2: Emit generic interfaces in `types.ts`

#### Task 2.1: Extend `GenerationContext`

- **Files:** `src/codegen/types.ts`
- **Intent:** Add `genericTemplates: Set<string>` and `concreteInstantiations: Map<string, ConcreteInstantiation>` fields to `GenerationContext`. Update `generateTypes` to call `classifyGenerics(doc)` and populate them on context construction. Existing test files instantiate context literals manually (e.g., `tests/codegen/types.test.ts:60`) — update those literals where they exist.
- **Dependencies:** Phase 1 complete
- **Verification:** LSP

#### Task 2.2: Skip concrete instantiations during emission

- **Files:** `src/codegen/types.ts`
- **Intent:** In `generateTypes`'s schema loop (around line 673), continue past any name in `ctx.concreteInstantiations`. These produce no top-level emission.
- **Dependencies:** Task 2.1
- **Verification:** LSP

#### Task 2.3: Emit generic templates with type parameters

- **Files:** `src/codegen/types.ts`
- **Intent:** Add a `generateGenericTemplate(name, schema, ctx)` branch in `generateInterface` taken when `ctx.genericTemplates.has(name)`. Discover anchors by iterating `schema.$defs` (declaration order) and collecting keys whose `$dynamicAnchor` matches the key. Emit `export interface ${name}<${anchors.join(', ')}> { ... }` using existing `generateProperties` for body. The template's `$defs` themselves are not emitted as TypeScript.
- **Dependencies:** Task 2.2
- **Verification:** LSP

#### Task 2.4: Resolve `$dynamicRef` in property types

- **Files:** `src/codegen/types.ts`
- **Intent:** Extend `schemaToTypeString` to recognize a schema with `$dynamicRef: "#<name>"` and return the literal `<name>` as the TS type string (this becomes `T`, `K`, etc. inside generic templates). `$dynamicRef` is accessed via the same narrow cast pattern used in `generics.ts`. Wrapping in `type: array` already works through the existing array branch.
- **Dependencies:** Task 2.3
- **Verification:** LSP

#### Task 2.5: Tests for type emission

- **Files:** `tests/codegen/types.test.ts`
- **Intent:** Add a `describe('generics')` block. Cover: template emits `interface PagedResult<T>` with `items: T[]`; multi-param template emits `Dictionary<K, V>`; concrete instantiation produces no output; template description JSDoc is preserved; nullable/optional modifiers still work on template properties; mismatched-anchor instantiation falls back to existing `allOf` behavior (interface extends).
- **Dependencies:** Task 2.4
- **Verification:** `bun test tests/codegen/types.test.ts`

**Phase 2 verification:** `bun run build` and `bun test`.

### Phase 3: Substitute concrete names in client signatures

#### Task 3.1: Thread classifier output through `generateClients`

- **Files:** `src/codegen/clients.ts`, `src/codegen/index.ts`
- **Intent:** Add a `concreteInstantiations` parameter to `generateClients`, `parseOperations`, `getTypeFromSchema`, `getRequestBodyType`, `getResponseType`, `getErrorResponseType`, `collectErrorTypes`, `getClientClassNames`, `getClientFileNames`. In `index.ts`, call `classifyGenerics(doc)` once at the top of `generateCode` and pass the result to both `generateTypes` (via context inside it — already wired in Phase 2) and `generateClients`.
- **Dependencies:** Phase 2 complete
- **Verification:** LSP

#### Task 3.2: Substitute concrete schema names in type resolution

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `getTypeFromSchema`, when a `$ref` resolves to a name in `concreteInstantiations`, return `${template}<${typeParams.map(resolveOne).join(', ')}>` where `resolveOne` recursively applies the same substitution (so `PagedResultOfPagedResultOfUser` becomes `PagedResult<PagedResult<User>>`). Plain (non-instantiation) names return as-is.
- **Dependencies:** Task 3.1
- **Verification:** LSP

#### Task 3.3: Update import collection

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `generateClientClass`, the `typesUsed` set currently extracts a base type by stripping `[]`. Extend the parser to also unwrap `Foo<Bar, Baz>` and add **only the outer template name and each inner type name** to imports — not the substituted concrete names. Concrete names are no longer emitted as types so importing them would fail.
- **Dependencies:** Task 3.2
- **Verification:** LSP

#### Task 3.4: Tests for client substitution

- **Files:** `tests/codegen/clients.test.ts`
- **Intent:** Cover: response type `PagedResultOfUser` becomes `Promise<PagedResult<User>>`; request body of a concrete type becomes the generic form; imports include `PagedResult` and `User` but not `PagedResultOfUser`; nested instantiation produces nested generics; non-generic schemas unaffected.
- **Dependencies:** Task 3.3
- **Verification:** `bun test tests/codegen/clients.test.ts`

**Phase 3 verification:** `bun run build` and `bun test`. Then run end-to-end against `C:\Users\ThomasCarstensen\Git\open-code-test` once that project has a fixture spec containing `$dynamicRef`/`$dynamicAnchor` (or use a hand-written fixture under `tests/fixtures/`).

## Out of scope

- Multi-level inheritance robustness (separate brainstorm).
- Generic constraints (`T extends X`).
- Heuristic / naming-based generic detection.
- OAS 3.0 fallback for generics — explicitly unsupported; spec must be 3.1.
- Migration of the parser's TypeScript types from `OpenAPIV3` to `OpenAPIV3_1`.

## Open questions

- **`openapi-types` shape for OAS 3.1 fields.** Whether `$dynamicAnchor`/`$dynamicRef`/`$defs` are typed on `OpenAPIV3_1.SchemaObject` is incidental — the plan uses local casts regardless. Worth confirming during Task 1.3 only if the cast pattern feels wrong.
- **.NET schema-transformer output shape.** The exact YAML/JSON shape produced by the to-be-built C# transformer will be verified during integration testing in `open-code-test`. If it diverges from the spec's assumed shape, classification logic in Tasks 1.3/1.4 may need adjustment.
