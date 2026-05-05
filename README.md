# OpenCodegen

Generate typed TypeScript API clients from OpenAPI 3.0 / 3.1 specifications.

## Install

```bash
npm install --save-dev opencodegen
# or
bun add -d opencodegen
```

## Quick start

Create `opencodegen.config.ts` in your project root:

```ts
import { defineConfig } from 'opencodegen';

export default defineConfig({
  source: 'https://api.example.com/openapi.json',
  target: './src/generated',
  codegen: {
    dateType: 'string',
    enumType: 'constObject',
    propertyNameStyle: 'original',
    nullableType: 'null',
  },
});
```

Then run:

```bash
npx opencodegen
```

## Generated output

```
src/generated/
├── base.ts           # BaseClient, ApiConfig, ApiError
├── types.ts          # All interfaces
├── pets-client.ts    # PetsClient extends BaseClient
└── store-client.ts   # StoreClient extends BaseClient
```

Use it:

```ts
import { PetsClient } from './generated/pets-client.js';
import { ApiError } from './generated/base.js';

const client = new PetsClient({
  baseUrl: 'https://api.example.com',
  headers: async () => ({
    Authorization: `Bearer ${await getToken()}`,
  }),
});

try {
  const pet = await client.getPet(123);
} catch (err) {
  if (err instanceof ApiError) {
    console.error(err.status, err.body);
  }
}
```

## Config options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `source` | `string` | required | Path or URL to OpenAPI spec (JSON or YAML) |
| `target` | `string` | required | Output directory |
| `codegen.dateType` | `'string' \| 'Date' \| 'dayjs'` | `'string'` | How to type `format: date`/`date-time` |
| `codegen.enumType` | `'constObject' \| 'union' \| 'enum'` | `'constObject'` | How to generate enums |
| `codegen.propertyNameStyle` | `'original' \| 'camelCase'` | `'original'` | Property naming |
| `codegen.nullableType` | `'null' \| 'undefined'` | `'null'` | How to represent nullable fields |
| `codegen.int64Type` | `'number' \| 'bigint' \| 'string'` | `'number'` | How to type `format: int64` |
| `codegen.clientSuffix` | `'Client' \| 'Api'` | `'Client'` | Suffix on generated class names |

## Features

- OpenAPI 3.0 and 3.1 support (including `$dynamicRef` generics, `prefixItems`, `const`, type-array nullability)
- `allOf` inheritance, `oneOf`/`anyOf` unions, `discriminator` tagged unions
- Multipart / `FormData` uploads, binary (`Blob`) responses
- Async dynamic headers (e.g. token refresh), per-request header overrides, `AbortSignal` cancellation
- Typed error responses (`ApiErrorBody`) and `ApiError` class
- Optional `dayjs` date handling with auto-generated reviver/replacer
- JSDoc comments from OpenAPI descriptions, including `@deprecated`

## License

MIT
