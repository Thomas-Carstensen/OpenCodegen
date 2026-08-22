# Multipart Upload Implementation Plan

**Created:** 2026-05-04

## Goal

Support `multipart/form-data` request bodies for file upload endpoints (typically `IFormFile` in C# .NET APIs). Generate methods that accept a typed object; the runtime constructs `FormData` automatically.

## Approach

Approach A from the brainstorm: typed object as the method body argument, library serializes to `FormData` inside the generated `request()` method. No raw `FormData` escape hatch — users can always drop to manual `fetch()` if they need it.

Serialization rules (applied inside `request()` when `multipart: true`):
- `Blob` / `File` → appended as-is (preserves filename, content-type)
- `string` / `number` / `boolean` → coerced via `String(value)`
- `Date` → `value.toISOString()`
- `Dayjs` (detected via `typeof value.toISOString === 'function'` plus `format` method check, or simply `value.toISOString()` since Dayjs supports it) → `value.toISOString()`
- `null` / `undefined` → field omitted
- Arrays → one `formData.append(key, serialize(item))` per item
- Nested objects (non-Blob, non-Date) → **throw at codegen time** with a clear error pointing at the schema and field

## Conventions observed

- Arrow functions throughout.
- Imports use `.js` ESM extension.
- Generated `request()` body branches on a small set of options; keep the branch tree shallow.
- Tests use `bun:test`, `createDoc` helper, `defaultConfig` constant.
- Errors at codegen time use the multi-line user-friendly format (newline-indented hints).

## Phases

### Phase 1: Detect multipart and generate typed signatures

#### Task 1.1: Add multipart content-type detection

- **Files:** `src/codegen/clients.ts`
- **Intent:** Extend `getRequestBodyType` to check for `multipart/form-data` after `application/json`. When matched, build the body type by walking the schema properties (using existing `getTypeFromSchema`) — `format: binary` maps to `'Blob'`. Track which operations are multipart so `generateMethod` can emit the right `request()` call. Add an `isMultipart: boolean` flag to `ParsedOperation`.
- **Verification:** LSP

#### Task 1.2: Validate no nested objects in multipart schemas

- **Files:** `src/codegen/clients.ts`
- **Intent:** When detecting multipart, walk the schema properties. If any non-binary property is an object with its own `properties` (or a `$ref` resolving to one), throw an error: `Multipart upload endpoint <opId> has nested object property <field>. FormData cannot represent nested objects; flatten the schema or use application/json instead.` Arrays of primitives, primitives, dates, and `Blob` are fine.
- **Verification:** LSP

#### Task 1.3: Emit `multipart: true` in generated request call

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `generateMethod`, when `op.isMultipart === true`, include `multipart: true` in the request options object passed to `this.request<...>()`. The body parameter is passed through as-is — runtime handles serialization.
- **Verification:** LSP

#### Task 1.4: Track `Blob` in import exclusion

- **Files:** `src/codegen/clients.ts`
- **Intent:** `Blob` is a global; ensure it's already excluded from `extractImportedTypes` (it should be from Phase 8's octet-stream work — verify and add if not).
- **Verification:** LSP
- **Tests:** `tests/codegen/clients.test.ts` — `multipart/form-data` request body with binary file + string field generates `body: { file: Blob; description?: string }` signature; binary-only schema generates `body: { file: Blob }`; nested object schema throws with descriptive error; `Blob` is not in import set.

**Phase 1 verification:** `bun run build` and `bun test`.

### Phase 2: Runtime FormData serialization in `request()`

#### Task 2.1: Update generated `request()` to handle multipart

- **Files:** `src/codegen/base.ts`
- **Intent:** The generated `request()` accepts a `multipart?: boolean` flag in its options. When `multipart === true`:
  - Build a `FormData` instance.
  - For each entry in the body object, apply the serialization rules above.
  - Do **not** set `Content-Type` header (the browser must set it with the multipart boundary).
  - Pass the `FormData` as the fetch `body`.
  - Skip the existing `JSON.stringify(body, replacer)` path.
- **Verification:** LSP

#### Task 2.2: Internal `serializeFormDataValue` helper inside `request()`

- **Files:** `src/codegen/base.ts`
- **Intent:** Add a small helper inside the generated `request()` (or as a sibling function in the emitted base file) that takes `(formData, key, value)` and applies the rules: Blob → append as-is, Date/Dayjs → ISO string, primitives → String(), arrays → recurse per item, null/undefined → skip. Nested objects shouldn't reach runtime (codegen-time check), but if they do, throw at runtime with a clear message.
- **Verification:** LSP
- **Tests:** `tests/codegen/base.test.ts` — verify the generated base.ts contains the serialization helper; verify the multipart branch doesn't set Content-Type and doesn't call JSON.stringify; test the helper rules cover Blob, string, number, Date, array of primitives, null skip.

**Phase 2 verification:** `bun run build` and `bun test`.

## Out of scope

- **Raw FormData escape hatch** — Approach C from the brainstorm. Users can drop to manual `fetch()` if they need full control.
- **`application/x-www-form-urlencoded`** — separate content type, separate plan if needed.
- **Streaming uploads** — Node.js `Readable` / browser `ReadableStream` request bodies. Niche.
- **Progress events** — `XMLHttpRequest` upload progress; fetch doesn't expose this directly. Out of scope.
- **Per-part `Content-Type` overrides** — `Blob` already carries its own type; advanced cases (custom headers per part) defer.

## Open questions

- Whether to expose the multipart serialization helper for users to reuse in their own code (e.g., when they drop to manual fetch). Default: no, keep it internal.
