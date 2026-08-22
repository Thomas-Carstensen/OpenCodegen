# Generics Follow-Up Plan

**Created:** 2026-05-04

## Context

Generics support landed in Phase 6 (`$dynamicRef` / `$dynamicAnchor`), with use-site inline bindings + `allOf:[{$ref}]` tolerance added in Phase 12. The .NET / Microsoft.OpenApi-side transformer that emits these specs has known limitations rooted in the typed model — see commentary in this plan and the upstream session's notes.

Nothing in this plan blocks shipping. All four items are improvements to robustness and developer experience.

## Items

### 1. Generalise `allOf:[{$ref}]` unwrap beyond `$defs` entries

**Problem.** `buildBinding` in `src/codegen/generics.ts` tolerates `allOf:[{$ref}]` in `$defs.<anchor>` entries (Phase 12). But `getTypeFromSchema` in `src/codegen/clients/type-resolution.ts` falls through to `'unknown'` when it encounters the same shape at property / parameter / response positions. `schemaToTypeString` in `src/codegen/types/schema.ts` happens to handle it via `handleAllOf` (which intersects elements; a single-element intersection collapses to the element). So today the two paths are inconsistent.

**Trigger.** Transformer wraps a property's `$ref` in `allOf:[{$ref}]`. `clients/type-resolution.ts` would emit `unknown` instead of the type name. Hasn't been observed in real specs yet — the transformer wraps only inside `$defs` today — but is likely to spread once the transformer's habit-of-wrapping extends to other positions.

**Fix.** In `getTypeFromSchema`, before the type switch, detect `allOf:[{$ref}]` (with no other meaningful fields) and treat as a direct `$ref`. ~10 lines + a regression test.

**Effort.** Small. ~15 minutes.

### 2. Detect and warn on hardcoded refs in generic template bodies (bug-1 pattern)

**Problem.** A generic template can declare a type parameter via `$defs.T.$dynamicAnchor` but fail to reference it via `$dynamicRef: "#T"` in its property bodies. We saw this in the user's transformer output (Result<T> with `items: $ref:AuditLogDto` instead of `items: $dynamicRef:#T`). Generated TS gets `interface X<T>` with `T` declared but unused. Compiles, but is structurally wrong — for any second instantiation, the template body produces the wrong type.

**Why warn at codegen time.** This is a transformer bug we can't fix on our side (the type-parameter information is irrecoverable once flattened). But we CAN detect the pattern: any schema in `genericTemplates` whose body never contains a `$dynamicRef` is suspicious. Emit a clear warning so users notice the problem before consumers do.

**Detection.** After `classifyGenerics`, for each template name, walk its schema tree. If no `$dynamicRef` is found, emit:

```
Warning: Generic template `<Name>` declares anchor(s) [<anchors>] but never references them
  via $dynamicRef in its body. Generated TypeScript will have `interface <Name><T>` with `T`
  unused — every consumer-side instantiation will resolve to a fixed type, not the bound
  type parameter. The schema processor that produced this spec likely emitted hardcoded
  $refs instead of $dynamicRef. See https://json-schema.org/draft/2020-12/json-schema-core#dynamic-ref.
```

**Fix.** New helper in `src/codegen/generics.ts` — `findUnusedAnchors(schemaName, doc, anchors)`. Walk the schema, collect all `$dynamicRef` values, compare against expected anchors. Warn for any unreferenced anchor. ~40 lines + 2 tests.

**Effort.** Small. ~30 minutes.

### 3. Update `.plans/specs/generics-design.md`

**Problem.** The design spec was written before Phase 12. It describes only the named-instantiation flow (`PagedResultOfFoo` schemas in `components.schemas`). It doesn't reflect:
- Inline-binding support at use sites (operation responses, parameters, request bodies)
- Inline shapes in `$defs.<anchor>` (no `$ref` required)
- `allOf:[{$ref}]` unwrap tolerance for .NET-emitter compatibility

**Fix.** Add a "Phase 12 extensions" section to the design spec covering the three additions and the use cases each unblocks. Cross-reference the relevant tests.

**Effort.** Trivial. ~10 minutes.

### 4. Capture transformer output as an integration fixture

**Problem.** Once the transformer-side fixes (gaps 1, 2, 3 from the other session) land, we'll have real-world `$dynamicRef`/`$dynamicAnchor` specs. Today our tests use synthetic minimal docs. Real specs are messier — they'll surface edge cases that synthetic tests miss.

**Fix.** Once the transformer is producing reliable output:
1. Save a representative spec excerpt to `tests/fixtures/generics-real-world.json` (sanitise names/IDs as needed).
2. Add a single integration test in `tests/codegen/clients.test.ts` that loads it and asserts the generated TS contains the expected generic types end-to-end.
3. Run `bunx tsc --noEmit` against the generated output as part of the test (or in CI) to catch type-level regressions.

**Effort.** Medium. ~1 hour. Blocks on transformer stabilisation — don't attempt before the transformer's bug 1 + gap 1 + gap 2 are resolved.

## Out of scope

- Heuristic recovery of bug-1 (substituting `T` where a `$ref` matches a template's instantiation) — false-positive prone, explicitly rejected.
- Full validation of the generics shape per JSON Schema 2020-12 spec — `$dynamicRef` semantics include scope-following rules we don't honour (we just match anchor names by string). For our use case (pure codegen, no runtime validation), structural string-matching is sufficient.

## Sequencing

Suggested order if the next session picks this up:

1. Item 3 (spec doc update) — pure documentation, easy warm-up.
2. Item 1 (allOf unwrap generalisation) — small, low risk, defensive.
3. Item 2 (template-body warning) — high value; the warning would have caught the user's bug 1 immediately.
4. Item 4 (integration fixture) — only after the transformer has stabilised.

All four are independent. Skip any without breaking the others.
