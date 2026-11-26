# Decision log

## 2026-11-26: the key contract is an `x-dictionary-key` reference string

- **Context:** ASP.NET writes enum dictionary keys as member names, and the consumer's key enums are integer enums, which standard `propertyNames` with a `$ref` cannot describe.
- **Decided:** a plain string `"x-dictionary-key": "#/components/schemas/<Enum>"` on the dictionary schema itself, agreed with and built by the consumer's API session.
- **Rejected:** `propertyNames: { enum: [...] }`, which loses the link to the named enum, and an object value holding `$ref`, which bundlers may dereference.
- **Consequence:** both generators emit the enum's own type as the key, and a broken extension stops generation with its location.

## 2026-11-26: TypeScript keys go through a generated `<Enum>Key` type

- **Context:** the client files' import collection reads plain type names only, so `keyof typeof X` inline would never be imported.
- **Decided:** emit `export type <Enum>Key` next to each key enum and type dictionaries as `Partial<Record<<Enum>Key, V>>`.
- **Rejected:** inline `keyof typeof`, and teaching the import parser to see through it.
- **Consequence:** consumers index by member name, as on the wire. Indexing by the enum's numeric value does not type-check under `constObject`.
