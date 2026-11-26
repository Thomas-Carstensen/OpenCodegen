---
status: active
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

- **Chunk 1: date layout analysis and the layout file** (stages 2 and 3, apart from the base import). Implementer agent. Done when every Behaviour item under stage 2 holds, stage 3's "written only when needed" holds for the file itself, the discriminator fix is in with its tests, and `bun run typecheck` and `bun test` pass. Tree green.
- **Chunk 2: runtime, client methods and the dayjs cleanup** (stages 3's base import and default-output items, 4, 5, 6 and 7). Implementer agent. Done when every Behaviour item under those stages holds, the runtime test of the generated client passes, and these pass: `bun run typecheck`, `bun test`, `bun run test:smoke`, and a real consumer spec compiled with `tsc --strict` for `dateType` `'string'`, `'Date'` and `'dayjs'`. Tree green.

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
