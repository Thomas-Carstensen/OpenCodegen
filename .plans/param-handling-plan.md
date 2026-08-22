# Parameter Handling Correctness Plan

**Created:** 2026-05-04

## Goal

Close two bug-shaped gaps in parameter handling:

1. **`header` and `cookie` parameters** are silently dropped — `parseOperations` filters only `query` and `path`. Method signatures end up incomplete; consumers can't pass values that the spec requires.
2. **Query array serialization ignores `style` / `explode`.** The current runtime calls `String(value)` and `.set()`, which produces `?ids=1,2,3` regardless of spec — wrong for the OAS default (`form` + `explode=true` → `?ids=1&ids=2&ids=3`) and wrong for non-default styles (`spaceDelimited`, `pipeDelimited`).

Both produce silently-wrong output today.

## Approach

**Header / cookie params** are added to `ParsedOperation`, generated as method arguments alongside path params, and merged into the request's `headers` map at runtime. Cookie values become the `Cookie` header (`name1=val1; name2=val2`).

**Query style/explode** is split between runtime and codegen:

- The **default** case (`style: form`, `explode: true`) is fixed in the runtime: `request()` iterates query entries and appends arrays one item at a time (`?ids=1&ids=2`). This is the OAS default — fixing it correctly removes the silent bug for the most common case.
- **Non-default styles** are pre-serialized at codegen time. The generated method emits explicit `value.map(String).join('|')`-style joins for `spaceDelimited`, `pipeDelimited`, and `form` + `explode: false`. The result is a plain string that flows through the runtime unchanged.

Path and header param arrays already produce correct simple-style output by accident (`String([1,2,3])` → `"1,2,3"`), but tests should pin that behavior so it's deliberate.

`deepObject` query style is out of scope — the rendering rules are quirky (`?filter[name]=foo&filter[age]=30`) and rarely emitted by .NET. Add later if real specs need it.

## Conventions observed

- Arrow functions throughout.
- Imports use `.js` ESM extension.
- New tests use `bun:test`, `createDoc` helper, `defaultConfig` constant.
- Codegen-time errors use the multi-line user-friendly format.

## Phases

### Phase 1: Header & cookie parameters

#### Task 1.1: Parse header and cookie params

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `parseOperations`, no longer filter out `header` / `cookie` parameters. Pass all parameter `in` types through to `ParsedOperation.parameters`. The downstream filters in `generateMethod` already split by `in` — extend them to handle `header` and `cookie` too.
- **Verification:** LSP

#### Task 1.2: Generate header params as method arguments

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `generateMethod`, after path params, before the body, add a section that collects header params: required headers become required args (typed by their schema), optional headers go into a new `headerParams?: { ... }` object argument (parallel to query `params`). Required headers immediately after path params keeps the call shape predictable.
- **Verification:** LSP

#### Task 1.3: Wire header params into request headers

- **Files:** `src/codegen/clients.ts`
- **Intent:** When emitting the `request()` call, build a headers map from the spec-declared header params and pass it via `headers:`. Spec-declared headers merge BEFORE per-request `requestOptions.headers` so user overrides win. Array-valued header params join with `,` (simple style — the only style allowed on headers).
- **Verification:** LSP

#### Task 1.4: Generate cookie params and serialize into Cookie header

- **Files:** `src/codegen/clients.ts`
- **Intent:** Cookie params follow the same arg-shape rules as headers (required required, optional in a `cookieParams?` object). At call site, the codegen builds a `Cookie` string of the form `name1=value1; name2=value2`, with array values joined by `,` per cookie. Empty/undefined cookies are omitted. The resulting string goes into the request's `headers['Cookie']`. Merge order: spec cookies < per-request `headers.Cookie` (if user explicitly overrides).
- **Verification:** LSP

#### Task 1.5: Update JSDoc generation for new params

- **Files:** `src/codegen/clients.ts`
- **Intent:** Add `@param` lines for header and cookie parameters in the method's JSDoc, mirroring the existing `@param` flow for path/body/query.
- **Verification:** LSP

#### Task 1.6: Tests

- **Files:** `tests/codegen/clients.test.ts`
- **Intent:** Cover: required header param, optional header param, header param array (joined with `,`), cookie param scalar, cookie param object with multiple cookies (joined with `; `), JSDoc includes `@param` lines for both, per-request `headers` override wins over spec headers.
- **Verification:** `bun test`

**Phase 1 verification:** `bun run build` and `bun test`.

### Phase 2: Query array serialization (style/explode)

#### Task 2.1: Fix runtime default to OAS form+explode=true behavior

- **Files:** `src/codegen/base.ts`
- **Intent:** In the generated `request()`, replace the current `url.searchParams.set(key, String(value))` block with: skip null/undefined; for arrays, iterate and `append` each non-null item via `String()`; for non-arrays, `set` once with `String(value)`. This matches OAS defaults (`form`, `explode: true`) and remains correct for any pre-serialized string a method passes in (a string flows through `set` unchanged).
- **Verification:** LSP
- **Tests:** `tests/codegen/base.test.ts` — verify the generated `request()` body contains the array-append branch and not the old `set(String(value))` shortcut for arrays.

#### Task 2.2: Codegen-time serialization for non-default styles

- **Files:** `src/codegen/clients.ts`
- **Intent:** In `generateMethod`'s query-param emission, read each parameter's `style` and `explode` (defaulting to `form` and `true` respectively, per OAS). For each combination:
  - `form` + `explode: true` (default) → pass through as-is. No change.
  - `form` + `explode: false` → emit `params['key'] = arr.map(String).join(',')` so the runtime sees a string.
  - `spaceDelimited` → emit `params['key'] = arr.map(String).join(' ')` (space-separated; URL-encoded by URLSearchParams).
  - `pipeDelimited` → emit `params['key'] = arr.map(String).join('|')`.
  - `deepObject` → throw at codegen time: `Query parameter <name> uses deepObject style; OpenCodegen does not support this style yet.` Concrete error pointing at the operation. Out-of-scope marker.
  - Any other unrecognized style → throw at codegen time with the same shape.
- **Verification:** LSP

#### Task 2.3: Tests for query serialization

- **Files:** `tests/codegen/clients.test.ts`, `tests/codegen/base.test.ts`
- **Intent:** Cover: default form+explode=true generates standard `params: { ids }`; form+explode=false emits explicit `.join(',')`; spaceDelimited emits `.join(' ')`; pipeDelimited emits `.join('|')`; deepObject throws at codegen with descriptive error; unknown style throws. Also runtime test (in base.test.ts): generated `request()` produces `?ids=1&ids=2` for an array input under the new default branch.
- **Verification:** `bun test`

**Phase 2 verification:** `bun run build` and `bun test`.

### Phase 3: Pin path & header array behavior with tests

Path arrays currently work by accident (`String([1,2,3])` → `"1,2,3"`, which matches simple style). Lock that in with explicit tests so future refactors don't break it silently. No code changes if behavior is already correct.

#### Task 3.1: Path array test

- **Files:** `tests/codegen/clients.test.ts`
- **Intent:** Add a test: path parameter typed as array → generated path interpolation produces comma-separated. If the test fails, fix the codegen to emit `arr.join(',')` explicitly. If it passes, the behavior is locked in.
- **Verification:** `bun test`

#### Task 3.2: Header array test

- **Files:** `tests/codegen/clients.test.ts`
- **Intent:** Same shape — header parameter typed as array → joined with `,` in the emitted header value. Should be covered by Phase 1's header-array test (Task 1.6); this is a backstop if not.
- **Verification:** `bun test`

**Phase 3 verification:** `bun run build` and `bun test`.

## Out of scope

- **`deepObject` query style** — quirky semantics, rarely emitted by .NET. Codegen throws with a clear error directing users to file an issue if they hit it.
- **Path `matrix` / `label` styles** — exotic, almost never used.
- **Header `Cookie` parameter merging across multiple `cookie` params with the same name** — first wins; not a real-world case.
- **Form `explode=true` for objects in query** (`?filter[name]=foo`) — same family as deepObject; defer.
- **Per-request override of spec-declared header params** — the precedence is: spec headers first, per-request `headers` overrides. Don't add a separate "spec header override" knob.

## Open questions

None — both bugs have clear correct behavior per the OAS spec.
