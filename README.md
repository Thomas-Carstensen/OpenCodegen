# OpenCodegen

Generate typed API clients — TypeScript or C# — from OpenAPI 3.0 / 3.1 specifications.

OpenCodegen is **opinionated**. Each target language has a single fixed output shape and a small, closed set of config knobs — not a template engine. If you need a different layout (Axios, hooks, alternate enum styles, split request/response types, a `.csproj` emitted for you), this isn't the tool.

This README covers the TypeScript target first (the original, larger feature set), then the [C# target](#c-target) as its own section.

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

Run `npx opencodegen --help` for flag details (custom config path, verbose output).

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

const client = new PetsClient({ baseUrl: 'https://api.example.com' });

try {
  const pet = await client.getPet(123);
} catch (err) {
  if (err instanceof ApiError) {
    // err.body is typed as ApiErrorBody — the union of declared 4xx/5xx response schemas
    console.error(err.status, err.body?.message);
  }
}
```

## Authentication

`BaseClient` accepts a `headers` option that's resolved on every request. It can be a static object, a sync function, or an async function — pick whichever fits your token source.

### Static — API key or pre-issued bearer

```ts
const client = new PetsClient({
  baseUrl: 'https://api.example.com',
  headers: { Authorization: `Bearer ${API_TOKEN}` },
});
```

### Dynamic — sync

For tokens you can read synchronously (env var, in-memory store, redux selector):

```ts
const client = new PetsClient({
  baseUrl: 'https://api.example.com',
  headers: () => ({
    Authorization: `Bearer ${tokenStore.current()}`,
  }),
});
```

### Dynamic — async (MSAL, Auth0, refresh flows)

The function runs on every request. Rely on your auth library's own token cache so you're not hitting the network each call:

```ts
const client = new PetsClient({
  baseUrl: 'https://api.example.com',
  headers: async () => {
    // acquireTokenSilent caches internally and only refreshes near expiry
    const result = await msalInstance.acquireTokenSilent({ scopes });
    return { Authorization: `Bearer ${result.accessToken}` };
  },
});
```

### Per-request overrides

Every generated method accepts a final `requestOptions` argument. Per-request headers are merged on top of config headers (last-write-wins), so you can override or add headers for a single call without rebuilding the client:

```ts
await client.getPet(123, {
  headers: { 'X-Correlation-ID': crypto.randomUUID() },
});
```

### Cancellation

The same `requestOptions` shape carries an `AbortSignal`:

```ts
const ctrl = new AbortController();
const promise = client.listPets({ signal: ctrl.signal });
ctrl.abort(); // rejects `promise` with an AbortError
```

### Sharing config across clients

The `ApiConfig` object is just a plain object — build it once and pass the same reference to every client. The auth library's token cache stays shared, so a refresh triggered by `PetsClient` is reused by `StoreClient`:

```ts
// src/api.ts
import { type ApiConfig } from './generated/base.js';
import { PetsClient } from './generated/pets-client.js';
import { StoreClient } from './generated/store-client.js';

export const apiConfig: ApiConfig = {
  baseUrl: 'https://api.example.com',
  headers: async () => {
    const result = await msalInstance.acquireTokenSilent({ scopes });
    return { Authorization: `Bearer ${result.accessToken}` };
  },
};

export const pets = new PetsClient(apiConfig);
export const store = new StoreClient(apiConfig);
```

Mutating the shared config later (e.g. swapping `baseUrl` for a different environment) is reflected by every client on its next request, since each client reads from `this.config` per call.

## Method signatures

Generated methods follow a fixed argument order so the call site stays predictable:

```ts
client.<operationId>(
  ...pathParams,            // required, positional, in path order
  ...requiredHeaderParams,  // required headers/cookies, positional
  body,                     // if the operation has a request body
  params,                   // optional object — query parameters
  headerParams,             // optional object — optional headers
  cookieParams,             // optional object — optional cookies
  requestOptions,           // optional — { headers?, signal? }
);
```

Example for `PUT /pets/{id}` with a body, an optional `?expand=` query, and a required `X-Tenant-Id` header:

```ts
const pet = await client.updatePet(
  123,                                    // path param
  'tenant-a',                             // required X-Tenant-Id header
  { name: 'Rex', tag: 'dog' },            // body
  { expand: 'owner' },                    // optional query params
  undefined,                              // no optional headers
  undefined,                              // no optional cookies
  { signal: ctrl.signal },                // requestOptions
);
```

## Dates

With `dateType: 'string'` (the default) dates stay ISO strings in both directions and the generated client contains no date handling.

With `dateType: 'Date'` or `'dayjs'` the client converts dates for you, exactly where the schema says a value is a date:

- **Responses.** Every field declared `format: date-time` or `format: date` arrives as a `Date` (or `Dayjs`), including through `$ref`s, arrays, dictionaries, `allOf`, discriminated unions and generic types such as `PagedResult<AuditEntry>`. A plain string field stays a string even when its content looks like a date, and `null` stays `null`. An error body is converted too when all of the operation's error responses share one schema.
- **Request bodies.** `date-time` values are written by their own `toJSON` as ISO timestamps. `date` values are written as `YYYY-MM-DD`. The client converts a copy, so the object you pass in is never modified.
- **Parameters.** Date values in the path, query, headers and cookies are sent as ISO strings (`toISOString()` for `date-time`, `YYYY-MM-DD` for `date`), including inside the optional parameter objects and in arrays.

A `date` is a calendar day in your local time zone. `"2026-11-26"` is read as local midnight of the 26th, and written back from the local year, month and day, so it shows the same day on every machine and round-trips unchanged. A `date-time` is an instant and is read with `new Date(value)` or `dayjs(value)`.

The schemas' date positions are written to a generated `dates.ts` next to `base.ts`. Generation stops with an error naming the schema when a date sits somewhere the client cannot convert it reliably, such as a `prefixItems` tuple or a `oneOf` without a discriminator. Add a discriminator, or use `dateType: 'string'` for such a spec.

The `reviver` and `replacer` options on `ApiConfig` stay available for your own transformations. They work on wire values: the reviver runs while the response is parsed, before dates are converted, and the replacer runs while the body is serialized, after dates have become strings.

```ts
const client = new EventsClient({
  baseUrl: 'https://api.example.com',
  reviver: (key, value) => (key === 'amount' && typeof value === 'string' ? Number(value) : value),
});
```

## Config options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `source` | `string` | required | Path or URL to OpenAPI spec (JSON or YAML) |
| `target` | `string` | required | Output directory |
| `codegen.dateType` | `'string' \| 'Date' \| 'dayjs'` | `'string'` | How to type and convert `format: date`/`date-time` (see [Dates](#dates)) |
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
- Optional schema-aware `Date` or `dayjs` conversion of response, request and parameter dates (see [Dates](#dates))
- JSDoc comments from OpenAPI descriptions, including `@deprecated`

## Working with .NET specs

**Method names from `operationId`.** Methods are named after the spec's `operationId`. When it's absent (common in NSwag / `Microsoft.AspNetCore.OpenApi` output), the name falls back to the last non-template path segment, camelCased — `/api/Dalux/GetMeters` becomes `getMeters`.

**Integer enum names (`x-enum-varnames`).** OpenCodegen uses the [`x-enum-varnames`](https://github.com/OpenAPITools/openapi-generator/blob/master/docs/templating.md#enum) extension to name integer enum members. Without it, members fall back to synthetic `_0`, `_1`, ... names.

```jsonc
{
  "Status": {
    "type": "integer",
    "enum": [0, 1, 2],
    "x-enum-varnames": ["Pending", "Active", "Archived"]
  }
}
```

→

```ts
export const Status = { Pending: 0, Active: 1, Archived: 2 } as const;
export type Status = typeof Status[keyof typeof Status];
```

`Microsoft.AspNetCore.OpenApi` doesn't emit `x-enum-varnames` out of the box — add a schema transformer that writes the C# enum member names into the extension before the document is serialized. NSwag's `x-enumNames` is **not** supported; pick a transformer that emits the OpenAPI Generator convention so the two ends agree.

## Limitations

These cases are detected and rejected with a descriptive error rather than silently producing wrong output:

- **External file `$ref`** — only internal `#/components/...` references are resolved. Inline external schemas or pre-merge them.
- **URL `$ref`** — same; inline the referenced schema.
- **Swagger 2.0** — detected and rejected with a hint to convert via [`swagger2openapi`](https://github.com/Mermade/oas-kit). OpenAPI 3.0+ only.
- **Query parameter `style: deepObject`** — not supported. Other styles (`form`, `spaceDelimited`, `pipeDelimited`) work.
- **Multipart request bodies with nested objects** — `FormData` can't represent nested objects; flatten the schema or send `application/json` instead. Top-level scalars, `Blob`, and arrays of those are fine.

These are deliberate scope cuts at this stage — file an issue if one is blocking real work.

**`readOnly` / `writeOnly` are currently treated as informational only.** The same generated type is used for both request and response bodies, so server-generated fields like `id` or `createdAt` (commonly marked `readOnly`) appear on request types as well. Pass them as `undefined` on create requests, or use `Omit<T, 'id'>` at the call site.

## C# target

Set `language: 'csharp'` to generate a C# client instead of TypeScript. It's a separate, smaller output shape with its own config surface — everything above this section (method signatures, auth headers, `requestOptions`, `ApiConfig`) is TypeScript-only and doesn't apply here.

### Quick start

```ts
import { defineConfig } from 'opencodegen';

export default defineConfig({
  source: 'https://api.example.com/openapi.json',
  target: './Generated',
  language: 'csharp',
  codegen: {
    namespace: 'Contoso.Api.Client',
  },
});
```

```bash
npx opencodegen
```

### The net8.0 / System.Text.Json / BCL-only contract

Generated code targets **net8.0 (C# 12)** with nullable reference types enabled, serializes with **`System.Text.Json`**, and depends on **nothing beyond the BCL** — no NuGet package is required to compile or run it. OpenCodegen does not emit a `.csproj`; drop the generated files into your own project (any project that targets net8.0 or later will do).

### Generated output

```
Generated/
├── Types.cs          # every DTO, enum, enum JSON converter, and generic template
├── BaseClient.cs      # BaseClient, ApiException / ApiException<TError>, FileResponse
├── PetsClient.cs       # PetsClient : BaseClient
└── StoreClient.cs       # StoreClient : BaseClient
```

### Using the generated client

There is no `baseUrl` constructor parameter. The generated `BaseClient` takes an `HttpClient` you own — set `HttpClient.BaseAddress` yourself, per the standard .NET typed-client pattern:

```csharp
using var http = new HttpClient { BaseAddress = new Uri("https://api.example.com") };
var pets = new PetsClient(http);

try
{
    var pet = await pets.GetPetAsync(123);
}
catch (ApiException<ApiError> ex)
{
    // ex.Body is typed when every declared 4xx/5xx/default response shares one schema
    Console.WriteLine($"{ex.StatusCode}: {ex.Body?.Message}");
}
catch (ApiException ex)
{
    // mixed error schemas land here instead — ex.ReadBodyAs<T>() for a best-effort parse
    Console.WriteLine($"{ex.StatusCode}: {ex.ResponseBody}");
}
```

#### With `IHttpClientFactory` (recommended for real apps)

Register each generated client as a typed client in `Program.cs` — this is what the constructor shape (`HttpClient` in, no `baseUrl`) is designed for:

```csharp
builder.Services.AddHttpClient<PetsClient>(client =>
{
    client.BaseAddress = new Uri("https://api.example.com");
});

builder.Services.AddHttpClient<StoreClient>(client =>
{
    client.BaseAddress = new Uri("https://api.example.com");
});
```

Then inject `PetsClient`/`StoreClient` directly wherever you need them. Auth, retries, and header injection are `DelegatingHandler`s wired onto the same typed-client registration (`.AddHttpMessageHandler<...>()`) — the generated client deliberately doesn't reinvent that seam.

#### Binary responses

An operation with a binary response (`image/*`, `application/pdf`, `application/octet-stream`, ...) returns `FileResponse` — dispose it once you're done reading `Stream`:

```csharp
using var photo = await pets.DownloadPetPhotoAsync(123);
await using var file = File.Create("photo.jpg");
await photo.Stream.CopyToAsync(file);
```

### Config options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `source` | `string` | required | Path or URL to OpenAPI spec (JSON or YAML) |
| `target` | `string` | required | Output directory |
| `language` | `'csharp'` | — | Selects the C# target (required — omitting it means TypeScript) |
| `codegen.namespace` | `string` | required | Namespace declared by every generated file |
| `codegen.objectStyle` | `'class' \| 'record'` | `'class'` | DTOs as classes or records (always property-style — never positional) |
| `codegen.setterStyle` | `'init' \| 'set'` | `'init'` | Property accessor: immutable (`init`) or mutable (`set`) |
| `codegen.clientSuffix` | `'Client' \| 'Api'` | `'Client'` | Suffix on generated class names |

Several TypeScript knobs don't exist here because C# already has one exact answer: `int64Type` (C# `long` is a true 64-bit integer), `nullableType` (nullable reference types are the only representation), `propertyNameStyle` (always PascalCase, with `[JsonPropertyName]` when the wire name differs), `dateType` (`date-time` → `DateTimeOffset`, `date` → `DateOnly`), and `enumType` (always a real C# `enum`).

### Features

- `oneOf`/`anyOf` + `discriminator` → native System.Text.Json polymorphism (`[JsonPolymorphic]`/`[JsonDerivedType]`) — pattern-match with `pet is Cat`
- The ASP.NET nullable-wrapper shape (`oneOf: [{type: "null"}, {$ref: X}]`) unwraps to `X?`, not a union
- `$dynamicRef`/`$dynamicAnchor` generics → real C# generic types (`PagedResult<T>`)
- Integer enums honor `x-enum-varnames`; string enums get a generated `JsonConverter` so non-identifier wire values (`"in-progress"`, `"n/a"`) still round-trip
- Binary requests/responses (`Stream` / `FileResponse`), multipart uploads (nested objects rejected — same reasoning as the TS `FormData` limitation)
- `ApiException` / `ApiException<TError>` for uniform vs. mixed error response schemas
- Inline object schemas with no name in `components.schemas` are synthesized into their own type (`Asset.data` → `AssetData`) rather than rejected

### C# limitations

Rejected with a named error, not silently dropped or under-typed — **stricter than the TypeScript target's handling of the same shapes today**, which is a known, intentional asymmetry (fixing the TS side is a separate, unscheduled item):

- **Undiscriminated `oneOf`/`anyOf`** (no `discriminator`, more than one branch) — C# has no union type and OpenCodegen doesn't generate a union-wrapper. Add a `discriminator` or restructure the schema.
- **`deepObject` query style**, **nested objects inside a multipart field**, **`application/x-www-form-urlencoded` bodies**, **`text/event-stream` responses** — same cuts as the TS target makes (or a new C#-only guard for the same shape).
- **A top-level schema with no object/enum/`allOf`/discriminated shape** (a bare primitive/array alias, or a bare `$ref`, directly in `components.schemas`) — C# has no type-alias equivalent. Give it a home as a property of a named object instead.
- A synthesized inline-type name that collides with an existing schema or another synthesized name.

Also inherited from the base parser: external file `$ref` / URL `$ref` are unsupported, and Swagger 2.0 is rejected with a conversion hint — same as the TypeScript target.

## License

MIT
