# Decision log

## 2026-11-26: dates are converted from a generated layout, not by a reviver

- **Context:** `JSON.parse` hands a reviver only the property key, so a `from` date field and a `from` text field cannot be told apart. The old dayjs reviver converted every date-looking string.
- **Decided:** the generator emits per-schema layouts as data (`dates.ts`), and one runtime walker in the generated base converts values at exactly those positions, through references, generics and discriminated unions.
- **Rejected:** a converter function per schema in NSwag's `fromJS` style, which multiplies generated code, and a key-name reviver.
- **Consequence:** the analysis must model every shape the type emitter turns into a date, and throws on the rest.

## 2026-11-26: a `date` is a local calendar day

- **Context:** ECMAScript parses `YYYY-MM-DD` as UTC midnight, which shows as the previous day west of Greenwich, and `toISOString()` shifts local midnight to the previous day east of it.
- **Decided:** parse `date` as local midnight and write it from local date parts, in both the `Date` and `dayjs` adapters.
- **Rejected:** UTC handling in either direction.
- **Consequence:** `2026-11-26` reads as the 26th and round-trips unchanged on every machine.

## 2026-11-26: request bodies are rewritten only where a `date` value sits

- **Context:** `Date` and `Dayjs` already serialize as ISO date-times through `toJSON`, before any replacer runs.
- **Decided:** walk a request body only when it reaches a `date` position, and leave `date-time` values to `toJSON`.
- **Rejected:** walking every body that reaches any date, which adds a deep copy per request and changes how invalid dates serialize.
- **Consequence:** the analysis records separately whether a schema reaches a `date` position.
