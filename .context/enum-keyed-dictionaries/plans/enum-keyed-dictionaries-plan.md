---
status: done
done: 2026-11-26
branch: feature/0.4.0-release
---
# Enum-Keyed Dictionaries Plan

**Spec:** `.context/enum-keyed-dictionaries/specs/enum-keyed-dictionaries-design.md`
**Created:** 2026-11-26
**Updated:** 2026-11-26

## Decisions of record

- **The resolution pass validates, the resolvers read the enum name from the extension itself.** Every emission site already holds the schema object, and the extension string names the enum, so no resolution result is threaded through the client resolver's call sites. The pass runs once per language entry point (types, clients, C# code) before any type is emitted, so a broken extension always throws with its location first. The TypeScript types emitter also takes from it the set of key enums that need a `Key` type. Rejected: threading a lookup through every call of the TypeScript client resolver, which the extension string makes unnecessary. The pass is pure, so running it at more than one entry point costs nothing and keeps direct callers of each entry point safe.
- **The key type's name derives from the enum's emitted type name in each language,** by resolving a `$ref` to the enum through the language's own resolver and appending `Key` in TypeScript. Rejected: building the name from the raw component name, which can differ from the emitted name after sanitizing.

## Attention items

- The TypeScript client files import types by parsing type strings. A missed import compiles in the generator and fails in the consumer. Handled: the record is `Partial<Record<<Enum>Key, V>>`, whose generic arguments the existing import collection already extracts, and `Partial` and `Record` are on its exclusion list. The chunk's tests assert the import.
- A named pure-dictionary schema is emitted by its own path in both TypeScript and C#, outside the resolvers. Missing it would silently keep string keys. Handled: the spec's named-dictionary behaviour items, covered by the chunk's done-when.
- One consumer operation's dictionary response is declared under three content types, one of them `text/plain`. Handled: both generators already pick the JSON content first, and the round trip on the real spec checks it.
- A key enum referenced only by `x-dictionary-key` must still be emitted. Handled: the consumer's transformer registers it as a component, and both generators emit every enum component.

## Sequencing

No constraints. One chunk.

## Execution

- [done] **Chunk 1: key resolution, TypeScript and C# types** (stages 3, 4 and 5). Files: `src/codegen/dictionary-keys.ts` (new), `src/codegen/schema-extensions.ts`, `src/codegen/index.ts`, `src/codegen/typescript/types.ts`, `src/codegen/typescript/types/identifiers.ts`, `src/codegen/typescript/types/schema.ts`, `src/codegen/typescript/types/index.ts`, `src/codegen/typescript/clients/type-resolution.ts`, `src/codegen/typescript/clients/index.ts`, `src/codegen/csharp/type-map.ts`, `src/codegen/csharp/types.ts`, `src/codegen/csharp/index.ts`, `tests/codegen/dictionary-keys.test.ts` (new), `tests/codegen/typescript/types.test.ts`, `tests/codegen/typescript/clients.test.ts`, `tests/codegen/csharp/types.test.ts`, `tests/fixtures/csharp-spec.json`. Implementer agent. Done when every Behaviour item under stages 3, 4 and 5 holds, the four test seams in the spec are written, and these all pass: `bun run typecheck`, `bun test`, `bun run test:smoke:csharp`, plus the consumer-spec round trip, which means generating the real spec as TypeScript (`dateType: 'Date'`) and compiling it with `tsc --strict`, and generating it as C# and building it with no warnings. Tree green at the end of the chunk.

## Files and names

- `src/codegen/schema-extensions.ts`: the reader for the extension value, returning the enum's component name.
- `src/codegen/dictionary-keys.ts` (new): the once-per-run validation pass, returning the key enums by name with their member names.
- `src/codegen/typescript/types/index.ts`: emits `<Enum>Key` after each key enum and types named dictionary schemas.
- `src/codegen/typescript/types/schema.ts` and `src/codegen/typescript/clients/type-resolution.ts`: the two TypeScript resolvers' dictionary branches.
- `src/codegen/typescript/clients/index.ts`: runs the pass for the client entry point.
- `src/codegen/csharp/type-map.ts`, `src/codegen/csharp/types.ts` and `src/codegen/csharp/index.ts`: the C# dictionary branch, the named dictionary class and the pass for the C# entry point.

## Reuse

- `readEnumVarNames` for the member names and their validation.
- The existing `$ref` resolution in each language for the enum's emitted name.
- The existing `additionalProperties` value typing in each language for `V`, unchanged.

## Decisions while coding

- **The extension reader throws on a bad form even inside the resolvers,** where the pass has always run first. Rejected: a reader returning three states, which makes every call site handle a case that cannot occur in the pipeline.
- **Error locations are the raw JSON path** (`Summary.properties.counts`, `operation getRooms.responses.200.content.application/json.schema`), keeping `properties` in the path so a property literally named `properties` stays unambiguous. Rejected: dropping the `properties` segment.
- **The TypeScript pipeline generates the types file before collecting error types,** so validation runs before any client-side resolution reads the extension. Rejected: a third run of the pass.
- **An empty `properties: {}` next to the extension is not fixed properties,** matching how the rest of the code treats it. Rejected: rejecting it.
- **The client modules other than the resolver and the entry point needed no change,** because nothing is threaded through them. The spec's footprint forecast listed them.
