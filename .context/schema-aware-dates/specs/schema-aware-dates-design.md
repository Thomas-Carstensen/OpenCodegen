---
status: active
---
# Schema-Aware Dates Design

**Created:** 2026-11-26
**Updated:** 2026-11-26

## Why

A consumer's frontend is moving its API client from NSwag to the TypeScript generator, and its code relies on date fields arriving as real date objects. Today, with `dateType: 'Date'` the generated types say `Date` but the runtime values stay ISO strings, and with `dateType: 'dayjs'` a regex converts every string that looks like a date, including free-text fields. Date parameters are also sent through `String(value)`, which produces the browser's locale text instead of an ISO string.

## What it must do

- Convert `date` and `date-time` fields in JSON responses into `Date` or `Dayjs` objects exactly where the schema declares them, so the runtime value matches the generated type.
- Leave plain string fields untouched even when their content looks like a date, so a free-text field never changes type.
- Follow date fields through every schema shape that the generated types turn into a date, including references, arrays, dictionary values, inline objects, `allOf` members, discriminated unions and generic types, so a nested payload such as a paged result of audit entries is converted too.
- Stop generation with an error naming the schema when a date sits in a shape the analysis does not model, so a `Date`-typed field never silently stays a string.
- Write `date` values in request bodies as `YYYY-MM-DD`, so the server receives a calendar day and not a UTC timestamp. `date-time` values keep their existing ISO form.
- Write date parameters in the path, query, headers and cookies as ISO strings, so a date filter reaches the server in a form it parses and not as locale text.
- Treat a `date` value as a calendar day in the user's local time zone in both directions, so `2026-11-26` reads as the 26th on every machine and round-trips unchanged.
- Generate nothing extra when `dateType` is `'string'`, so the default output does not change.

## How it works, front to back

1. **Config** (*exists*). `dateType` selects `'string'`, `'Date'` or `'dayjs'`. With `'string'` every later stage is skipped and the output is the same as today.
2. **Date layout analysis** (*new*). At generation time every schema is analysed once to record where its `date` and `date-time` values sit. The analysis follows the same shapes the type emitter turns into dates. Whether a schema reaches a date is settled across all schemas together, so mutually recursive schemas are judged correctly. A schema that reaches no date drops out. A date inside a shape the analysis does not model, or behind a union without a discriminator, stops generation with an error that names the schema and suggests a fix or `dateType: 'string'`.
3. **Date layout file** (*new*). The layouts are written as one generated data file holding a map from schema name to layout. It is written only when `dateType` is `'Date'` or `'dayjs'` and at least one schema reaches a date. Layouts point at each other by schema name. The shared base imports the map when the file exists.
4. **Client methods** (*changed*). Each generated method passes the layout of its success response, and where they apply the layout of its request body and of its error body, to the shared request function. A method whose payloads reach no date passes nothing. Date-typed path, query, header and cookie parameters are formatted inside the generated method before they reach the URL or the headers.
5. **Sending a request** (*changed*). JSON serialization already writes `Date` and `Dayjs` values as ISO date-times through their own `toJSON`. When a body reaches a `date` position, the request function first builds a converted copy in which each value at a `date` position becomes `YYYY-MM-DD`. It never changes the caller's object. Multipart bodies go through the same conversion before the form data is built. The user's `replacer` hook then runs during serialization as it does today.
6. **Reading a response** (*changed*). The body is parsed with the user's `reviver` hook when set, then the success layout is walked and each string at a date position becomes a `Date` or `Dayjs`. `null` and absent values are left alone. An error body is converted the same way when all of the operation's declared error responses share one schema.
7. **Blind dayjs reviver** (*changed*). The generated regex reviver and replacer for `dayjs` are removed. The `reviver` and `replacer` options on the client config stay as user extension points.

Consumers touched: a consumer's frontend, through its RTK Query wrappers around the generated clients, and anyone who set the `reviver` or `replacer` client options. The package has no other users yet.

## Choices that shape the code

- **The layout is data, walked by one runtime function, with a small date adapter per flavour.** One walker in the shared base handles every schema, the generator only emits data, and references by name make recursion and generics plain lookups. The adapter (recognize, parse and format for `date` and `date-time`) is the only part that differs between `'Date'` and `'dayjs'`, so the walker is written and tested once. Rejected: a converter function per schema in the style of NSwag's `fromJS`, which multiplies generated code and gives every schema its own place to drift. Rejected: a reviver that recognizes date fields by property name, because `JSON.parse` hands a reviver only the key, so a `from` date field and a `from` text field elsewhere cannot be told apart. Rejected: branching on the flavour throughout the base template, which doubles the code paths to test.

  *In the code:* a new `src/codegen/typescript/dates.ts` builds the layouts from the document and renders the generated `dates.ts` file. `src/codegen/typescript/base.ts` gains the `DateLayout` type, the `convertDates` walker, the date adapter for the chosen flavour and `formatDateParam`, and imports the map only when the file exists. A new `src/codegen/typescript/clients/operation-dates.ts` works out each operation's success, body and error layouts and its date parameters. `src/codegen/typescript/clients/method.ts` passes them, hoisted to module-level constants per client file by the new `clients/layouts.ts`, and formats date parameters. `src/codegen/index.ts` runs the analysis once and adds the file to the output. Rules out per-schema converter functions and any property-name lookup at runtime.

- **The analysis models every shape the type emitter turns into a date, and refuses the rest.** It is a third reading of the schemas next to the two type emitters, and the failure it exists to prevent is a type that says `Date` over a value that is a string. So a date the analysis cannot place is an error, never a skip. Rejected: modelling only the common shapes and skipping the rest, which recreates the drift the repo already documents between its two type emitters.

  *In the code:* the analysis handles `$ref`, arrays, `additionalProperties` (with or without fixed properties), inline object properties, every member of an `allOf` (references and inline objects alike), discriminated `oneOf`/`anyOf`, the nullable wrapper (exactly one non-null branch, for `oneOf` and `anyOf`), the 3.1 type-array nullability form, generic templates and their instantiations. It throws on `prefixItems` tuples and on any other shape that contains a date format. A test checks that every date the type emitter emits for a shared fixture has a layout position.

- **A `date` value is a local calendar day.** `YYYY-MM-DD` is parsed as local midnight and written from local date parts. A calendar date has no time zone, and local handling keeps the day the server meant on every machine and round-trips exactly. Rejected: `new Date('2026-11-26')`, which ECMAScript parses as UTC midnight and shows as the 25th west of Greenwich. Rejected: writing with `toISOString().slice(0, 10)`, which turns local midnight in Denmark into the previous day.

  *In the code:* the `'Date'` adapter parses `date` with the `Date` constructor from year, month and day, and formats it from `getFullYear`, `getMonth` and `getDate`. The `'dayjs'` adapter uses `dayjs(value)` and `format('YYYY-MM-DD')`. A `date-time` value is parsed with `new Date(value)` or `dayjs(value)` and written with `toISOString()`, which is what `toJSON` already does. Rules out any UTC-based handling of `date` values.

- **Request bodies are only rewritten where a `date` value sits.** `JSON.stringify` already writes `Date` and `Dayjs` values as ISO date-times through their `toJSON`, and does so before the replacer runs, so `date-time` fields in bodies are already correct today. Only `date` fields go out wrong, as a full UTC timestamp. Rejected: walking every body that reaches any date, which adds a deep copy to every such request and changes how an invalid date is written (`toJSON` writes `null`, `toISOString` throws) for no gain.

  *In the code:* the analysis records separately whether a schema reaches a `date` position. A method passes a body layout only when its body does. The walker's write mode converts `date` positions and writes an invalid date as `null`, as `toJSON` would.

- **An unresolvable union that reaches a date stops generation.** The repo's rule is to throw rather than guess, and picking a branch at runtime without a discriminator is a guess that leaves a `Date`-typed field as a string whenever it is wrong. `dateType: 'string'` is the way out for such a spec. Rejected: converting any property that is a date in some branch, which can convert a plain string in another branch. Rejected: a warning, because the output would still be wrong at runtime.

  *In the code:* the analysis throws, naming the schema and the branch that reaches a date. Unions that reach no date, discriminated or not, drop out of the map like any other schema, so they never throw. This error is separate from the unmodelled-shape error above.

- **Discriminated unions are resolved on the exact discriminator value, and the implicit mapping is the exact schema name.** That is the OpenAPI rule, and the walker compares against the value actually on the wire. The TypeScript type emitter currently narrows the implicit case to the lower-cased schema name, which contradicts the rule and would make the types and the layouts disagree. It is corrected in the same change. Rejected: matching the lower-cased name, which misses a PascalCase wire value. Rejected: a case-insensitive match, which hides a spec that disagrees with its server.

  *In the code:* the layout stores the discriminator property and a map from wire value to branch, using the explicit mapping where present. `src/codegen/typescript/types/discriminator.ts` stops lower-casing. A value that matches no branch leaves that object unconverted, since the payload then describes a variant the spec does not know.

- **Error bodies are converted only when the operation's error responses share one schema.** The common case, an ASP.NET `default` response pointing at one error schema, is then handled. With several error schemas the client cannot tell which one arrived. When one of those reaches a date the generator prints a warning naming the operation and leaves its error body unconverted, instead of stopping generation. An error body is rarely the reason a spec is generated, and stopping would force `dateType: 'string'` on the whole client. Rejected: stopping generation, for that reason. Rejected: never converting error bodies, which leaves the common case wrong.

  *In the code:* the client method passes an error layout next to the success layout. The same named schema under several status codes counts as one. Each inline error schema counts as its own. The request function converts the parsed error body before constructing the thrown error.

- **The blind dayjs reviver goes, the user hooks stay.** The regex reviver is the defect this design replaces, and the package has no users to keep compatible. The `reviver` and `replacer` options still let a consumer transform other values. They see wire values: the reviver runs during parsing before the layout walk, and the replacer runs during serialization, after `date` values have become strings.

  *In the code:* the `dayjsReviver`, `dayjsReplacer` and the ISO pattern are removed from the generated base, and the dayjs flavour reads the user hooks from the config like the other flavours. The doc comments on those options in `src/config/schema.ts` and in the generated `ApiConfig` stop promising an automatic dayjs reviver.

## Total footprint

| What | Count | Which |
|---|---|---|
| New source files | 3 | `src/codegen/typescript/dates.ts`, `src/codegen/typescript/clients/operation-dates.ts`, `src/codegen/typescript/clients/layouts.ts` |
| Changed source files | 9 | `src/codegen/typescript/base.ts`, `src/codegen/typescript/clients/method.ts`, `src/codegen/typescript/clients/index.ts`, `src/codegen/typescript/clients/operations.ts`, `src/codegen/typescript/clients/type-resolution.ts`, `src/codegen/typescript/types/discriminator.ts`, `src/codegen/discriminated-unions.ts`, `src/codegen/index.ts`, `src/config/schema.ts` |
| New generated output file | 1 | `dates.ts`, only for `dateType` `'Date'` or `'dayjs'` with reachable dates |
| New test files | 3 | `tests/codegen/typescript/dates.test.ts`, `tests/smoke/dates-runtime.test.ts`, `tests/fixtures/dates-spec.json` |
| Changed test files | 3 | `tests/codegen/typescript/base.test.ts`, `tests/codegen/typescript/clients.test.ts`, `tests/codegen/typescript/types.test.ts` |
| Docs | 3 | `README.md`, root `CLAUDE.md`, `src/codegen/CLAUDE.md` |

## Deliberately not here

- **The C# target.** System.Text.Json already maps `date-time` to `DateTimeOffset` and `date` to `DateOnly`.
- **Validating date strings.** An unparseable string becomes an invalid date object, as it did with NSwag. The generated client validates no other field either.
- **`date-time` values without an offset.** ECMAScript reads them as local time and `toISOString()` writes UTC, exactly as NSwag's generated client did, so the consumer sees no change on the switch.
- **`format: time` and durations.** The type mapping does not turn them into dates, so there is nothing to convert.
- **Tuples (`prefixItems`) that hold dates.** No producer we serve emits them. They stop generation rather than being half supported.

---

# Part 2: for the agent that builds it

## Behaviour

### 2. Date layout analysis

- **Direct fields.** When a schema has a property with `format: date-time` or `format: date`, then its layout marks that property with the matching kind. This holds for the OAS 3.0 form and for the 3.1 type-array form with `null` in either order.
- **Through references and containers.** When a property is a `$ref`, an array, an inline object, or a dictionary (`additionalProperties`, with or without fixed properties) whose content reaches a date, then the layout points at the target by name or describes the content in place.
- **allOf.** When a schema has an `allOf`, then its layout includes the date positions of every member, referenced or inline.
- **Discriminated unions.** When a `oneOf` or `anyOf` schema has a discriminator, then its layout maps each wire value to its branch, from the explicit mapping where present and from the exact schema name otherwise.
- **Nullable wrapper.** When a `oneOf` or `anyOf` has exactly one branch that is not `{type: 'null'}`, then it is treated as that branch.
- **Generics.** When a generic template's body uses its type parameter at a position, and an instantiation binds that parameter to a schema that reaches a date, then the instantiation's layout converts the bound schema at that position. A named instantiation is never stored in the map. Wherever it is referenced, its layout names the template and passes the bound layouts by parameter position.
- **Reachability is a fixpoint.** When schemas reference each other in a cycle, then each one is kept exactly when some schema reachable from it holds a date. With `A {child: B}` and `B {parent: A, when: date-time}`, both `A` and `B` are in the map whichever one the analysis starts from.
- **Agreement with the type emitter.** When the type emitter types a position as `Date` or `Dayjs` for a schema in the shared fixture `tests/fixtures/dates-spec.json`, which holds one schema per modelled shape, then the layout has a date position there.
- **Unmodelled shape.** When a date format sits inside `prefixItems` or any other shape the analysis does not handle, then generation stops with an error naming the schema and the shape.
- **Unresolvable union.** When a union without a discriminator, with more than one non-null branch, has a branch that reaches a date, then generation stops with an error naming the schema and the branch, and suggesting a discriminator or `dateType: 'string'`.

### 3. Date layout file

- **Written only when needed.** When `dateType` is `'Date'` or `'dayjs'` and at least one schema reaches a date, then a `dates.ts` file is generated and the base imports its map. Otherwise no such file exists and the base imports nothing from it.
- **Default output unchanged.** When `dateType` is `'string'`, then the generated base contains no walker, adapter or formatter.
- **Compiles.** When the generated output for the consumer's spec is checked with `tsc --strict`, then it compiles with no errors for each of the three `dateType` values.

### 4. Client methods

- **Layouts passed.** When an operation's success response reaches a date, its request body reaches a `date` position, or its error responses share one schema that reaches a date, then the generated method passes the matching layout. Inline operation-level schemas get an inline layout. Inline properties of named schemas are part of the named schema's layout.
- **Mixed error schemas warn.** When an operation declares more than one distinct error schema and one of them reaches a date, then generation prints a warning naming the operation, and the method passes no error layout.
- **Date parameters formatted.** When a path, query, header or cookie parameter has `format: date-time`, then the generated method sends `toISOString()` of the value. When it has `format: date`, then it sends the local `YYYY-MM-DD`. This holds for required parameters, for optional ones inside the grouped parameter objects, and for arrays of dates, item by item, before the existing join or explode logic.

### 5. Sending a request

- **`date` values rewritten.** When a body with a layout is sent, then each `Date` or `Dayjs` at a `date` position is serialized as its local `YYYY-MM-DD`, and an invalid one as `null`.
- **`date-time` values unchanged.** When a body holds a `Date` or `Dayjs` at a `date-time` position, then it is serialized by its own `toJSON`, as today, including `null` for an invalid date. In a multipart body it keeps today's form-field handling, which writes `toISOString()`.
- **Caller's object untouched.** When a body is converted, then the object the caller passed is not modified.
- **Multipart.** When a multipart body has `date` fields in its layout, then the conversion runs before the form data is built, so those fields carry `YYYY-MM-DD`.

### 6. Reading a response

- **Strings at date positions convert.** When a response string sits at a `date-time` position, then the caller receives a `Date` (or `Dayjs`). At a `date` position, the caller receives local midnight of that day.
- **Other strings stay.** When a string field is not at a date position, then it stays a string even if it looks like an ISO date.
- **Nulls stay.** When a date position holds `null` or is absent, then it stays `null` or absent.
- **Unknown discriminator value.** When a union object's discriminator value matches no branch, then that object is returned unconverted. The write walk does the same for a request body.
- **Error body.** When a non-2xx response's body belongs to an operation whose error responses share one schema that reaches a date, then the thrown error's body has converted dates.
- **User reviver order.** When the user sets `reviver`, then it receives the raw wire strings, and the layout walk runs on its result.

### 7. Blind dayjs reviver

- **Removed.** When `dateType` is `'dayjs'`, then the generated base contains no regex-based reviver or replacer, and no doc comment promises one.
- **Hooks unchanged.** When any `dateType` is used, then `ApiConfig` keeps its `reviver` and `replacer` options with today's types, and the dayjs flavour reads them from the config with no default.

## Where it's tested

- **Layout analysis as a pure function.** Covers every item under stage 2, including the mutual-recursion fixpoint, the agreement check against the type emitter and both errors. Misses runtime conversion. Imitate `tests/codegen/generics.test.ts`, which tests `classifyGenerics` on hand-built documents.
- **Generated method text.** Covers stage 4: which layout each method passes, the mixed-error warning and how date parameters are formatted. Misses runtime behaviour. Imitate the `describe` blocks in `tests/codegen/typescript/clients.test.ts`.
- **Runtime conversion of the generated client.** Generates a client for a small fixture into a temporary directory, imports it, stubs `fetch`, and asserts real `Date` instances, untouched look-alike strings, `null` handling, the unknown-discriminator case, the request wire strings and the unmodified caller object, for the `'Date'` flavour. This is the only seam that proves stages 5 and 6, since every other test compares strings. Imitate `tests/smoke/cli.test.ts` for the temporary-directory setup. The dayjs adapter is checked by hand in a scratch directory, since adding `dayjs` to the repo's dependencies needs approval.
- **Discriminator literal fix.** Covers the exact-name narrowing in the type emitter. Imitate the discriminator tests in `tests/codegen/typescript/types.test.ts`.
- **Consumer spec compiles.** Covers stage 3's compile item with `tsc --strict` on the real spec for all three `dateType` values. Run by hand before release, since the spec lives outside this repo.

## Design decisions

- **The layout grammar** (agent, 2026-11-26). A layout is one of: a date kind (`date` or `date-time`), an object with layouts per property and an optional layout for its other keys, an array with a layout for its items, a reference to a named schema with optional layouts per generic parameter, a generic parameter by position, or a union with its discriminator property and a layout per wire value.
  - *Why:* each form maps to one shape the analysis models, and the walker needs no other information.
  - *Rejected:* inlining every referenced layout, which loops forever on recursive schemas and repeats large layouts at every use.
- **The analysis computes two facts per schema, whether it reaches any date and whether it reaches a `date` position** (agent, 2026-11-26).
  - *Why:* responses need the first and request bodies only the second.
  - *Rejected:* one flag, which would add a deep copy to every request body that holds only date-times.

## Known facts

- **The consumer's spec has 92 `date-time` fields and no `date` fields, all inside named schemas** (checked 2026-11-26, probe of the consumer's spec): none sit inline in operation bodies, none are array items or dictionary values directly, and the nullable ones use the 3.1 form `type: ['null', 'string']`.
- **The same spec has two date query parameters, `dateFrom` and `dateTo` on `GET /api/Distribution/GetFaculties`** (checked 2026-11-26, same probe): both `date-time`, which the current client sends as `String(date)`.
- **The same spec uses generics and discriminated unions** (checked 2026-11-26, same probe): a `PagedResult<T>` template with five instantiations, and two discriminated unions, `DataSetPartitionDto` on `kind` and `SubFilter` on `$type`, both with explicit mappings.
- **The spec's shared error schema `ErrorDetails` has no date fields** (checked 2026-11-26, same probe).
- **A `JSON.parse` reviver receives only the property key, not its path** (checked 2026-11-26, Bun): parsing `{"a":{"from":"x"},"from":"y"}` hands the reviver the key `from` twice with no way to tell the two apart.
- **ECMAScript parses date-only ISO strings as UTC and date-time strings without an offset as local time** (checked 2026-11-26, ECMA-262 Date Time String Format).
- **On this Danish machine, `new Date(2026, 10, 26).toISOString().slice(0, 10)` gives `2026-11-25`** (checked 2026-11-26, Bun): UTC-based formatting shifts a local calendar day for any zone east of UTC.
- **The TypeScript type emitter narrows an implicitly mapped discriminator to the lower-cased schema name** (checked 2026-11-26, `src/codegen/typescript/types/discriminator.ts`): OpenAPI's implicit mapping is the exact schema name.
- **`dayjs('2026-11-26')` parses as local midnight and `format('YYYY-MM-DD')` writes local parts** (checked 2026-11-26, dayjs 1.11.13 under Bun in a scratch directory, machine at UTC+1): the parsed value equals `new Date(2026, 10, 26)`, `date()` is 26, and formatting gives `2026-11-26`. A `date-time` with `Z` parses to the exact instant, `toJSON` equals `toISOString()`, and an invalid `dayjs` serializes as `null` like an invalid `Date`.

## Deviations

- 2026-11-26: the layout grammar gains a seventh form, a set of `allOf` member layouts that all apply to the same value. Merging a base's layout into each derived schema would have to combine references, generic bindings and unions, and would repeat the base everywhere, which the grammar decision rejects for references for the same reason. When only one member reaches a date, that member's layout is used directly.
- 2026-11-26: an object layout that has a layout for its other keys also lists its declared property names. Without them, the walker treated declared non-date properties as dictionary entries and converted them, which a branch-wide code review found.
