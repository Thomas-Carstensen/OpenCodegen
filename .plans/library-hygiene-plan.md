# Library hygiene plan

Captured from a senior-mode review on 2026-05-05 of what's missing for a library at OpenCodegen's current stage (0.x, solo author, integration tested via `bun link` to one consumer repo).

The principle driving the prioritization: **don't add scaffolding for problems you don't have yet.** Most "good library hygiene" checklists exist for libraries with contributors, support burden, and adoption risk — none of which apply here yet. The items below are filtered for actual leverage at the current scale.

---

## Priority 1 — do these soon

These three close real failure modes that aren't covered today. Each has its own plan file with concrete steps.

| Item | Plan | Why it matters now |
|---|---|---|
| CI on push & PR | [`ci-plan.md`](./ci-plan.md) | You're shipping releases based on "I ran tests locally." Catches the day you forget. |
| `engines` field + optional dayjs peer dep | [`package-metadata-plan.md`](./package-metadata-plan.md) | Users on the wrong Node version get cryptic runtime errors instead of an install-time warning. |
| Integration smoke test of the bundled CLI | [`smoke-test-plan.md`](./smoke-test-plan.md) | Unit tests don't exercise `dist/cli/index.js`. Bundle breakages are invisible until first user runs it. |

---

## Priority 2 — worth doing once a real user surfaces friction

These are useful but don't pay back until you have inbound questions or contributors.

### .NET / ASP.NET Core example repo

Captured in [`dotnet-example-repo-plan.md`](./dotnet-example-repo-plan.md). The transformers from the consumer's API (`EnumVarnamesSchemaTransformer`, `NonNullableRequiredSchemaTransformer`, `NumericTypeCollapseSchemaTransformer`, `GenericDynamicRefSchemaTagger`, `GenericDynamicRefDocumentTransformer`) are reusable for any team using `Microsoft.AspNetCore.OpenApi` with OpenCodegen — package them as a reference repo so others don't reinvent.

Lean **example repo over NuGet package** at this stage; promote to a package only when a real second consumer asks for one. Sync discipline between the consumer's API and the example is the open question to settle before publishing.

### Limitations / known issues page

Add a `## Limitations` section to the README listing the things that throw or behave specially:

- External file `$ref` and URL `$ref` — currently throws a clear error
- Swagger 2.0 — detected and rejected with a hint
- Query param `style: deepObject` — rejected at codegen with a descriptive error
- Multipart with nested objects — rejected at codegen
- Unified read/write DTOs after the upstream `NonNullableRequiredSchemaTransformer` lands — server-generated fields like `id` will demand presence on create requests; documented as a "fix on the C# side" caveat

Keep it factual, no apologies. The point is to short-circuit "why doesn't this work" investigations.

### Per-release migration notes in CHANGELOG

Each `Changed` entry that affects generated output should get a `**Migration:**` paragraph immediately under it. Example for the 0.3.0 entry:

> **Changed** — Optional + nullable + `nullableType: 'undefined'` no longer emits redundant `| undefined`.
>
> **Migration:** if you wrote `if (x.foo === undefined)` checks against generated types, they continue to work — `?:` still implies `undefined`. If you typed function signatures with the explicit `string | undefined`, narrow them to `string | undefined` in your own code or change to `string` (optional behaves the same).

Don't retrofit older entries. Apply going forward.

### Optional peer dep on `dayjs`

Already covered in `package-metadata-plan.md`. Captured here for completeness.

---

## Priority 3 — actively de-prioritize until needed

I'd specifically NOT add these now. Each is a maintenance tax with no current return.

| Item | Why skip |
|---|---|
| `CONTRIBUTING.md` | No external contributors yet. Adding it implies a contribution process that doesn't exist. |
| Issue templates | Same — implies an issue triage flow that isn't real. |
| `SECURITY.md` | Pre-1.0 hobby project, no security surface beyond "it generates code from a spec." Add when 1.0 ships or a real concern emerges. |
| Code of Conduct | Solo project. |
| `examples/` directory in the repo | The `open-code-test` sibling repo already covers this for the author. Public examples only matter once external users exist. |
| TypeDoc / generated API reference | Public API is `defineConfig` + a config interface. The README config table is sufficient. Maintaining a generated API doc is more work than it saves. |
| Multiple example OpenAPI specs in `tests/fixtures/` for showcasing | Current test fixtures are unit-test scoped and that's right. Don't conflate documentation with tests. |

If a real user files an issue that one of these would have prevented, revisit. Don't add prophylactically.

---

## Tracking

Mark items below as you do them so future-you knows the state.

- [ ] CI workflow added (`.github/workflows/ci.yml`)
- [x] `engines` field in `package.json` (Node `>=20.0.0`)
- [x] Optional `dayjs` peer dep declared (`^1.11.0`, optional)
- [ ] Smoke test job in CI (smoke test exists at `tests/smoke/cli.test.ts`; no CI yet)
- [x] Limitations section in README
- [ ] Migration note format adopted in CHANGELOG (going forward, not retroactively)
- [ ] .NET example repo published (see `dotnet-example-repo-plan.md`)
