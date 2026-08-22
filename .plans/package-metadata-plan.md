# Package metadata plan — engines & optional peer deps

Two related changes to `package.json` that improve the install-time experience for users.

## 1. `engines` field

### Why

The generated `base.ts` uses native `fetch` (Node 18+) and `URL`/`URLSearchParams` (universal). The CLI itself is bundled and runs on the user's Node. Users on Node 16 will get cryptic runtime errors at first request. Declaring `engines` makes npm/bun warn at install time.

### What

```json
{
  "engines": {
    "node": ">=20"
  }
}
```

### Why `>=20` not `>=18`?

- `>=18` is the lowest version where native `fetch` is non-experimental.
- `>=20` is the lowest current LTS as of 2026.
- Going `>=20` lets you use Node features added in 20 (e.g. `node:test`, `--import` flag, stable `import.meta.dirname`) without juggling version checks.

If you ever discover you need a 20-only feature, raising the floor later is fine — engines is advisory; npm warns but doesn't block.

### Caveat

`engines` is enforced by `npm` (warns) and `pnpm` (configurable strict mode). `bun install` ignores it as of Bun 1.3.x. So this is a documentation/warning feature, not a hard gate. Still worth doing — most consumers use npm or pnpm.

---

## 2. Optional `dayjs` peer dependency

### Why

When a user sets `dateType: 'dayjs'` in their config, OpenCodegen generates `import dayjs from 'dayjs'` and `import type { Dayjs } from 'dayjs'` in `base.ts` and `types.ts`. The user has to install `dayjs` themselves, and there's nothing in the package metadata that signals this.

Right now: silent runtime/import error if they forget. Confusing.

With an optional peer dep: install-time warning if they enabled the feature without installing the dep, no warning if they don't use the feature.

### What

```json
{
  "peerDependencies": {
    "dayjs": "^1.11.0"
  },
  "peerDependenciesMeta": {
    "dayjs": {
      "optional": true
    }
  }
}
```

### Version range justification

`^1.11.0` covers the API surface OpenCodegen actually uses (`dayjs()`, `dayjs.isDayjs()`, `.toISOString()`). Pin lower if you discover users on older versions; widen upward if a 2.x ships. Be conservative — peer deps are hard to relax once tightened.

### Bigger question worth answering before implementing

Should there also be a runtime check in the generated code? Right now if someone configures `dateType: 'dayjs'` and doesn't install dayjs, the generated `import` fails at module load, which happens before any helpful error message. Two options:

- **Status quo + peer dep warning.** npm warns at install. The import error is the runtime signal. Cheap.
- **Generated code conditionally imports dayjs.** Codegen could emit a friendlier error if dayjs is missing. More code, more edge cases, probably not worth it for a feature with one config knob.

Lean status quo — the peer dep warning at install is enough.

---

## Done criteria

- [ ] `engines.node` added to `package.json`
- [ ] `peerDependencies.dayjs` and `peerDependenciesMeta.dayjs.optional` added
- [ ] Manually verify the warning by running `npm install opencodegen` in a fresh project on Node 18 (should warn)
- [ ] Manually verify by running `npm install opencodegen` and configuring dayjs without installing it (should warn)
- [ ] CHANGELOG entry under the next version's `Changed` section
