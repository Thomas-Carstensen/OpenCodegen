# File Split Refactor Plan

**Created:** 2026-05-04

## Goal

Split `src/codegen/clients.ts` (1060 lines) and `src/codegen/types.ts` (891 lines) into smaller files organised by concern. Pure mechanical refactor — no behavioural changes. All 279 tests must still pass.

## Approach

Create `src/codegen/clients/` and `src/codegen/types/` directories with split files. Keep `src/codegen/clients.ts` and `src/codegen/types.ts` as thin re-export barrels so test imports don't change.

## Public API constraint

These exports MUST remain reachable via `import {...} from './clients.js'` and `import {...} from './types.js'` (i.e. `src/codegen/clients.ts` and `src/codegen/types.ts` must re-export them):

From `clients.ts`: `generateClients`, `collectErrorTypes`
From `types.ts`: `generateTypes`, `generateInterface`, `generateEnum`, `toCamelCase`, `toPascalCase`, `formatPropertyName`, `formatJsDoc`, `schemaToTypeString`, `GenerationContext` (the type)

## Splits

### clients.ts → src/codegen/clients/

| File | Move into it |
|---|---|
| `operations.ts` | `ParsedOperation` interface, `parseOperations`, `groupOperationsByTag`, `lastPathSegmentToMethodName`, `HTTP_METHODS`, `HttpMethod`, `toSafeVarName` |
| `type-resolution.ts` | `getTypeFromSchema`, `resolveInstantiation`, `extractImportedTypes`, `splitTopLevelCommas` |
| `multipart.ts` | `getMultipartBodyType` and any private helpers it owns |
| `params.ts` | `getQueryArrayJoin`, the param-formatting helpers extracted earlier (`requiredParamValueExpr`, `optionalParamValueExpr`), `generateParamsType` |
| `method.ts` | `generateMethod`, `REQUEST_OPTIONS_TYPE` |
| `index.ts` | Orchestration: `generateClients`, `generateClientClass`, `collectErrorTypes`, `getResponseType`, `getRequestBodyType`, `getErrorResponseType`, `isErrorCode`, content-type constants, `getRequestBodyType` helper |

`src/codegen/clients.ts` becomes:
```ts
export {generateClients, collectErrorTypes} from './clients/index.js';
```

### types.ts → src/codegen/types/

| File | Move into it |
|---|---|
| `identifiers.ts` | `toCamelCase`, `toPascalCase`, `isValidIdentifier`, `formatPropertyName`, `formatJsDoc`, `enumValueToKey`, `formatEnumValue` |
| `enums.ts` | `generateEnum`, `generateConstObjectEnum`, `generateUnionEnum`, `generateTsEnum`, `InlineEnum` |
| `discriminator.ts` | `DiscriminatorLiteral`, `collectDiscriminatorLiterals` |
| `schema.ts` | `schemaToTypeString`, `handleAllOf`, `handleUnionType`, `handleObjectType`, `getAdditionalPropertiesType`, `resolveInstantiation` (the types.ts one), `DynamicSchema` private interface |
| `index.ts` | Orchestration + interface-level: `GenerationContext`, `generateTypes`, `generateInterface`, `generateAllOfInterface`, `generateGenericTemplate`, `generateProperty`, `generateProperties`, `generatePropertiesInline`, `PropertyOptions` |

`src/codegen/types.ts` becomes:
```ts
export {generateTypes, generateInterface, schemaToTypeString} from './types/index.js';
export {generateEnum} from './types/enums.js';
export {toCamelCase, toPascalCase, formatPropertyName, formatJsDoc} from './types/identifiers.js';
export type {GenerationContext} from './types/index.js';
```

## Constraints

- **No behavioural change.** Output of `generateCode` for any input must be byte-identical before and after.
- **All 279 tests pass at the end.**
- **No new dependencies.**
- Imports between split files use `.js` ESM extensions, matching the rest of the codebase.
- `GenerationContext` interface stays exactly as it is (don't refactor its shape).
- Don't delete or rename functions — just move them.
- Don't change function signatures, parameter names, or implementations.

## Verification

After the refactor:
1. `bun run build` clean
2. `bun test` shows 279 passing
3. Generate against `scratch/inline-binding-spec.json` and a real consumer spec. Diff against the pre-refactor output (saved at `scratch/consumer-output/` and `/tmp/oc-inline-test/`) — must be byte-identical (modulo prettier normalisation).
