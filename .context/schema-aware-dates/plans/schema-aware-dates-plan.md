---
status: done
done: 2026-11-26
branch: feature/0.4.0-release
---
# Schema-Aware Dates Plan

**Spec:** `.context/schema-aware-dates/specs/schema-aware-dates-design.md`
**Created:** 2026-11-26
**Updated:** 2026-11-26

## Decisions of record

- **The analysis is computed once per TypeScript run and handed to the base and client generators,** the same way the generics classification is. The client generator asks it for the layout of an operation's success schema, request body and error schema, each answer being a layout or nothing. A separate answer says whether a body reaches a `date` position. Rejected: each generator analysing on its own, which repeats the fixpoint and can disagree.
- **The analysis reuses the generics classification for templates, anchors and instantiations.** Rejected: re-detecting generics, which would be a second reading of the same rule.
- **Date parameters inside the grouped optional parameter objects are formatted by overriding those keys in the query object,** the same way non-default array styles are pre-joined today. Rejected: formatting in the base at runtime, where the parameter's format is unknown.
- **The existing discriminator literal tests are updated to the exact schema name.** The spec's choice makes the lower-cased form wrong. Rejected: keeping both forms.

## Attention items

- The `'string'` output must not change. A stray import or helper in the base would change every default user's output without failing a test. Handled: stage 3's "default output unchanged" item, asserted by a base test for `dateType: 'string'`.
- The `'dayjs'` flavour can only be compile-checked with the `dayjs` types present. Handled: the scratch compile project for the consumer's spec has `dayjs` 1.11.13 installed, and chunk 2 runs `tsc --strict` for all three flavours there.
- Lower-casing the implicit discriminator literal is relied on by existing tests and would silently diverge from the layouts if only one side changed. Handled: chunk 1 changes the type emitter and the analysis together.
- Microsoft-shaped unions with inline members reach the generators already rewritten to references by the union normalization at the dispatch point. Handled: the analysis only needs the reference form, and chunk 1's tests run through the same dispatch point for the end-to-end cases.
- A Prettier failure on the generated `dates.ts` would surface only at write time. Handled: the runtime test in chunk 2 writes through the real write path.

## Sequencing

Chunk 1 lands before chunk 2, because chunk 2 consumes the analysis's answers for each operation. The enum-keyed dictionaries chunk lands before chunk 1 starts, because both edit the TypeScript client modules and their test runs would see each other's partial state.

## Execution

- [done] **Chunk 1: date layout analysis and the layout file** Files: `src/codegen/typescript/dates.ts` (new), `src/codegen/index.ts`, `src/codegen/typescript/types/discriminator.ts`, `src/codegen/discriminated-unions.ts`, `tests/codegen/typescript/dates.test.ts` (new), `tests/fixtures/dates-spec.json` (new), `tests/codegen/typescript/types.test.ts`. Committed together with chunk 2, because the generated layout file imports the layout type that chunk 2 adds to the base.
  Stages 2 and 3, apart from the base import. Implementer agent. Done when every Behaviour item under stage 2 holds, stage 3's "written only when needed" holds for the file itself, the discriminator fix is in with its tests, and `bun run typecheck` and `bun test` pass. Tree green.
- [done] **Chunk 2: runtime, client methods and the dayjs cleanup** Files: `src/codegen/typescript/base.ts`, `src/codegen/typescript/clients/operation-dates.ts` (new), `src/codegen/typescript/clients/type-resolution.ts`, `src/codegen/typescript/clients/operations.ts`, `src/codegen/typescript/clients/method.ts`, `src/codegen/typescript/clients/index.ts`, `src/codegen/index.ts`, `src/config/schema.ts`, `tests/smoke/dates-runtime.test.ts` (new), `tests/fixtures/dates-spec.json`, `tests/fixtures/petstore.json`, `tests/codegen/typescript/base.test.ts`, `tests/codegen/typescript/clients.test.ts`, `README.md`. Both chunks committed in `7b4fc01`.
  Stages 3's base import and default-output items, 4, 5, 6 and 7). Implementer agent. Done when every Behaviour item under those stages holds, the runtime test of the generated client passes, and these pass: `bun run typecheck`, `bun test`, `bun run test:smoke`, and a real consumer spec compiled with `tsc --strict` for `dateType` `'string'`, `'Date'` and `'dayjs'`. Tree green.

## Files and names

- `src/codegen/typescript/dates.ts` (new): the analysis and the rendering of the generated layout file.
- `src/codegen/typescript/types/discriminator.ts`: exact schema name for the implicit mapping.
- `src/codegen/typescript/base.ts`: layout type, walker, per-flavour adapter, parameter formatters, the conditional import of the map, removal of the regex reviver.
- `src/codegen/typescript/clients/method.ts` and `src/codegen/typescript/clients/index.ts`: layouts passed per operation, date parameter formatting, the mixed-error warning.
- `src/codegen/index.ts`: runs the analysis and adds the layout file to the output.
- `src/config/schema.ts`: the `reviver` and `replacer` doc comments.
- `tests/fixtures/dates-spec.json` (new): one schema per modelled shape, shared by the agreement test and the runtime test.

## Reuse

- The generics classification for templates and instantiations.
- The union normalization at the dispatch point for inline union members.
- `getNonNullTypes` for the 3.1 type-array nullability form.
- The existing error-schema collection for which schemas an operation can throw.

## Decisions while coding

- **An `allOf` gets its own layout form listing member layouts** (recorded as a spec deviation). Rejected: merging member layouts into one object.
- **The generated layout file imports the layout type from the base, type-only.** Rejected: defining the type in the layout file, which the spec places in the base.
- **Date kinds are bare strings, the other forms carry a `kind` tag, generic arguments hold `null` where nothing converts, and property keys are wire names**, so `propertyNameStyle` does not affect layouts.
- **A generic template stays in the map when it has its own dates or uses a type parameter.** A reference to it is kept only when the template's own dates or a used argument reach a date.
- **The analysis gives `allOf`, `oneOf` and `anyOf` priority over `type: 'object'` everywhere**, while the type emitter does so only for named schemas. For inline schemas the layout can therefore convert fields the generated type does not declare. Rejected: copying the emitter's inconsistency.
- **Unmodelled shapes** are a date format under `prefixItems`, `not`, `if`/`then`/`else`, `patternProperties`, `dependentSchemas`, `contains`, `propertyNames`, `unevaluatedProperties` or `unevaluatedItems`, or an inline member of a discriminated union, which no wire value can select.
- **Operation-level schemas are analysed when the client generator asks,** so an error in an inline operation schema surfaces during client generation. Rejected: a second up-front walk over every operation.
- **Side fix:** discriminator mapping values written as bare schema names were ignored by literal narrowing. The type emitter and the analysis now share one reader of the wire-value table.
- **Per-operation date resolution lives in its own client module,** because the method emitter has no document to resolve referenced responses. Rejected: computing it in the method emitter, and the name `clients/dates.ts`, which would share a name with the analysis module.
- **Date parameters are found through the analysis,** looking through references to named date schemas, so they get the same nullability handling as fields. Rejected: re-reading `format` on the parameter schema.
- **An invalid date parameter throws a `RangeError` before the request is sent,** for both kinds. Rejected: sending `NaN-NaN-NaN` for a `date`.
- **The native `date` parser accepts a `YYYY-MM-DD` prefix,** so a `date` field carrying a full timestamp keeps the server's calendar day.
- **Error bodies keep being parsed without the user reviver,** as before, and only the layout walk is added.
- **The base generator is split into section builders.** It had grown past 370 lines. The `'string'` output was diffed byte for byte against the previous generator for six configurations.
- **The `test:smoke` fixture declared no `id` path parameter** for `/pets/{id}`, which the path-encoding fix now rejects. The fixture was corrected.
