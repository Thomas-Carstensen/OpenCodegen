# .NET example repo plan

You have working schema transformers in the consumer's API that bridge `Microsoft.AspNetCore.OpenApi` to OpenCodegen's expectations. Other teams using OpenCodegen with .NET 9+ will hit the same gaps and need the same transformers. Share them.

## Decision before scoping: repo or NuGet package?

Two ways to share, very different commitment levels.

### Option A — example repo (recommended for now)

A standalone GitHub repo: minimal ASP.NET Core API + the transformers as `.cs` files in `Utils/`. Consumers clone or copy-paste what they need.

**Pros:**
- Low commitment. No semver, no NuGet publishing, no breaking-change discipline.
- Every team needs to tweak transformers for their conventions anyway (their DTO naming, their nullability flavor, their auth scheme). A reference is more honest than a black-box library.
- Easier to keep current — when OpenCodegen's wire format changes, update one file in the repo.

**Cons:**
- Drift risk. If you update a transformer in the consumer's API and forget to mirror it in the example repo, the example becomes a lie.
- Consumers carry copies. When OpenCodegen ships a breaking change, every downstream copy silently breaks until someone notices.

### Option B — NuGet package

`OpenCodegen.AspNetCore` (or similar). Each transformer is a class, registered via a single extension method (`AddOpenCodegenTransformers()`).

**Pros:**
- Single source of truth. Bug fixes propagate via package updates.
- Consumers get install-time version warnings.

**Cons:**
- Versioning discipline. Every change is now a release.
- Transformers that need configuration (e.g. opting out of the unified-DTO breakage in `NonNullableRequiredSchemaTransformer`) need configuration APIs, not just `.cs` files to edit.
- More surface to maintain on a project that doesn't have other consumers yet.

### Recommendation

Start with **Option A**. If a real second consumer adopts OpenCodegen + the transformers and asks for a NuGet package, then promote. Don't pre-build the package because it might be needed.

The rest of this plan assumes Option A.

---

## Repo layout

Suggested name: `opencodegen-dotnet-example` or `opencodegen-aspnetcore-example`.

```
opencodegen-dotnet-example/
├── README.md                     # the most important file in the repo
├── LICENSE                       # MIT, matching OpenCodegen
├── ExampleApi/
│   ├── ExampleApi.csproj         # net9.0, Microsoft.AspNetCore.OpenApi
│   ├── Program.cs                # minimal API setup, all endpoints inline
│   ├── Dtos/
│   │   ├── PetDto.cs
│   │   ├── OrderDto.cs           # exercises required fields, NRT, nullable Guid
│   │   └── PetTypeEnum.cs        # exercises x-enum-varnames
│   ├── Transformers/
│   │   ├── EnumVarnamesSchemaTransformer.cs
│   │   ├── NumericTypeCollapseSchemaTransformer.cs
│   │   ├── NonNullableRequiredSchemaTransformer.cs
│   │   ├── GenericDynamicRefSchemaTagger.cs
│   │   └── GenericDynamicRefDocumentTransformer.cs
│   └── Extensions/
│       └── OpenApiExtensions.cs  # AddOpenCodegenCompatibleOpenApi() helper
├── consumer/
│   ├── opencodegen.config.ts     # points at ../ExampleApi/swagger.json
│   ├── package.json              # devDependency on opencodegen
│   └── generated/                # checked-in generated output (proof of concept)
└── docs/
    ├── transformers.md           # one section per transformer: what it fixes, why
    └── wire-format-decisions.md  # the integer-vs-string-enum kind of decisions
```

The `consumer/` directory closes the loop — visitors can see input (C# DTO) → swagger.json → generated TS in one repo. Shows the pipeline working end-to-end.

## What each transformer's section in `docs/transformers.md` should cover

For each, ~one screen of markdown:

- **The gap it fixes** — what does Microsoft.AspNetCore.OpenApi emit, what's wrong with it for OpenCodegen consumers, what does the transformer make it look like instead.
- **The wire-format implication** — what does the API actually send/receive after this transformer runs (if anything changes; most don't).
- **When you can skip it** — e.g. if you don't have generic types, you don't need `GenericDynamicRefSchemaTagger`. Make it modular.
- **Configuration knobs** (if any) — most have none today; flag where future configurability would land.
- **Caveats** — e.g. `NonNullableRequiredSchemaTransformer` and the unified-DTO breakage budget.

The goal: a reader can pick exactly the transformers they need without reading source.

## What the README should cover, in order

1. **What this repo is.** "An example .NET 9 API + transformers that make Microsoft.AspNetCore.OpenApi emit specs that OpenCodegen handles cleanly." One paragraph.
2. **Why you'd want this.** Three bullets — recover NSwag-shaped enums, recover NSwag-shaped required arrays, expose generics via `$dynamicRef`.
3. **Quick start.** `git clone`, `dotnet run`, `bun run generate` in the consumer dir, see TS output.
4. **The transformer table.** One row per transformer, "fixes" / "skip if" columns, link to `docs/transformers.md` for details.
5. **Compatibility.** Pin .NET 9.x and Microsoft.AspNetCore.OpenApi 10.x; note that earlier versions have different schema-emitter behavior.
6. **Pointer to OpenCodegen** with version compatibility (e.g. "tested with OpenCodegen 0.3.x").

Don't pad it. README should be readable in two minutes.

## Sync discipline

The transformers in this repo will drift from the originals in the consumer's API unless you commit to one of:

- **Source-of-truth in the example repo, the consumer's API pulls from there.** Cleanest but requires turning the consumer's API into a user of an external dep (NuGet, submodule, copy-paste discipline).
- **Source-of-truth in the consumer's API, example repo lags.** Manual sync. Add a `SYNC.md` listing the canonical source path and a checklist for "after editing the transformer in the consumer's API, also update here." Honest about the lag.
- **Diverge intentionally.** Example repo has the "clean / minimal / annotated" version; the consumer's API has the production version with company-specific tweaks. Both are reference-quality.

I'd lean #2 — the consumer's API is real production code, the example is a teaching mirror. Drift is OK if the example is annotated as "snapshot of the version that worked at OpenCodegen 0.3.0; check the consumer's API for the latest production iteration."

This is a real maintenance question, not a one-time setup. Decide before publishing.

## Stability questions worth answering before publishing

- **Is `NonNullableRequiredSchemaTransformer` stable?** It just landed, the unified-DTO breakage is unverified, and the consumer-side impact hasn't shipped. If it gets revised significantly in the next month, an example repo with it embedded sends mixed signals. Either delay publishing the example or ship without that transformer initially.
- **Is the OpenCodegen `x-enum-varnames` contract genuinely stable?** Yes — documented in CLAUDE.md and the CHANGELOG, paired with the backend transformer name. Safe.
- **Is `$dynamicRef` for generics stable?** It works, but it's an OAS 3.1 feature with thin tooling support outside OpenCodegen. Document this as "experimental in the broader ecosystem, supported here."

If you're not confident on stability for a given transformer, leave it out of the v1 of the example repo and add it later. A small example with three solid transformers beats a big one with five flaky ones.

## Things to NOT include in v1

- A NuGet `.csproj` for the transformers as a library. Decide later (see Option B).
- Multiple example APIs (REST, gRPC-bridged, etc.). One canonical example beats three half-finished ones.
- CI for the example repo. The transformers are exercised by the consumer's own pipeline; a separate CI here is duplication.
- An issue template / contributing guide. Add when external interest exists.

## Done criteria

- [ ] Repo created on GitHub (public)
- [ ] `ExampleApi/` builds and runs
- [ ] `dotnet run` produces a `swagger.json` that the consumer can codegen against
- [ ] `consumer/generated/*.ts` is checked in and matches what `bun run generate` produces locally
- [ ] All transformers documented in `docs/transformers.md`
- [ ] README covers the six items listed above
- [ ] OpenCodegen README links to it under a new "Backend integration examples" subsection
- [ ] Sync discipline picked and written into `SYNC.md`
