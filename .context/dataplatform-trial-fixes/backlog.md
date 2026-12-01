# Backlog

## Next

## Backlog

- 2026-12-01 debt: replace the `inline-sites.ts` pre-pass with generators run once in a recording mode, so naming has one reader of schema shapes instead of three. Skipped in the end-of-work review as too large.
- 2026-12-01 debt: one option-descriptor table for the config, deriving validation, defaults and resolved types, instead of each option written in up to four places. Skipped in the review as too large.
- 2026-12-01 question: emit `#pragma warning disable 1591` in generated C#, as NSwag does, for consumers with `GenerateDocumentationFile` and `TreatWarningsAsErrors`. DataPlatformAU suppresses CS1591 itself.
- 2026-12-01 debt: TypeScript `types.ts` may import `Dayjs` when only a client uses it, an unused type import that compiles.
- 2026-12-01 debt: tests are outside `tsconfig.json`'s `include`, so `tsc` never checks them and several build loose objects the editor flags.
- 2026-12-01 debt: TypeScript returns `null` for a literal JSON `null` body on a non-nullable response, where C# throws. The empty-body ruling covered only empty bodies.
- 2026-12-01 idea: a TypeScript aggregate client or registry, as C# has with `clientInterfaces`, so a consumer with many tag clients (DataPlatformAU has 27) builds them from one `ApiConfig` instead of one by one. Raised by the second 0.5.0 consumer review.
- 2026-12-01 idea: a looser TypeScript `ApiError.body` type. It is the union of declared error schemas, but a validation 400 or an authentication 401 lacks fields such as `ErrorDetails.statusCode` that the type marks required. Raised by the second 0.5.0 consumer review.
- 2026-12-01 idea: C# aggregate properties named by tag (`Location`, `Room`, `Building`) shadow the DTO classes of the same name inside the partial aggregate class, which confuses a team extending it. Raised by the second 0.5.0 consumer review.
- 2026-12-01 debt: `TS_GLOBAL_TYPE_NAMES` reserves `Map`, `Set`, `Pick` and the rest for every TypeScript run, and `Date` under `dateType: 'string'` too, though some are never written bare. A schema with such a name stops generation and needs the `schemaName` hook. Raised by `/code-review`, declined for 0.5.0 since it fails loudly.
- 2026-12-01 defect: `stripTagPrefix` compares with `toLowerCase()` and slices by `tag.length`, so a tag whose lowercase changes length (Turkish `İ`) never has its prefix stripped. Pre-existing, raised by `/code-review`.
