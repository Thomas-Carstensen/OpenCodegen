# Backlog

## Next

## Backlog

- 2026-12-01 debt: replace the `inline-sites.ts` pre-pass with generators run once in a recording mode, so naming has one reader of schema shapes instead of three. Skipped in the end-of-work review as too large.
- 2026-12-01 debt: one option-descriptor table for the config, deriving validation, defaults and resolved types, instead of each option written in up to four places. Skipped in the review as too large.
- 2026-12-01 question: emit `#pragma warning disable 1591` in generated C#, as NSwag does, for consumers with `GenerateDocumentationFile` and `TreatWarningsAsErrors`. DataPlatformAU suppresses CS1591 itself.
- 2026-12-01 debt: TypeScript `types.ts` may import `Dayjs` when only a client uses it, an unused type import that compiles.
- 2026-12-01 debt: tests are outside `tsconfig.json`'s `include`, so `tsc` never checks them and several build loose objects the editor flags.
- 2026-12-01 debt: TypeScript returns `null` for a literal JSON `null` body on a non-nullable response, where C# throws. The empty-body ruling covered only empty bodies.
