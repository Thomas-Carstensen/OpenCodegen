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
├── dates.ts          # Where each schema holds dates (only with dateType 'Date' or 'dayjs')
├── pets-client.ts    # PetsClient extends BaseClient
└── store-client.ts   # StoreClient extends BaseClient
```

Client file names are the tag in kebab-case plus `-client`, so the tag `AuditLog` produces `audit-log-client.ts` and the class `AuditLogClient`.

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
  params,                   // object — query parameters, required when any query parameter is required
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

A query object is only optional when every query parameter in it is. For `GET /consumption` with a required `building` query parameter, the signature is `getConsumption(params: { building: string }, requestOptions?)`, so leaving the argument out is a compile error instead of a 400 from the server.

## Responses and errors

A method returns the parsed body directly. The content type declared in the spec picks the return type, and a body declared as text or binary is read that way whatever `content-type` the server sends, the same way the C# target does:

| Declared content type | Return type | Read as |
|---|---|---|
| `application/json`, or any `+json` (case and parameters ignored) | the schema's type | parsed JSON, through your `reviver` |
| `text/*` | `string` | text |
| anything else (`application/pdf`, `.xlsx`, `image/png`, `application/octet-stream`, ...) | `Blob` | binary |

**A binary response carries the file name.** When the server sends a `Content-Disposition` header with a file name, the `Blob` you get back is a `File` with `.name` set, so the declared type stays `Blob` and your code compiles unchanged. The name is read like the C# target reads it: RFC 5987 `filename*=UTF-8''...` first (percent-decoded), then `filename="..."` or an unquoted `filename=...`. Without the header, or when it carries no name, you get a plain `Blob`. Read it with `instanceof File`:

```ts
const sheet = await client.getReport();
const fileName = sheet instanceof File ? sheet.name : 'report.xlsx';
```

In a browser, a cross-origin response only exposes `Content-Disposition` to scripts when the server lists it in `Access-Control-Expose-Headers`, otherwise you always get a plain `Blob`. In ASP.NET Core, add it to the CORS policy with `WithExposedHeaders("Content-Disposition")`.

A 2xx response with no body, whether `204`, `content-length: 0` or an empty body, returns `undefined` instead of throwing. This is what ASP.NET's `Ok()` with no content sends. A method typed `string` or `Blob` returns an empty string or an empty `Blob` instead, as its type promises.

**A file download needs a declared content type in the spec.** An operation whose 200 response has no `content` is generated as `Promise<void>`, so the file would be discarded, and generation prints a warning listing every such operation. In ASP.NET, declare it with `.Produces(200, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")` or a `[ProducesResponseType]` with a content type.

A non-2xx response throws `ApiError` with `status`, `statusText`, `headers` (the response `Headers`, so you can read `WWW-Authenticate` or `Retry-After`) and a message that ends with the response text, cut at 500 characters: `HTTP 400: Bad Request - {"title":"Name is required"}`. Over HTTP/2 browsers give an empty `statusText`, and the message then reads `HTTP 401`, still followed by ` - <text>` when there is a body. `body` is the response parsed as JSON and typed as the union of the declared error schemas. **`body` is absent when the response was not JSON, and it can have a different shape for responses your API did not produce**, such as a 401 or 403 from authentication middleware or a 502 from a proxy. Check `status` first, and fall back to `bodyText`, the whole response text, when `body` is not what you expect.

**An ASP.NET validation 400 is usually not in the spec.** `[ApiController]` answers invalid input with a problem-details body (`title`, `errors`) before your action runs, so `body` holds that shape whatever its type says. Read it from `bodyText`:

```typescript
} catch (err) {
  if (err instanceof ApiError && err.status === 400 && err.bodyText) {
    const problem = JSON.parse(err.bodyText) as { title?: string; errors?: Record<string, string[]> };
    console.error(problem.title, problem.errors);
  }
}
```

## Dates

With `dateType: 'string'` (the default) dates stay ISO strings in both directions and the generated client contains no date handling.

With `dateType: 'Date'` or `'dayjs'` the client converts dates for you, exactly where the schema says a value is a date:

- **Responses.** Every field declared `format: date-time` or `format: date` arrives as a `Date` (or `Dayjs`), including through `$ref`s, arrays, dictionaries, `allOf`, discriminated unions and generic types such as `PagedResult<AuditEntry>`. A plain string field stays a string even when its content looks like a date, and `null` stays `null` (or becomes `undefined` with `nullableType: 'undefined'`). An error body is converted too when all of the operation's error responses share one schema.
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

## RTK Query

The generated clients are plain classes, so they fit RTK Query through `fakeBaseQuery` and a `queryFn` per endpoint. Pass `api.signal` so RTK can cancel the request, and map `ApiError` to `{ status, data }`, which is the shape RTK Query uses for errors:

```ts
import { createApi, fakeBaseQuery, type FetchBaseQueryError } from '@reduxjs/toolkit/query/react';
import { ApiError } from './generated/base.js';
import { PetsClient } from './generated/pets-client.js';
import type { Pet } from './generated/types.js';
import { apiConfig } from './api.js';

const pets = new PetsClient(apiConfig);

const toRtkError = (err: unknown): FetchBaseQueryError =>
  err instanceof ApiError
    ? { status: err.status, data: err.body ?? err.message }
    : { status: 'FETCH_ERROR', error: String(err) };

export const petsApi = createApi({
  reducerPath: 'petsApi',
  baseQuery: fakeBaseQuery<FetchBaseQueryError>(),
  endpoints: (build) => ({
    getPet: build.query<Pet, number>({
      queryFn: async (id, api) => {
        try {
          return { data: await pets.getPet(id, { signal: api.signal }) };
        } catch (err) {
          return { error: toRtkError(err) };
        }
      },
    }),
  }),
});
```

**Dates and the Redux store.** With `dateType: 'Date'` or `'dayjs'`, the responses RTK Query caches hold `Date` or `Dayjs` objects. They are not serializable, so Redux Toolkit's serializable-state check warns about them in development. There are two ways out:

- Use `dateType: 'string'` and convert dates where you display them.
- Keep the date objects and configure the check, for example `serializableCheck: { ignoredActionPaths: ['payload', 'meta.baseQueryMeta'], ignoredPaths: [petsApi.reducerPath] }` in the `getDefaultMiddleware` options of `configureStore`, or turn the check off for the slice.

**File downloads and the Redux store.** A `Blob` response (a file download) is not serializable either, so it trips the same check. Keep downloads out of the cache: use a mutation, or call the client directly instead of going through an RTK Query endpoint.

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

### Nullable fields

With `nullableType: 'null'` a nullable field is typed `string | null` and a JSON `null` arrives as `null`.

With `nullableType: 'undefined'` a nullable field is typed `string | undefined` (or `x?: string`), and the client makes the runtime value match: every JSON `null` in a parsed success or error body becomes `undefined`. Your `reviver` still sees the raw wire values first, and the date conversion still runs. Only response bodies are converted. Request bodies are sent as you pass them, and `JSON.stringify` leaves out `undefined` properties.

The ASP.NET nullable-reference shape (`oneOf: [{ type: 'null' }, { $ref: X }]`, also with `anyOf`) is read as a nullable `X`. A union of several non-null branches stays a union.

## Features

- OpenAPI 3.0 and 3.1 support (including `$dynamicRef` generics, `prefixItems`, `const`, type-array nullability)
- `allOf` inheritance, `oneOf`/`anyOf` unions, `discriminator` tagged unions
- Multipart / `FormData` uploads, responses read by content type (JSON, `text/*` as `string`, anything else as `Blob`)
- Async dynamic headers (e.g. token refresh), per-request header overrides, `AbortSignal` cancellation
- Typed error responses (`ApiErrorBody`) and `ApiError` class
- Optional schema-aware `Date` or `dayjs` conversion of response, request and parameter dates (see [Dates](#dates))
- JSDoc comments from OpenAPI descriptions, including `@deprecated`

## Working with .NET specs

**Method names from `operationId`.** Methods are named after the spec's `operationId`, always camelCased in TypeScript (`GetFaculties` becomes `getFaculties`, `get-faculties` too) and PascalCased with an `Async` suffix in C#. If the id starts with the name of the tag the operation is generated under followed by `_`, compared ignoring case, that prefix is dropped: `AuditLog_Query` in the `AuditLog` client becomes `query` (`QueryAsync` in C#). Nothing is dropped when no usable name would remain (nothing, punctuation only, or a leading digit), and an untagged operation (it goes to the default client) keeps its full id. **For ASP.NET, use `{Controller}_{Action}` operation ids**, which is what NSwag emits. They are unique across the whole document, as OpenAPI requires, and still give short method names inside each client. When it's absent (common in NSwag / `Microsoft.AspNetCore.OpenApi` output), the name falls back to the last non-template path segment, camelCased, so `/api/Dalux/GetMeters` becomes `getMeters`. That fallback can be bare: `/api/Reports/query` becomes `query` and `/api/Energy/summary` becomes `summary`. Set operation ids on the server for better names, for example `.WithName("GetEnergySummary")` on a minimal API endpoint. Stripping never makes generation fail: when the short name would equal another operation's name in the same client, or a member of the generated base class (`Messages_Send` and C#'s `SendAsync`), the operation keeps its full-id name (`MessagesSendAsync`). When two operations still end up with the same name, from the path fallback or from ids that are equal in full, generation stops with an error naming both, and giving them distinct operation ids is the fix.

**File downloads need a declared content type.** An operation whose 200 response has no `content` in the spec is generated as `void` (TypeScript) or a plain `Task` (C#), so there is nothing to read a file from. Declare the content type on the server, see [Responses and errors](#responses-and-errors).

**Query parameters that are all optional.** When an ASP.NET spec marks almost every query parameter optional, that comes from the API's binding, not from the generator: the generator follows `required` as the spec states it. Use `[Required]` or `[FromQuery(Name = ...)]` with a required type on the server if a parameter must be present, and the next generation makes it required.

**`NaN` and `Infinity`.** A server that sets `JsonNumberHandling.AllowNamedFloatingPointLiterals` may send `NaN` or `Infinity` as strings. TypeScript types those fields `number`, so normalize them with a `reviver` if your server does that. The C# client reads them into `double` as they are, because its `AllowReadingFromString` setting accepts the quoted literals.

**A relative `baseUrl`.** `baseUrl: '/api'` or `''` works, for a Vite dev proxy or a same-origin deployment: the URL is built by concatenation and handed to `fetch`, which accepts relative URLs.

**Enum-keyed dictionaries (`x-dictionary-key`).** A dictionary schema carrying `"x-dictionary-key": "#/components/schemas/<Enum>"`, where the enum is an integer enum with `x-enum-varnames`, is typed with that enum's member names as keys: `Partial<Record<<Enum>Key, V>>` in TypeScript and `Dictionary<Enum, V>` in C#.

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

An ASP.NET validation 400 (`title`, `errors`) is usually not a declared error schema, so `Body` is null for it. Read it with `ReadBodyAs<T>()` and a type of your own. It uses the same web defaults as the client, so camelCase JSON binds to PascalCase properties. `ApiException<TError>` is an `ApiException`, so put this catch first:

```csharp
public sealed record ValidationProblem(string? Title, Dictionary<string, string[]>? Errors);

catch (ApiException ex) when (ex.StatusCode == 400)
{
    var problem = ex.ReadBodyAs<ValidationProblem>();
    foreach (var (field, messages) in problem?.Errors ?? new())
        Console.WriteLine($"{field}: {string.Join(", ", messages)}");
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

#### Authentication

Auth belongs on the `HttpClient`, not on the generated client. Add a `DelegatingHandler` to the typed client. Microsoft.Identity.Web ships one for Entra ID (`AddMicrosoftIdentityMessageHandler`), or write your own:

```csharp
public sealed class BearerTokenHandler(ITokenSource tokens) : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await tokens.GetTokenAsync(ct));
        return await base.SendAsync(request, ct);
    }
}

builder.Services.AddTransient<BearerTokenHandler>();
builder.Services.AddHttpClient<PetsClient>(client => client.BaseAddress = new Uri("https://api.example.com"))
    .AddHttpMessageHandler<BearerTokenHandler>();
```

#### Base address with a path prefix

`HttpClient.BaseAddress` may include a path prefix such as `https://api.example.com/v1`. Generated paths are appended to it, so `GET /pets` goes to `/v1/pets`, with or without a trailing slash on the base address.

#### Custom `JsonSerializerOptions`

Each generated client takes an optional `JsonSerializerOptions` as its second constructor argument. With `AddHttpClient<T>` the typed client is built through dependency injection, so registering a `JsonSerializerOptions` is enough for it to be used:

```csharp
builder.Services.AddSingleton(new JsonSerializerOptions(JsonSerializerDefaults.Web) { PropertyNameCaseInsensitive = true });
builder.Services.AddHttpClient<PetsClient>(client => client.BaseAddress = new Uri("https://api.example.com"));
```

The client copies the options and adds `NumberHandling.AllowReadingFromString` to the copy, so your instance is never changed. The copy is made once per options instance and reused by every client built with it, so System.Text.Json's metadata cache survives transient clients. Enum converters ride on `[JsonConverter]` attributes in the generated code, so your options need no converter registration. ASP.NET's own `JsonOptions` (`ConfigureHttpJsonOptions`) is a different object and is not picked up.

#### Testing code that uses a client

The generated clients have no interfaces, they are `sealed`, and their methods are not virtual. To test code that calls one, either mock `HttpMessageHandler` and pass an `HttpClient` built on it to the real client, or put an interface of your own in front of it and mock that. Because every generated class is `partial`, the client can implement your interface from a file in your project, with no wrapper class: `public partial class PetsClient : IPetsClient { }`.

#### Coming from NSwag

Generated DTOs use `required` members and `init` accessors. Code that creates a DTO with `new Pet()` and assigns properties later no longer compiles: set every `required` property in the object initializer, or use `setterStyle: 'set'` for mutable properties. `required` is also enforced when a response is read: System.Text.Json (net7 and later) throws a `JsonException` for a JSON object that lacks a `required` property, so a response that omits one fails the call instead of leaving the property unset. It does not make the property non-null, a `null` value is still accepted for a non-nullable one. The generated DTOs keep `required` because it is the spec's contract. The exception names the type and the missing property, but not the endpoint, and the raw response text is not on it. To see the text, log the response body in a `DelegatingHandler` on the `HttpClient`, or read the `Path` and message of the `JsonException` together with the call that threw it.

#### Binary responses

An operation with a binary response (`image/*`, `application/pdf`, `application/octet-stream`, `.xlsx`, ...) returns `FileResponse` — dispose it once you're done reading `Stream`. A `text/*` response returns `string`, and JSON (`application/json` or `+json`) returns the schema's type. The spec has to declare the content type, because a 200 with no `content` is generated as a plain `Task`:

```csharp
using var photo = await pets.DownloadPetPhotoAsync(123);
await using var file = File.Create("photo.jpg");
await photo.Stream.CopyToAsync(file);
```

#### Things the spec cannot say

- **`format: uuid` is a `Guid`** (`Guid?` when nullable) in DTOs and parameters, and goes on the wire as `Guid.ToString("D")`. TypeScript keeps `string`.
- **Schema names that match .NET types** (`DayOfWeek`, `DataSet`) can make a reference ambiguous (CS0104) in a file that also imports `System` or `System.Data`. Use a using alias, for example `using DayOfWeek = Your.Namespace.DayOfWeek;`.
- **`TimeSpan` arrives as `string`.** ASP.NET describes a `TimeSpan` with only a regex `pattern`, so there is no format to map it from. Parse it with `TimeSpan.Parse(value, CultureInfo.InvariantCulture)`.
- **Mostly optional query parameters** come from the API's binding, not the generator. Use `[Required]` or `[FromQuery(Name = ...)]` on the server if a parameter must be present.
- **Named floating point literals.** A server that sets `JsonNumberHandling.AllowNamedFloatingPointLiterals` may send `NaN` or `Infinity` as strings. The client reads them into `double` without extra configuration, because the `AllowReadingFromString` setting it always applies accepts the quoted literals.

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
- `ApiException` / `ApiException<TError>` for uniform vs. mixed error response schemas. The message ends with the response text, cut at 500 characters, and `ResponseBody` holds the raw text. `Body` on `ApiException<TError>` is null when the response is not that schema's JSON, which is the case for responses the API did not produce, such as a 401 or 403 from authentication middleware, and for an ASP.NET validation 400. `ReadBodyAs<T>()` reads `ResponseBody` with the client's web defaults.
- Every generated class is `partial` (clients, DTOs and `BaseClient`), so you can extend one from a separate file in your project
- Inline object schemas with no name in `components.schemas` are synthesized into their own type (`Asset.data` → `AssetData`) rather than rejected

### C# limitations

Rejected with a named error, not silently dropped or under-typed — **stricter than the TypeScript target's handling of the same shapes today**, which is a known, intentional asymmetry (fixing the TS side is a separate, unscheduled item):

- **Undiscriminated `oneOf`/`anyOf`** (no `discriminator`, more than one branch) — C# has no union type and OpenCodegen doesn't generate a union-wrapper. Add a `discriminator` or restructure the schema.
- **`deepObject` query style** and **nested objects inside a multipart field**, the same cuts the TS target makes.
- **`application/x-www-form-urlencoded` and `text/event-stream`**, in either direction, but only when nothing supported is offered next to them. ASP.NET often lists several content types for one body, and a JSON type beside one of these is used.
- **A top-level schema with no object/enum/`allOf`/discriminated shape** (an array alias, or a bare `$ref`, directly in `components.schemas`) — C# has no type-alias equivalent. Give it a home as a property of a named object instead. A bare primitive alias (`type: string`) or an any-JSON `{}` schema is not an error: it is substituted wherever it is referenced (`JsonElement` for `{}`).
- A synthesized inline-type name that collides with an existing schema or another synthesized name.

Also inherited from the base parser: external file `$ref` / URL `$ref` are unsupported, and Swagger 2.0 is rejected with a conversion hint — same as the TypeScript target.

## License

MIT
