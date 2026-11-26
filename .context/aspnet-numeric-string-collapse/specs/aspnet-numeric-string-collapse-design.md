# ASP.NET Numeric-String Type Collapse Design

**Created:** 2026-08-22
**Updated:** 2026-08-22

## Goal

Let the C# generator handle OpenAPI schemas of the form `type: ["number", "string"]` /
`type: ["integer", "string"]`, which `Microsoft.AspNetCore.OpenApi` emits for every numeric
property when `JsonSerializerOptions.NumberHandling` is `AllowReadingFromString` (the ASP.NET
Core Web default). The generator currently treats the pair as an undiscriminated union and
throws, which blocks C# generation for any ASP.NET-produced spec.

## Approach

Recognise the pair as ASP.NET's "this number may arrive quoted" shape rather than a union, and
collapse it to its numeric member. The numeric member then flows through the existing
`format` → CLR type mapping unchanged (`double`, `long`, `int`).

Collapsing is safe at runtime without any serializer change: the generated `BaseClient`
constructs `new JsonSerializerOptions(JsonSerializerDefaults.Web)`, and Web defaults set
`NumberHandling = AllowReadingFromString`, so System.Text.Json accepts both `1.5` and `"1.5"`
into a `double`. The same default is what causes ASP.NET to emit the pair in the first place —
producer and consumer are reading the same setting.

## Key decisions

- **Detection requires corroboration, not just the type pair.** A match needs exactly two
  non-null entries (one `string`, one `number`/`integer`) *and* a numeric `format` or a
  `pattern`. Rationale: a spec from a non-.NET producer could genuinely mean "either a number
  or a string", and collapsing that would silently under-type it. Tradeoff accepted: an
  ASP.NET-shaped pair carrying neither `format` nor `pattern` still throws. Measured against
  the real Data Platform spec, all 182 occurrences carry both, so nothing falls through.
- **The predicate is language-neutral; the response is not.** "This is ASP.NET's quoted-number
  shape" is a fact about the document, so the predicate lives in `src/codegen/schema-extensions.ts`
  alongside the other shared schema readers. What to *do* about it is per-language.
- **The TypeScript target is deliberately left unchanged**, continuing to emit `number | string`.
  `JSON.parse` performs no coercion, so a quoted number really does arrive as a string in JS —
  `number | string` is the truthful type there, and collapsing it would produce a type that lies
  about the runtime value. Tradeoff accepted: the two targets map one spec shape differently,
  which is a real asymmetry, justified by a real runtime difference rather than by convenience.
- **The type-array branch gets its own error message.** It currently reuses the `oneOf`/`anyOf`
  union error, which advises "add a `discriminator`" — meaningless advice for a `type` array.
  Fixed here because it is the same branch and the same code path.

## Alternatives considered

- **Normalise the parsed document in a pre-pass** (rewrite matching schemas to plain
  `{type: 'number', format}` before codegen) — rejected. It would introduce a document-mutation
  stage this pipeline does not have, and it would silently change TypeScript output, which the
  decision above establishes should *not* change.
- **Fix it server-side only**, via the `numeric-type-collapse` schema transformer already in the
  project backlog — rejected as a *replacement*. It only helps specs we control; a third-party
  ASP.NET spec (e.g. Dalux FM) stays broken. Still worth doing in addition, to make our own spec
  honest at the source.
- **A config knob to choose collapse behaviour** — rejected. Nobody has hit a case needing the
  non-collapsing behaviour, and this project's config philosophy dissolves knobs where there is a
  defensible single answer.
- **Collapse without corroboration** (any numeric+string pair) — rejected as the guessing the
  project's no-implicit-defaults rule targets.

## Acceptance criteria

- A property with `type: ["number","string"], format: "double"` generates as `double`; with
  `"null"` also in the array, as `double?`.
- A property with `type: ["integer","string"], format: "int32"` generates as `int`; with
  `format: "int64"`, as `long`.
- A multi-type array with no `format` and no `pattern` still throws, and the message names the
  schema/property and refers to the `type` array — it does not advise adding a `discriminator`.
- Generating the TypeScript target from a schema carrying the pair still emits `number | string`.
- `bun run test:smoke:csharp` compiles a fixture containing all four collapse variants, under
  both `objectStyle: 'class'` and `objectStyle: 'record'`.
- Generating the C# target from the real Data Platform spec no longer throws on this shape.

## Out of scope

- The exclude/ignore filter for types and clients (separate, non-urgent work item).
- The server-side `numeric-type-collapse` schema transformer.
- Any change to TypeScript output.
- `SubFilter`'s discriminated `anyOf` in the Data Platform spec — it carries a `discriminator`
  and mapping, so the existing polymorphism path is expected to handle it; verified during
  implementation, not designed here.
