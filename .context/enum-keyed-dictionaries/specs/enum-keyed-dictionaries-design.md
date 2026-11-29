---
status: active
---
# Enum-Keyed Dictionaries Design

**Created:** 2026-11-26
**Updated:** 2026-11-26

## Why

A C# `Dictionary<MeterBillingType, int>` goes over the wire with the enum member names as its keys, but `Microsoft.AspNetCore.OpenApi` describes it only as an object with integer values. The generators therefore emit `Record<string, number>` and `Dictionary<string, int>`, so a wrong key compiles. A consumer has already shipped a bug of exactly that kind, and NSwag, which it is leaving, typed these keys. The API side will add the key type to its document with a schema transformer, so the two sides need an agreed contract.

## What it must do

- Read the key type of a dictionary from an `x-dictionary-key` extension that points at a named integer enum schema, so the API can state what C#'s own type already says.
- Type the keys of such a dictionary as that enum's member names in TypeScript, through a named key type, so a misspelled or stale key fails to compile.
- Mark every key as optional in TypeScript, so a dictionary holding only some of the enum's members still type-checks.
- Type such a dictionary in C# as `Dictionary<TheEnum, TValue>`, so C# consumers get the same safety with the same wire format as the server.
- Honour the extension wherever a dictionary can appear: as a property, as a named schema, and in an operation's request body or response, so no position silently keeps string keys.
- Stop generation with an error naming the dictionary's location when the extension cannot be honoured, so a broken contract never falls back to string keys silently.
- Leave every dictionary without the extension exactly as it is generated today, so specs from other producers are unaffected.

## How it works, front to back

1. **The API document** (*being built*, in the consumer's API). A schema transformer adds `x-dictionary-key` to each dictionary whose C# key type is an enum. Its value is the reference string of the enum's schema, such as `#/components/schemas/MeterBillingType`. Nothing else in the dictionary's schema changes.
2. **Parsing** (*exists*). The spec is read unchanged. Extensions pass through as ordinary schema fields.
3. **Key resolution** (*new*). Once per run, before any type is generated, every `x-dictionary-key` in the document is found and validated, with its location (a schema name and property path, or an operation and position). The result maps each key enum by name to its member names. Generation stops with an error naming the location and the reason when the value is not of the form `#/components/schemas/Name`, the target does not exist, the target is not an integer enum, the target has no `x-enum-varnames`, or the dictionary also has fixed properties.
4. **TypeScript types** (*changed*). Each enum used as a dictionary key gets a named key type next to it in the types file. Every place a dictionary type is produced, which is property types, named dictionary schemas and operation parameters and bodies, emits a record over that key type with every key optional.
5. **C# types** (*changed*). Properties, named dictionary classes and operation types use the enum as the key type. System.Text.Json writes and reads enum keys by member name, so no converter changes.
6. **Consumers** (*exists*). A consumer's frontend consumes the TypeScript output. C# consumers of the generator get the C# output. The package has no other users yet.

## Choices that shape the code

- **The contract is an `x-dictionary-key` extension holding a reference string to the enum schema.** It keeps the link to the named enum, which both generators need to emit the enum's own type, and a C# generator could not get that link back from a list of names. The consumer's key enums are integer enums whose keys are names, which standard JSON Schema cannot point at: `propertyNames` with a `$ref` to an integer enum would validate keys against the integers. Rejected: `propertyNames: { enum: [names] }`, which is standard but loses the enum, so TypeScript would get a literal union disconnected from the enum and C# would stay on string keys. Rejected: an object value such as `{ $ref: ... }` inside the extension, because bundling and dereferencing tools may resolve a `$ref` they find inside an extension and replace the pointer with the whole enum. Rejected: a bare schema name, which reads less obviously as a pointer to a schema. A bundler that renames components would leave either form stale, and the generator then stops with a missing-target error.

  *In the code:* `src/codegen/schema-extensions.ts` gains the reader for the extension value. A new `src/codegen/dictionary-keys.ts` runs the one-time resolution over the document and returns data per key enum (its name and member names). Rules out reading key information from `propertyNames` or from any other extension.

- **Resolution runs once over the whole document, before generation, in the style of the generics classification.** The TypeScript client resolver has no access to the document or to the location of the schema it is typing, so it could neither validate the target nor name the location in an error. A single pass validates every occurrence with its real location, gives the same error whichever generator reaches a schema first, and leaves the resolvers with a plain lookup by enum name. Rejected: validating inside each type resolver, which needs the document threaded through every client resolver call and still cannot name the location.

  *In the code:* `analyseDocument` in `src/codegen/document-analysis.ts` runs the resolution once per generation, next to the generics classification, and hands the result to both languages. The resolvers need no lookup threaded through them: they read the enum's name from the extension string itself with `readDictionaryKeyEnum`, relying on the pass having already validated it. The TypeScript types emitter takes the set of key enums from the result to emit their `Key` types.

- **TypeScript keys go through a generated named key type.** Each key enum gets `export type <Enum>Key` in the types file, holding the enum's member names. Under the `constObject` and `enum` styles it is `keyof typeof <Enum>`, under the `union` style, which has no runtime object, it is the literal union of the names. The dictionary itself is `Partial<Record<<Enum>Key, V>>`. The client files' import collection reads plain type names, so a named key type is imported like any other schema type, while `keyof typeof X` inline would be missed and fail to compile. It also gives consumers a name for the key. Rejected: `keyof typeof X` inline, for the import reason. Rejected: teaching the import collection to see through `keyof typeof`, which deepens a string re-parse the repo's rules warn against.

  *In the code:* `generateTypes` in `src/codegen/typescript/types/index.ts` emits the key type once, directly after each enum that is used as a dictionary key, and for no other enum. The name `<Enum>Key` colliding with a schema name stops generation with an error naming both. Every dictionary emission site produces the record over the key type. A `$ref` to a named dictionary schema stays the schema's name.

- **Only integer enums with member names are accepted as keys.** System.Text.Json writes an enum key without a custom converter by member name, and the server's member names are what `x-enum-varnames` carries. Every enum-keyed dictionary in the consumer's API uses such an enum. String enums are refused with an error saying they are not supported yet, because their generated C# converter cannot serve as a dictionary key without extra overrides on every string-enum converter, and nothing uses them. Rejected: supporting string enums now, which changes every generated string-enum converter for a case no consumer has.

  *In the code:* the resolution throws for a string or mixed enum, naming it. No change to `src/codegen/csharp/enums.ts`.

- **A broken extension stops generation.** The repo's rule is to throw rather than guess, and silently falling back to string keys would hide exactly the class of bug this feature exists to catch. Rejected: a warning with a string-key fallback.

  *In the code:* every validation in the resolution throws with the dictionary's location and the reason.

## Total footprint

| What | Count | Which |
|---|---|---|
| New source files | 1 | `src/codegen/dictionary-keys.ts` |
| Changed source files | 11 | `src/codegen/schema-extensions.ts`, `src/codegen/index.ts` (later `src/codegen/document-analysis.ts`), `src/codegen/typescript/types.ts`, `src/codegen/typescript/types/identifiers.ts`, `src/codegen/typescript/types/schema.ts`, `src/codegen/typescript/types/index.ts`, `src/codegen/typescript/clients/type-resolution.ts`, `src/codegen/typescript/clients/index.ts`, `src/codegen/csharp/index.ts`, `src/codegen/csharp/type-map.ts`, `src/codegen/csharp/types.ts`. The other client modules needed no change. |
| Changed generated output | 2 kinds | dictionary types and key types in TypeScript `types.ts` and client files, C# `Types.cs` dictionary properties and classes plus client method types |
| Test files | 4 | `tests/codegen/dictionary-keys.test.ts`, `tests/codegen/typescript/types.test.ts`, `tests/codegen/typescript/clients.test.ts`, `tests/codegen/csharp/types.test.ts` |
| Fixtures | 1 | `tests/fixtures/csharp-spec.json` |
| Docs | 3 | `README.md`, root `CLAUDE.md`, `src/codegen/CLAUDE.md` |

## Deliberately not here

- **String-enum keys.** No consumer uses them, and supporting them changes every generated string-enum converter. They stop generation with an error that says so.
- **Reading `propertyNames`.** No producer we serve emits it for enum keys, and it cannot carry the link to the enum.
- **Non-enum typed keys, such as `Guid` or `int` keys.** They arrive as strings on the wire and nothing has asked for them.
- **Looking up a dictionary entry by enum value in TypeScript.** The keys are member names, as on the wire and as NSwag typed them, so `counts[MeterBillingType.Billing]` (the value `0`) does not type-check under the `constObject` style. The docs say so.
- **The consumer's schema transformer itself.** It belongs to that repo. This spec fixes the contract it builds to.

---

# Part 2: for the agent that builds it

## Behaviour

### 3. Key resolution

- **What counts as a dictionary.** When a schema has `additionalProperties` that is a schema or `true`, and carries `x-dictionary-key`, then it is resolved as an enum-keyed dictionary wherever it sits: a property, a named schema, an array's `items`, another dictionary's `additionalProperties`, or an operation's parameter, request body or response. With `additionalProperties: true` the value type is whatever each language emits for it today. A `$ref` to a named dictionary schema uses that schema's extension. The 3.1 nullable form `type: ['object', 'null']` keeps the extension and composes with the existing nullability rules, `| null` in TypeScript and `?` in C#.
- **Not a dictionary.** When a schema carries `x-dictionary-key` but has no `additionalProperties`, or has `additionalProperties: false`, then generation stops with an error naming the location.
- **Unsupported position.** When a schema carrying `x-dictionary-key` is a member of an `allOf`, then generation stops with an error naming the location. The extension is never read on an `allOf` wrapper around a dictionary either.
- **Valid extension.** When the value is `#/components/schemas/X` and `X` is an integer enum with `x-enum-varnames`, then the key enum resolves to `X` with those names.
- **Bad reference form.** When the value is not a string of that form, then generation stops with an error naming the location and the value.
- **Missing target.** When `X` is not in `components.schemas`, then generation stops with an error naming the location and `X`.
- **Not an integer enum.** When `X` has no `enum`, has no `type: integer`, is itself a `$ref` (a chain is not followed) or a composition, or is a string or mixed enum, then generation stops with an error naming the location and `X`. For a string enum the message says string-enum keys are not supported yet.
- **No names.** When `X` is an integer enum without `x-enum-varnames`, then generation stops with an error saying the key names cannot be known. The names are validated with the existing `x-enum-varnames` reader.
- **Null member.** When `X` includes `null` in its `enum`, then `null` is not a key.
- **Fixed properties.** When a schema carrying the extension also declares `properties`, then generation stops with an error naming the location. Without the extension, the existing mixed handling is unchanged.
- **No extension.** When a dictionary has no `x-dictionary-key`, then its generated type is identical to today's output in both languages.

### 4. TypeScript types

- **Key type.** When an enum is used as a dictionary key, then the types file exports `<Enum>Key`, equal to `keyof typeof <Enum>` under `constObject` and `enum`, and to the literal union of the member names under `union`.
- **Key type collision.** When `<Enum>Key` is also the name of a schema, then generation stops with an error naming both.
- **Dictionary type.** When a dictionary has the extension, then its type is `Partial<Record<<Enum>Key, V>>`, the same string from the schema resolver, the named-schema path and the client resolver.
- **Named dictionary schema.** When a named schema is a pure dictionary with the extension, then it is emitted as `export type Name = Partial<Record<<Enum>Key, V>>`.
- **Import.** When a client file's signature uses such a type, then `<Enum>Key` is imported from `./types.js` and the client file compiles under `tsc --strict`.

### 5. C# types

- **Dictionary type.** When a property, a named dictionary class or an operation type has the extension, then its key type is the enum, with the existing nullability rules for the value.
- **Compiles.** When the C# smoke fixture contains integer-enum keyed dictionaries as a property, a named schema and an operation response, then `test:smoke:csharp` builds with no warnings under both object styles.

## Where it's tested

- **Key resolution as a pure function.** Covers every item under stage 3, including each error and its location text. Imitate `tests/codegen/generics.test.ts`, which tests `classifyGenerics` on hand-built documents.
- **TypeScript type strings.** Covers stage 4: the key type per enum style, the collision error, and the same dictionary string from all three emission paths. Misses compilation. Imitate the `additionalProperties` and `x-enum-varnames` tests in `tests/codegen/typescript/types.test.ts` and the import tests in `tests/codegen/typescript/clients.test.ts`.
- **C# type strings.** Covers stage 5's first item. Imitate the dictionary tests in `tests/codegen/csharp/types.test.ts`.
- **C# compile gate.** Covers stage 5's compile item through `tests/fixtures/csharp-spec.json` and the existing `test:smoke:csharp`.
- **Consumer spec round trip.** Once the API emits the extension, regenerate from its document and check `tsc --strict` and the C# build. Done by hand, since the spec lives outside this repo.

## Design decisions

- **The resolution result is data keyed by enum name** (agent, 2026-11-26).
  - *Why:* the TypeScript client resolver copies schema objects when it splits 3.1 type arrays, so a lookup keyed by schema object identity would miss. The extension string survives those copies and names the enum.
  - *Rejected:* a map keyed by schema object.

## Known facts

- **System.Text.Json writes integer-enum dictionary keys by member name and reads both names and numbers** (checked 2026-11-26, net8 console probe with `JsonSerializerDefaults.Web`): `Dictionary<MeterBillingType, int>` serialized as `{"Billing":3,"Bi":4}`, and `{"Billing":1,"Bi":2}` and `{"0":1}` both deserialized. The camelCase property naming policy of the web defaults did not touch the keys.
- **An enum with a custom `JsonConverter<T>` cannot be a dictionary key unless the converter handles property names** (checked 2026-11-26, same probe): serializing `Dictionary<Status, int>` threw `NotSupportedException: The type 'Status' is not a supported dictionary key using converter of type 'StatusConverter'`.
- **With `JsonStringEnumConverter` and a naming policy, keys follow the policy exactly like values** (checked 2026-11-26, same probe): with a camelCase policy, both the value and the key were `activeUser`.
- **The consumer's API sets no dictionary key policy and no global enum converter** (checked 2026-11-26, the consumer's `Program.cs`): its `AddJsonOptions` sets only number handling and out-of-order metadata, so integer-enum keys go out as plain member names.
- **Every enum-keyed dictionary in the consumer's API uses an integer enum with `x-enum-varnames`** (checked 2026-11-26, the consumer's source and spec): four enums in DTO properties, and one as the response of an operation that returns a dictionary.
- **`Microsoft.AspNetCore.OpenApi` emits no key information for enum-keyed dictionaries** (checked 2026-11-26, the consumer's spec): a dictionary keyed by an enum is `{"type":"object","additionalProperties":{"type":"integer","format":"int32"}}`, and the document has no `propertyNames` anywhere.
- **The TypeScript client import collection reads plain names only** (checked 2026-11-26, `extractImportedTypes` in `src/codegen/typescript/clients/type-resolution.ts`): a type parameter `keyof typeof X` does not match its identifier pattern, so `X` would not be imported.
- **A named pure-dictionary schema bypasses both TypeScript resolvers** (checked 2026-11-26, `generateInterface` in `src/codegen/typescript/types/index.ts`): it calls the `additionalProperties` typing itself.
