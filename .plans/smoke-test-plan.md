# Smoke test plan — exercise the bundled CLI end-to-end

## Why

The 300+ unit tests in `tests/` import from `src/` directly. They're fast, focused, and high-coverage — but they don't catch:

- `bun build src/cli/index.ts` accidentally tree-shaking a runtime-required dependency
- `tsc --emitDeclarationOnly` emitting `.d.ts` files that don't match the bundled `.js`
- Path resolution differences between `src/` (Bun resolves `.ts`) and `dist/` (Node resolves `.js`)
- Permission issues on the CLI binary's shebang line
- The `bin` mapping in `package.json` pointing at the wrong path post-build

Today these are caught by manually running `bun link` against `open-code-test` and re-running `bun run generate` after every release. That works but it's:
- Forgetable
- Specific to one consumer (the test repo)
- Doesn't run in CI

A smoke test removes both holes.

## Shape

A separate test script, not part of `bun test`:

- Lives at `tests/smoke/`. Uses a tiny, hand-written OpenAPI spec and a config file.
- Runs the actual built CLI: `node dist/cli/index.js --config tests/smoke/opencodegen.config.ts`.
- Compares the generated output against checked-in golden files: `tests/smoke/expected/types.ts`, `base.ts`, `pets-client.ts`.
- Exits non-zero if any diff.

`bun test` stays for unit tests; the smoke test runs as a separate `bun run smoke` script after `bun run build`.

## Why a golden-file diff vs. assertions

Assertions ("output contains `export interface Pet`") are easier to write but miss the things smoke tests are for: subtle whitespace, ordering, import drift, prettier output changes. A diff against a golden file catches all of it. The cost is that intentional output changes require updating the golden files, which is fine — that's the signal.

## Spec content

Keep the smoke spec small but covering the features users actually exercise:

- One schema with a mix of optional/required, nullable, and `$ref`
- One enum (with `x-enum-varnames` to exercise the 0.3.0 path)
- One client tag with: a GET (path param), a POST (request body), a DELETE (path param + 204 response)
- One typed error response (4xx schema) to exercise `ApiErrorBody`

Skip multipart, generics, dayjs, $dynamicRef — those have unit-test coverage. Smoke is for "the basic happy path produces a syntactically-valid, prettier-formatted file."

## Skeleton

```
tests/smoke/
├── api.json                    # tiny OpenAPI 3.1 spec (~40 schemas/operations max)
├── opencodegen.config.ts       # source: ./api.json, target: ./out
├── expected/
│   ├── types.ts                # golden output
│   ├── base.ts                 # golden output
│   └── pets-client.ts          # golden output
└── run.ts                      # the smoke runner
```

`run.ts` does:
1. Delete `tests/smoke/out/` if it exists.
2. Spawn `node dist/cli/index.js --config tests/smoke/opencodegen.config.ts`.
3. For each file in `expected/`, read both, compare. Print first diff and exit 1 on mismatch.
4. Provide a `--update` flag that copies `out/` to `expected/` for intentional updates (gated behind a flag so it's never accidental).

`package.json` script:
```json
"smoke": "bun run build && bun tests/smoke/run.ts"
```

CI step (slot into `ci-plan.md`'s workflow):
```yaml
- run: bun run smoke
```

## Maintenance discipline

The golden files WILL drift as you change codegen output. The discipline:

1. When a unit test changes assert output, expect the golden to drift.
2. Run `bun run smoke -- --update` deliberately, inspect the diff, commit it as part of the same PR.
3. Never blanket-update goldens without reading the diff. The whole point is to surface drift.

## Things worth deciding before writing it

- **One spec or several?** Argument for several: each could exercise a subset (basic, with-auth-config, with-error-types). Argument for one: smaller surface, easier to maintain. Lean **one spec** until coverage gaps are real.
- **Test against installed npm package or against `dist/`?** Against `dist/` is faster and CI-friendly. Against the published artifact (via `npm pack` + install) is more realistic but slower. Lean **against `dist/`** — the publish process itself can be smoke-tested separately and rarely.
- **Where does prettier config come from?** The smoke test should pin a `.prettierrc` in `tests/smoke/` so the goldens don't drift if the project's root prettier config changes. Otherwise the goldens become coupled to the wrong file.

## Done criteria

- [ ] `tests/smoke/api.json` written (small, covers the listed surface)
- [ ] `tests/smoke/opencodegen.config.ts` written
- [ ] `tests/smoke/run.ts` runner with `--update` flag
- [ ] `tests/smoke/.prettierrc` pinned
- [ ] Initial golden files committed
- [ ] `bun run smoke` script in `package.json`
- [ ] Wired into `.github/workflows/ci.yml` after `bun run build`
- [ ] One deliberate codegen change verified to fail the smoke test (proves it's actually checking)
