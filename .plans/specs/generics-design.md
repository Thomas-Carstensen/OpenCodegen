---
name: Generics handling design
description: Design for generating TypeScript generics from OpenAPI 3.1 $dynamicRef/$dynamicAnchor schemas
type: spec
---

# Generics Handling Design

**Created:** 2026-05-04
**Updated:** 2026-05-04

## Goal

Generate proper TypeScript generic interfaces (`PagedResult<T>`) from OpenAPI 3.1 schemas that use `$dynamicRef` / `$dynamicAnchor` as the generic mechanism. Source: a .NET schema processor that emits these for C# generic types like `PagedResult<T>` controller return values.

## Approach

OpenAPI 3.1 represents generics through `$dynamicAnchor` (the slot) and `$dynamicRef` (the reference). A **generic template** is a schema with one or more `$defs` entries that have a `$dynamicAnchor`. A **concrete instantiation** uses `allOf` to extend a template plus its own `$defs` entries that fill each anchor with a `$ref`.

OpenCodegen scans all schemas once before code generation, classifies each as template / instantiation / regular, and stores the result on `GenerationContext`. The type generator emits templates as parameterized TypeScript interfaces and skips concrete instantiations entirely — they don't appear as named types in the output. The client generator substitutes concrete schema names with their generic form (`PagedResultOfUser` → `PagedResult<User>`) in method signatures and imports.

The classifier and emission paths are written generically over arity from day one — single-param generics fall out as N=1 — keyed by the order `$defs` entries appear in the schema (matches C# generic-parameter declaration order).

## Key decisions

- **Detection: `$dynamicAnchor` / `$dynamicRef` only.** No naming heuristics (`{X}Of{Y}`) and no custom `x-` extensions. Single source of truth, fails loudly when the schema processor doesn't emit the expected shape.
- **Concrete instantiations are not emitted.** No `type PagedResultOfUser = PagedResult<User>` aliases. The generic form is used directly in method signatures. Output is cleaner and the alias adds no semantic value.
- **Arbitrary arity from day one.** Iterate `$defs` for `$dynamicAnchor` entries rather than hardcoding `T`. ~15-20 extra lines vs. single-param-only and avoids a future refactor.
- **Positional ordering = `$defs` declaration order.** Modern JS preserves object key insertion order; YAML parsers preserve it; .NET's emitter will emit in C# generic-parameter order.
- **Access OAS 3.1 fields via narrow local cast** rather than migrating the parser from `OpenAPIV3` to `OpenAPIV3_1` types. Limits blast radius; the rest of the codebase keeps its current types.
- **Classifier output lives on `GenerationContext`** so types.ts and clients.ts both read the same maps without re-scanning.

## Out of scope

- **Inheritance** (multi-level `allOf` chains, polymorphism). Separate brainstorm.
- **Generic constraints** (`T extends BaseEntity`). Requires a different `$dynamicAnchor` mechanism; defer until there's a real need.
- **Heuristic / naming-based detection.** Explicitly rejected — the schema processor is the contract.
- **OAS 3.0 fallback for generics.** OAS 3.0 has no `$dynamicRef`; users on 3.0 see flat types as today.

## Components

- **Schema classifier (new).** Walks `doc.components.schemas` once. Outputs `genericTemplates: Set<string>` and `concreteInstantiations: Map<string, { template: string, typeParams: string[] }>` where `typeParams` are resolved TypeScript type strings in `$defs` declaration order.
- **`codegen/types.ts` changes.** Emit templates as `interface Name<T1, T2, ...> { ... }`; inside templates, resolve `$dynamicRef: "#X"` to the literal anchor name; skip schemas in `concreteInstantiations`.
- **`codegen/clients.ts` changes.** When resolving response/parameter type names, look up `concreteInstantiations` first and substitute `Template<TypeParam1, TypeParam2>`. Imports use template names, not concrete names.

## Open questions

- Confirm `openapi-types` exposes `$dynamicAnchor` / `$dynamicRef` on `OpenAPIV3_1.SchemaObject` (or whether the local-cast approach is the only path).
- Confirm .NET's OpenAPI util exposes a schema transformer hook capable of emitting `$defs` with `$dynamicAnchor` for generic types — to be verified during integration testing.

## Phase 12 extensions

Phase 6 shipped the named-instantiation flow: a `PagedResultOfUser` schema in `components.schemas` extending `PagedResult` via `allOf` plus a `$defs.T` binding pointing to `User`. Phase 12 extended the surface area to handle three additional shapes that real-world (notably .NET / Microsoft.OpenApi) emitters produce.

### Inline bindings at use sites

The instantiation can appear directly at an operation response, parameter, or request-body position rather than as a named `components.schemas` entry. Both `getTypeFromSchema` (`src/codegen/clients/type-resolution.ts`) and `schemaToTypeString` (`src/codegen/types/schema.ts`) call `tryParseInstantiation` against any non-`$ref` schema they encounter and substitute the generic form when matched. The transformer can therefore skip emitting wrapper schemas like `PagedResultOfUser` entirely.

### Inline shapes in `$defs.<anchor>`

A binding entry in `$defs` no longer needs a `$ref`. It can carry an inline schema body (`type: string`, `type: array` with `items`, etc.) and the binding is captured as `{kind: 'inline', schema}` rather than `{kind: 'ref', name}`. `resolveInstantiation` recurses into the inline shape via the same type-resolution path. Eliminates the need for wrapper schemas (`String`, `ArrayOfFoo`) for primitive and array type parameters.

### `allOf: [{$ref}]` unwrap tolerance

A binding entry shaped as `{$dynamicAnchor: 'T', allOf: [{$ref: '#/components/schemas/Foo'}]}` is treated identically to `{$dynamicAnchor: 'T', $ref: '#/components/schemas/Foo'}`. The wrapper exists because Microsoft.OpenApi's typed model splits `$ref` onto a dedicated reference class that refuses `$dynamicAnchor` siblings — wrapping in `allOf` is the smallest workaround. `buildBinding` in `src/codegen/generics.ts` recognises the pattern when no other meaningful fields are present on the entry.

### Stricter template-anchor detection

A side-effect of supporting inline bindings: an entry in `$defs` that has `$dynamicAnchor` plus `type` or `$ref` or `allOf` is now unambiguously an instantiation binding, not a template anchor. `isTemplateAnchorEntry` requires `$dynamicAnchor` to be the *only* key. Without this, a schema with inline bindings would be misclassified as both a template and an instantiation.

### Type contract change

`ConcreteInstantiation.typeParamRefs: string[]` became `typeParams: TypeParamBinding[]` where each binding is the discriminated union `{kind: 'ref'; name: string} | {kind: 'inline'; schema: SchemaObject}`. `GenericsClassification` gained a `templateAnchors: Map<string, string[]>` field exposing the anchor declaration order per template, so use-site detection can match inline bindings against the right template.

### Tests

- `tests/codegen/generics.test.ts` — `inline-shape bindings in $defs` describe block covers inline primitive, inline array, and `allOf:[{$ref}]` unwrap (lines 238–328).
- `tests/codegen/clients.test.ts` and `tests/codegen/types.test.ts` — end-to-end generation through the inline-binding paths.
