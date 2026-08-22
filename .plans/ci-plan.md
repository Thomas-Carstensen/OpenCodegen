# CI plan — GitHub Actions

## Goal

Catch the failure modes that "I ran tests locally before publishing" doesn't catch:

- Tests broken on a clean checkout (uncommitted state in working tree)
- Tests that pass on the author's Bun version but break on a pinned LTS version
- Build broken (`bun run build` errors, `tsc --emitDeclarationOnly` errors)
- The bundled CLI binary itself broken (covered by the smoke test — see `smoke-test-plan.md`)

## Scope

One workflow file: `.github/workflows/ci.yml`. Runs on push to `main` and on every PR.

## Sketch

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: 1.3.9   # pin to current Bun, bump deliberately
      - run: bun install --frozen-lockfile
      - run: bun test
      - run: bun run typecheck
      - run: bun run build
      # Smoke test step: see smoke-test-plan.md once that's wired
```

## Decisions to make before merging

- **Bun version pinning vs latest.** Pinning is more reproducible but you'll have to remember to bump it. `latest` floats; you find out about Bun regressions on the next push instead of when you choose to upgrade. Lean toward pinning — bumps become deliberate.
- **Should CI also build on Windows?** OpenCodegen is dev-tooling, not a runtime library. Most users will run it on whatever their dev box is. Your own dev box is Windows. Adding `runs-on: [ubuntu-latest, windows-latest]` doubles minutes for marginal gain. Skip until a Windows-specific bug is reported.
- **Node version testing.** Until the package declares `"engines"` (see `package-metadata-plan.md`), there's nothing to test against. Once engines is set to `>=20`, optionally add a job that installs the published-shape package on the lowest declared Node version and imports `defineConfig`. Low priority.
- **Caching.** `setup-bun` caches `~/.bun/install/cache` automatically when `bun.lockb` is present. No extra config needed.

## What NOT to add

- Coverage reporting. The current test count is high enough that a coverage drop or rise tells you nothing actionable. Wait until you have a reason.
- Linting step. Project doesn't have ESLint set up; `tsc --noEmit` (`bun run typecheck`) catches the type errors that matter. Adding ESLint is a separate decision, not a CI scope item.
- Branch protection requiring CI green. Add this only when you have collaborators. As a solo author, it's friction.

## Done criteria

- [ ] `.github/workflows/ci.yml` committed
- [ ] First push to `main` shows green check
- [ ] First PR (test it with a no-op PR if needed) shows the check on the diff page
