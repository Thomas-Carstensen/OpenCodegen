# `.context/`

Shared, in-flight context for AI-assisted development: design specs, implementation plans, and mockups, organized per work item. This is where the `dev-workflow` skills (brainstorming → planning → implementing → reviewing) read and write their artifacts.

Unlike `docs/` (durable, curated, human-authored knowledge) and `.local/` (private, machine-local, never committed), `.context/` is **working context** — it travels with the branch so anyone (human or agent) picking up the work can see the design intent and plan behind it.

## Structure

One folder per work item, keyed by a kebab-case **feature slug**:

```
.context/
  <feature-slug>/
    specs/     design specs        — e.g. <topic>-design.md
    plans/     implementation plans — e.g. <topic>-plan.md
    mockups/   UI images/screenshots — e.g. page.png, empty-state.png
  README.md    (this file)
```

- **`<feature-slug>`** — a short kebab-case name for the work item (e.g. `user-invites`, `f1-8-diagram-rework`). One folder per feature/work item; reuse the existing folder for follow-up work on the same item rather than creating a new one.
- **`specs/`** — design specs produced by the `brainstorming` skill. The agreed shape of the feature: decisions, structure, edge cases.
- **`plans/`** — phased, sliced implementation plans produced by the `planning` skill from a spec. Consumed by the `implementing` skill.
- **`mockups/`** — UI images, screenshots, or other visual artifacts pasted into a conversation or referenced from disk. The image is the source of truth for visual fidelity; specs and plans link to these paths rather than re-describing them in prose.

## Conventions

- Resolve the feature folder before writing: if the work belongs to an existing `<feature-slug>/`, write into it; otherwise create a new slug. If it's ambiguous which feature the work belongs to, ask.
- Keep artifacts small and current. A spec is the design at decision time; a plan is the route to building it. Durable knowledge that outlives the work item belongs in `docs/`, not here.
