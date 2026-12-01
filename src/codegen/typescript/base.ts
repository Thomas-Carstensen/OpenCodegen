import type {CodegenConfig, ResolvedCodegenConfig} from '../../config/schema.js';
import {extractImportedTypes, TS_GLOBAL_TYPE_NAMES} from './clients/type-resolution.js';
import {TS_HEADER_LINE} from '../file-headers.js';

/**
 * Options for generating the base client file.
 */
export interface GenerateBaseOptions {
  /** With its defaults applied, so no option is read as optional here. */
  config: ResolvedCodegenConfig;
  /** Error response types collected from the spec */
  errorTypes?: Set<string>;
  /** Whether a generated `dates.ts` exists for the base to import its layout map from. */
  hasDateLayouts?: boolean;
}

/** The date object type a flavour converts to; null when dates stay strings. */
type DateObjectType = 'Date' | 'Dayjs' | null;

const dateObjectTypeOf = (config: CodegenConfig): DateObjectType => {
  if (config.dateType === 'dayjs') return 'Dayjs';
  return config.dateType === 'Date' ? 'Date' : null;
};

/**
 * Every member the generated base class declares. A client method with one of these names would override it
 * (`request`, `config`) or break the class (`constructor`), so `assertUniqueMethodNames` rejects them. A test reads
 * the emitted class and fails if it declares a member missing from this set.
 */
export const TS_BASE_CLIENT_MEMBERS: ReadonlySet<string> = new Set(['config', 'request', 'constructor']);

/**
 * The type names the generated `base.ts` declares at module level. It imports the error body types from `types.ts`,
 * and a client file imports from both, so no schema, tag or inline type may take one. The date names are declared
 * only when dates are objects, and `Dayjs` is imported from the dayjs package. A test reads the emitted base and fails
 * if it declares a type missing from this list. The global types generated code names bare (`Record`, `Date`, `Blob`)
 * are reserved too, since a schema taking one would shadow it (`TS_GLOBAL_TYPE_NAMES`).
 */
export const tsGeneratedTypeNames = (config: Pick<ResolvedCodegenConfig, 'clientSuffix' | 'dateType'>): string[] => [
  `Base${config.clientSuffix}`,
  'ApiConfig',
  'ApiError',
  'ApiErrorBody',
  'ApiHeaders',
  'RequestOptions',
  'JsonReviver',
  'JsonReplacer',
  ...(config.dateType === 'string'
    ? []
    : [
        'DateKind',
        'DateDirection',
        'DateLayout',
        'ObjectDateLayout',
        'ArrayDateLayout',
        'RefDateLayout',
        'ParamDateLayout',
        'UnionDateLayout',
        'AllDateLayout',
        'BoundDateLayout',
      ]),
  ...(config.dateType === 'dayjs' ? ['Dayjs'] : []),
  ...TS_GLOBAL_TYPE_NAMES,
];

/**
 * Generate the base client file containing BaseClient, ApiConfig, and ApiError. With dates as objects it also holds
 * the date layout type, the walker that converts payloads along a layout, the flavour's date adapter and the
 * parameter formatter; with `dateType: 'string'` none of that is emitted.
 */
export const generateBase = (configOrOptions: ResolvedCodegenConfig | GenerateBaseOptions): string => {
  // Support both old signature (config) and new signature (options)
  const options: GenerateBaseOptions =
    'config' in configOrOptions ? configOrOptions : {config: configOrOptions};

  const {config, errorTypes, hasDateLayouts = false} = options;
  const {clientSuffix: suffix} = config;
  const dateObject = dateObjectTypeOf(config);
  const errorTypeList = Array.from(errorTypes ?? []).sort();
  const errorBodyType = errorTypeList.length > 0 ? 'ApiErrorBody' : 'unknown';
  // Fields are typed `undefined` for their JSON `null`, so the parsed value must be `undefined` too.
  const stripsNulls = config.nullableType === 'undefined';

  return [
    ...importLines(dateObject, hasDateLayouts, errorTypeList),
    ...hookTypeLines(),
    ...(dateObject ? dateRuntimeLines(dateObject, hasDateLayouts) : []),
    ...apiConfigLines(dateObject !== null, stripsNulls),
    ...apiErrorLines(errorTypeList),
    ...formDataLines(),
    ...fileNameLines(),
    ...(stripsNulls ? nullStripLines() : []),
    ...baseClassLines(suffix, errorBodyType, dateObject !== null, stripsNulls),
  ].join('\n');
};

const importLines = (dateObject: DateObjectType, hasDateLayouts: boolean, errorTypeList: string[]): string[] => {
  const lines = [TS_HEADER_LINE, ''];
  if (dateObject === 'Dayjs') {
    lines.push("import dayjs, { type Dayjs } from 'dayjs';", '');
  }
  // dates.ts is never written for dateType 'string', whatever the caller says.
  if (dateObject && hasDateLayouts) {
    lines.push("import { dateLayouts } from './dates.js';", '');
  }
  // `ApiErrorBody` keeps the full strings (`Foo[]`, `PagedResult<X>`); only the names inside them are imported.
  // `extractImportedTypes` skips `Dayjs`: it comes from the dayjs package, which the dayjs flavour already imports above.
  const importedNames = [...new Set(errorTypeList.flatMap(extractImportedTypes))].sort();
  if (importedNames.length > 0) {
    lines.push(`import type { ${importedNames.join(', ')} } from './types.js';`, '');
  }
  return lines;
};

const hookTypeLines = (): string[] => [
  '/**',
  ' * Headers can be static, a sync function, or an async function.',
  ' */',
  'export type ApiHeaders =',
  '  | Record<string, string>',
  '  | (() => Record<string, string>)',
  '  | (() => Promise<Record<string, string>>);',
  '',
  '/**',
  ' * JSON reviver function for transforming parsed response values.',
  ' * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse#the_reviver_parameter',
  ' */',
  'export type JsonReviver = (key: string, value: unknown) => unknown;',
  '',
  '/**',
  ' * JSON replacer function for transforming request body values.',
  ' * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify#the_replacer_parameter',
  ' */',
  'export type JsonReplacer = (key: string, value: unknown) => unknown;',
  '',
  '/**',
  ' * Options every generated method takes last.',
  ' */',
  'export interface RequestOptions {',
  '  /** Headers for this request only. They override the config headers, the `Accept` a method sends included. */',
  '  headers?: Record<string, string>;',
  '  /** Cancels the request when aborted. */',
  '  signal?: AbortSignal;',
  '}',
  '',
];

/** The layout type, the flavour's adapter, the walker and the parameter formatter, in dependency order. */
const dateRuntimeLines = (dateObject: 'Date' | 'Dayjs', hasDateLayouts: boolean): string[] => [
  ...dateLayoutTypeLines(),
  ...(hasDateLayouts
    ? []
    : ['/** No schema holds a date, so no layout file exists and no layout references one. */', 'const dateLayouts: Record<string, DateLayout> = {};', '']),
  ...(dateObject === 'Dayjs' ? dayjsAdapterLines() : nativeDateAdapterLines()),
  ...dateWalkerLines(),
  ...dateParamFormatterLines(dateObject),
];

const dateLayoutTypeLines = (): string[] => [
  '/** The two string formats that are converted to date objects. */',
  "export type DateKind = 'date' | 'date-time';",
  '',
  '/** An object: layouts for named properties, and one for every other key. */',
  'export interface ObjectDateLayout {',
  "  kind: 'object';",
  '  properties?: Record<string, DateLayout>;',
  '  additional?: DateLayout;',
  '  /** Every declared property name, present only with `additional`, so a declared key that holds no date is not mistaken for an extra one. */',
  '  declared?: string[];',
  '}',
  '',
  'export interface ArrayDateLayout {',
  "  kind: 'array';",
  '  items: DateLayout;',
  '}',
  '',
  '/** A named schema in `dateLayouts`; `args` are its generic arguments by position, null where nothing converts. */',
  'export interface RefDateLayout {',
  "  kind: 'ref';",
  '  name: string;',
  '  args?: (DateLayout | null)[];',
  '}',
  '',
  '/** A generic type parameter, replaced by the matching argument of the reference that reached it. */',
  'export interface ParamDateLayout {',
  "  kind: 'param';",
  '  index: number;',
  '}',
  '',
  '/** A discriminated union: the branch is picked by the exact wire value of `property`. */',
  'export interface UnionDateLayout {',
  "  kind: 'union';",
  '  property: string;',
  '  branches: Record<string, DateLayout>;',
  '}',
  '',
  '/** Every member applies to the same value, one per `allOf` member that holds a date. */',
  'export interface AllDateLayout {',
  "  kind: 'all';",
  '  members: DateLayout[];',
  '}',
  '',
  '/** Where a value keeps its dates. */',
  'export type DateLayout =',
  '  | DateKind',
  '  | ObjectDateLayout',
  '  | ArrayDateLayout',
  '  | RefDateLayout',
  '  | ParamDateLayout',
  '  | UnionDateLayout',
  '  | AllDateLayout;',
  '',
];

/** A `date` is a calendar day in local time both ways, so it reads as the same day on every machine and round-trips. */
const nativeDateAdapterLines = (): string[] => [
  '/** The leading `YYYY-MM-DD` of a `date`, matched without a regex built per value. */',
  'const dayPattern = /^(\\d{4})-(\\d{2})-(\\d{2})/;',
  '',
  'const isDateValue = (value: unknown): value is Date => value instanceof Date;',
  '',
  'const isValidDate = (value: Date): boolean => !Number.isNaN(value.getTime());',
  '',
  '/** A `date` is read as local midnight of its day; `new Date(text)` would read it as UTC midnight. */',
  'const parseDateValue = (kind: DateKind, text: string): Date => {',
  "  if (kind === 'date-time') return new Date(text);",
  '  const day = dayPattern.exec(text);',
  '  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(Number.NaN);',
  '};',
  '',
  '/** The local calendar day; `toISOString` would shift it to the UTC day. */',
  'const formatLocalDay = (value: Date): string =>',
  "  `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;",
  '',
];

/** `dayjs(text)` reads a `date` as local midnight and `format` writes local parts, so a calendar day round-trips. */
const dayjsAdapterLines = (): string[] => [
  'const isDateValue = (value: unknown): value is Dayjs => dayjs.isDayjs(value);',
  '',
  'const isValidDate = (value: Dayjs): boolean => value.isValid();',
  '',
  '/** A `date` is read as local midnight of its day. */',
  'const parseDateValue = (_kind: DateKind, text: string): Dayjs => dayjs(text);',
  '',
  '/** The local calendar day. */',
  "const formatLocalDay = (value: Dayjs): string => value.format('YYYY-MM-DD');",
  '',
];

const dateWalkerLines = (): string[] => [
  '/** A layout together with the generic arguments of the reference that reached it. */',
  'interface BoundDateLayout {',
  '  layout: DateLayout;',
  '  args: (BoundDateLayout | null)[];',
  '}',
  '',
  "type DateDirection = 'read' | 'write';",
  '',
  '/** The arguments of a reference that binds none, shared so that visiting one allocates nothing. */',
  'const noArgs: (BoundDateLayout | null)[] = [];',
  '',
  'const isJsonObject = (value: unknown): value is Record<string, unknown> =>',
  "  typeof value === 'object' && value !== null && !Array.isArray(value);",
  '',
  '/** Own keys only, so a wire value like `constructor` never finds a prototype member. */',
  'const ownEntry = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>',
  '  record && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;',
  '',
  '/** Reading turns a string into a date object; writing turns a date object at a `date` position into its local day. */',
  'const convertDateValue = (kind: DateKind, value: unknown, direction: DateDirection): unknown => {',
  "  if (direction === 'read') return typeof value === 'string' ? parseDateValue(kind, value) : value;",
  "  if (kind === 'date' && isDateValue(value)) return isValidDate(value) ? formatLocalDay(value) : null;",
  '  return value;',
  '};',
  '',
  '/**',
  ' * Walks a value along its layout. Each direction only converts its own input type, so applying a layout a second',
  ' * time, as an `all` layout may, changes nothing. Objects and arrays are copied, never changed in place. An object',
  ' * whose discriminator matches no union branch is left as it is.',
  ' */',
  'const convertDates = (',
  '  layout: DateLayout,',
  '  value: unknown,',
  '  args: (BoundDateLayout | null)[],',
  '  direction: DateDirection,',
  '): unknown => {',
  '  if (value === null || value === undefined) return value;',
  "  if (typeof layout === 'string') return convertDateValue(layout, value, direction);",
  '  switch (layout.kind) {',
  "    case 'object': {",
  '      if (!isJsonObject(value)) return value;',
  '      const result: Record<string, unknown> = { ...value };',
  '      if (layout.additional === undefined) {',
  '        // Only the declared properties can hold a date, so the value\'s other keys are not visited.',
  '        const { properties } = layout;',
  '        if (properties) {',
  '          for (const key in properties) {',
  '            const itemLayout = properties[key];',
  '            if (itemLayout && Object.prototype.hasOwnProperty.call(result, key)) {',
  '              result[key] = convertDates(itemLayout, result[key], args, direction);',
  '            }',
  '          }',
  '        }',
  '        return result;',
  '      }',
  '      for (const key of Object.keys(result)) {',
  '        const itemLayout = ownEntry(layout.properties, key) ?? (layout.declared?.includes(key) ? undefined : layout.additional);',
  '        if (itemLayout) result[key] = convertDates(itemLayout, result[key], args, direction);',
  '      }',
  '      return result;',
  '    }',
  "    case 'array':",
  '      return Array.isArray(value) ? value.map((item) => convertDates(layout.items, item, args, direction)) : value;',
  "    case 'ref': {",
  '      const target = ownEntry(dateLayouts, layout.name);',
  '      const bound = layout.args ? layout.args.map((arg) => (arg === null ? null : { layout: arg, args })) : noArgs;',
  '      return target ? convertDates(target, value, bound, direction) : value;',
  '    }',
  "    case 'param': {",
  '      const bound = args[layout.index];',
  '      return bound ? convertDates(bound.layout, value, bound.args, direction) : value;',
  '    }',
  "    case 'union': {",
  '      if (!isJsonObject(value)) return value;',
  '      const branch = ownEntry(layout.branches, String(value[layout.property]));',
  '      return branch ? convertDates(branch, value, args, direction) : value;',
  '    }',
  "    case 'all':",
  '      return layout.members.reduce<unknown>((current, member) => convertDates(member, current, args, direction), value);',
  '  }',
  '};',
  '',
  '/** Turns the strings at date positions of a parsed body into date objects. */',
  "const readDates = <T>(layout: DateLayout, value: T): T => convertDates(layout, value, noArgs, 'read') as T;",
  '',
  '/** A copy of a request body with each `date` value as its local `YYYY-MM-DD`; `date-time` values keep their own `toJSON`. */',
  "const writeDates = (layout: DateLayout, value: unknown): unknown => convertDates(layout, value, noArgs, 'write');",
  '',
];

const dateParamFormatterLines = (dateObject: 'Date' | 'Dayjs'): string[] => [
  '/** Formats a date parameter for the path, query, a header or a cookie: `date-time` as ISO, `date` as the local day. */',
  `export const formatDateParam = (value: ${dateObject}, kind: DateKind): string => {`,
  "  if (!isValidDate(value)) throw new RangeError('Invalid date parameter');",
  "  return kind === 'date' ? formatLocalDay(value) : value.toISOString();",
  '};',
  '',
];

/**
 * With dates as objects the hooks see wire values, so their comments say so rather than suggesting date conversion.
 * With `nullableType: 'undefined'` the reviver's comment says that nulls become `undefined` after it runs.
 */
const apiConfigLines = (convertsDates: boolean, stripsNulls: boolean): string[] => [
  '/**',
  ' * Configuration for API clients.',
  ' */',
  'export interface ApiConfig {',
  '  /** Base URL for all API requests (e.g., "https://api.example.com") */',
  '  baseUrl: string;',
  '  /**',
  '   * Default headers to include with every request.',
  '   * Can be a static object, a sync function, or an async function.',
  '   *',
  '   * @example',
  '   * // Static headers',
  "   * headers: { 'X-Api-Key': 'abc' }",
  '   *',
  '   * @example',
  '   * // Dynamic headers (async)',
  '   * headers: async () => ({',
  "   *   'Authorization': `Bearer ${await getToken()}`",
  '   * })',
  '   */',
  '  headers?: ApiHeaders;',
  '  /**',
  '   * Transform values when parsing JSON responses.',
  ...(convertsDates
    ? ['   * Receives the raw wire values; date fields are converted to date objects after it runs.']
    : ['   * Useful for converting date strings to Date/dayjs objects.']),
  ...(stripsNulls
    ? ['   * Every `null` is turned into `undefined` after it runs, so a `null` it returns arrives as `undefined` too.']
    : []),
  '   */',
  '  reviver?: JsonReviver;',
  '  /**',
  '   * Transform values when serializing JSON request bodies.',
  ...(convertsDates
    ? ['   * Receives the wire values; date objects have already become ISO or `YYYY-MM-DD` strings.']
    : ['   * Useful for converting Date/dayjs objects to ISO strings.']),
  '   */',
  '  replacer?: JsonReplacer;',
  '  /**',
  '   * The `fetch` every request is sent with, instead of the global one: a test double, a polyfill, or one that adds',
  '   * logging or retries.',
  '   */',
  '  fetch?: typeof fetch;',
  '  /**',
  "   * Defaults merged into every request, such as `credentials: 'include'` for cookie authentication, `cache` or",
  '   * `mode`. The method, body and headers the generated method sets always win, and so does a signal passed in',
  '   * `RequestOptions`; give headers in `headers` instead.',
  '   */',
  '  requestInit?: RequestInit;',
  '}',
  '',
];

const apiErrorLines = (errorTypeList: string[]): string[] => {
  const errorBodyType = errorTypeList.length > 0 ? 'ApiErrorBody' : 'unknown';
  const lines: string[] = [];

  if (errorTypeList.length === 1) {
    lines.push('/**', ' * Type of the error response body.', ' */', `export type ApiErrorBody = ${errorTypeList[0]};`, '');
  } else if (errorTypeList.length > 1) {
    lines.push(
      '/**',
      ' * Union of all possible error response body types.',
      ' */',
      `export type ApiErrorBody = ${errorTypeList.join(' | ')};`,
      '',
    );
  }

  lines.push(
    '/** The most of the response text an `ApiError` message carries. */',
    'const MAX_ERROR_TEXT_LENGTH = 500;',
    '',
    '/**',
    ' * Error thrown when an API request fails (non-2xx response), or when a success response declared non-nullable',
    ' * arrives with an empty body. The message carries the response text, cut at 500 characters. `body` is the parsed',
    ' * JSON, typed as the declared error schemas; it is absent when the response was',
    ' * not JSON, and it may be a different shape for responses the API itself did not produce, such as a 401 or 403',
    ' * from authentication middleware or an ASP.NET validation 400. `bodyText` keeps the whole response text for those.',
    ' */',
    `export class ApiError extends Error {`,
    '  /** HTTP status code */',
    '  status: number;',
    '  /** HTTP status text */',
    '  statusText: string;',
    '  /** Response headers, e.g. `WWW-Authenticate` or `Retry-After` */',
    '  headers: Headers;',
    '  /** Parsed response body, if available */',
    `  body?: ${errorBodyType};`,
    '  /** The whole response text, unparsed and not cut */',
    '  bodyText?: string;',
    '',
    '  /**',
    '   * @param message - Replaces the message built from the status line and the response text, for a failure the',
    '   *   status line does not explain (an empty body for a response declared non-nullable).',
    '   */',
    `  constructor(status: number, statusText: string, headers: Headers, body?: ${errorBodyType}, bodyText?: string, message?: string) {`,
    '    const detail = bodyText?.trim() ?? "";',
    '    const shown = detail.length > MAX_ERROR_TEXT_LENGTH ? `${detail.slice(0, MAX_ERROR_TEXT_LENGTH)}...` : detail;',
    '    // HTTP/2 has no status text, so browsers give an empty one: drop it rather than leave a dangling colon.',
    '    const head = statusText ? `HTTP ${status}: ${statusText}` : `HTTP ${status}`;',
    '    super(message ?? (shown ? `${head} - ${shown}` : head));',
    '    this.name = "ApiError";',
    '    this.status = status;',
    '    this.statusText = statusText;',
    '    this.headers = headers;',
    '    this.body = body;',
    '    this.bodyText = bodyText;',
    '  }',
    '}',
    '',
  );
  return lines;
};

const formDataLines = (): string[] => [
  '/**',
  ' * Serialize a single value for a FormData field.',
  ' * Arrays are expanded — one append per item.',
  ' * null/undefined fields are omitted.',
  ' * Nested plain objects are rejected at runtime with a clear error.',
  ' */',
  'const serializeFormDataValue = (formData: FormData, key: string, value: unknown): void => {',
  '  if (value === null || value === undefined) {',
  '    return;',
  '  }',
  '  if (Array.isArray(value)) {',
  '    for (const item of value) {',
  '      serializeFormDataValue(formData, key, item);',
  '    }',
  '    return;',
  '  }',
  '  if (value instanceof Blob) {',
  '    formData.append(key, value);',
  '    return;',
  '  }',
  "  if (value instanceof Date || (typeof (value as {toISOString?: unknown}).toISOString === 'function')) {",
  '    formData.append(key, (value as {toISOString(): string}).toISOString());',
  '    return;',
  '  }',
  "  if (typeof value === 'object') {",
  '    throw new Error(',
  '      `FormData serialization error: field "${key}" is a plain object. ` +',
  "        'Flatten the schema or use application/json instead.',",
  '    );',
  '  }',
  '  formData.append(key, String(value));',
  '};',
  '',
];

/**
 * What a binary response's file name is read with. The order is the one the C# `ReadFileResponseAsync` uses: the
 * RFC 5987 `filename*` first, then `filename`. Written as a raw template since it is mostly regex backslashes.
 */
const fileNameLines = (): string[] =>
  String.raw`/**
 * The file name a Content-Disposition header declares: the RFC 5987 filename*=UTF-8''... (percent-decoded) first, then
 * filename="..." or an unquoted filename=.... Undefined when the header is absent or carries no usable name.
 */
const fileNameFromContentDisposition = (header: string | null): string | undefined => {
  if (header === null) return undefined;
  const extended = /(?:^|;)\s*filename\*\s*=\s*UTF-8'[^']*'([^;]*)/i.exec(header)?.[1];
  if (extended !== undefined) {
    try {
      const decoded = decodeURIComponent(extended.trim());
      if (decoded !== '') return decoded;
    } catch {
      // Malformed percent-encoding: fall back to the plain parameter.
    }
  }
  const plain = /(?:^|;)\s*filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/i.exec(header)?.[1]?.trim();
  if (plain === undefined) return undefined;
  const name = plain.startsWith('"') ? plain.slice(1, -1).replace(/\\(.)/g, '$1') : plain;
  return name === '' ? undefined : name;
};
`.split('\n');

/** With `nullableType: 'undefined'` a parsed body holds no `null`: the types say `undefined`, so the values do too. */
const nullStripLines = (): string[] => [
  '/** An object literal or `Object.create(null)`: what `JSON.parse` makes, and nothing a `reviver` or a class returns. */',
  'const isPlainObject = (value: object): value is Record<string, unknown> => {',
  '  const prototype = Object.getPrototypeOf(value);',
  '  return prototype === Object.prototype || prototype === null;',
  '};',
  '',
  '/**',
  ' * Turns every JSON `null` into `undefined`, in place. It walks only arrays and plain objects, so a `Date` or a dayjs',
  ' * object that a `reviver` returned is left as it is. Runs on freshly parsed JSON, which nothing else holds yet, and',
  ' * before dates become objects.',
  ' */',
  'const nullsToUndefined = (value: unknown): unknown => {',
  '  if (value === null) return undefined;',
  '  if (Array.isArray(value)) {',
  '    for (let index = 0; index < value.length; index++) value[index] = nullsToUndefined(value[index]);',
  "  } else if (typeof value === 'object' && isPlainObject(value)) {",
  '    for (const key in value) value[key] = nullsToUndefined(value[key]);',
  '  }',
  '  return value;',
  '};',
  '',
];

/**
 * The base class and its `request()`. With dates as objects, `request()` also takes the layouts a generated method
 * passes: the body is converted before it is serialized, and the parsed success and error bodies after parsing.
 */
const baseClassLines = (suffix: string, errorBodyType: string, convertsDates: boolean, stripsNulls: boolean): string[] => {
  // Without date conversion the body is sent as the caller passed it.
  const body = convertsDates ? 'payload' : 'options.body';
  const isMultipart = convertsDates
    ? 'options?.multipart && payload !== undefined'
    : 'options?.multipart && options.body !== undefined';
  const hasJsonBody = convertsDates ? 'payload !== undefined' : 'options?.body !== undefined';

  return [
    '/**',
    ` * Base class for all generated API clients.`,
    ' */',
    `export class Base${suffix} {`,
    '  protected config: ApiConfig;',
    '',
    '  constructor(config: ApiConfig) {',
    '    this.config = config;',
    '  }',
    '',
    '  /**',
    '   * Make an HTTP request to the API.',
    '   */',
    '  protected async request<T>(',
    '    method: string,',
    '    path: string,',
    '    options?: {',
    '      query?: Record<string, unknown>;',
    '      body?: unknown;',
    '      multipart?: boolean;',
    '      /**',
    "       * The declared body content type, when `application/json` would be wrong. It wins over a Blob's own type, which",
    '       * is sent only when the declared type is a wildcard (such as `image/*`), so none is passed.',
    '       */',
    '      contentType?: string;',
    '      /** A success body declared as text or binary is read as such, whatever content type the server sends. */',
    "      responseKind?: 'text' | 'blob';",
    '      /**',
    '       * What an empty JSON success body (a 204, or no content) becomes: `null`, or an `ApiError` for a response',
    '       * declared non-nullable. Absent, it is `undefined`.',
    '       */',
    "      emptyBody?: 'null' | 'error';",
    '      /** The media types the declared success response offers, sent as `Accept` unless a header already sets it. */',
    '      accept?: string;',
    '      headers?: Record<string, string>;',
    '      signal?: AbortSignal;',
    ...(convertsDates
      ? [
          '      /** Where the success body keeps its dates. */',
          '      responseLayout?: DateLayout;',
          '      /** Where the request body keeps its `date` values. */',
          '      bodyLayout?: DateLayout;',
          '      /** Where the error body keeps its dates, when all error responses share one schema. */',
          '      errorLayout?: DateLayout;',
        ]
      : []),
    '    },',
    '  ): Promise<T> {',
    '    // Build URL with query parameters. Concatenated, not `new URL(path, baseUrl)` — the',
    '    // generated path always starts with "/", which as an absolute-path reference would',
    '    // replace any path prefix on baseUrl (".../v1" + "/pets" -> "/pets").',
    '    const base = this.config.baseUrl.endsWith("/") ? this.config.baseUrl.slice(0, -1) : this.config.baseUrl;',
    '    const search = new URLSearchParams();',
    '',
    '    if (options?.query) {',
    '      for (const [key, value] of Object.entries(options.query)) {',
    '        if (value === undefined || value === null) continue;',
    '        if (Array.isArray(value)) {',
    '          // OAS default: form + explode=true → one entry per item',
    '          for (const item of value) {',
    '            if (item !== undefined && item !== null) {',
    '              search.append(key, String(item));',
    '            }',
    '          }',
    '        } else {',
    '          search.set(key, String(value));',
    '        }',
    '      }',
    '    }',
    '    // A string, not a `URL`: `new URL` rejects a relative baseUrl ("/api", ""), which `fetch` accepts.',
    '    const queryString = search.toString();',
    '    const url = queryString ? `${base}${path}?${queryString}` : `${base}${path}`;',
    '',
    '    // Resolve config headers (static, sync function, or async function)',
    '    const configHeaders: Record<string, string> =',
    "      typeof this.config.headers === 'function'",
    '        ? await this.config.headers()',
    '        : this.config.headers ?? {};',
    '',
    '    // Merge headers: config headers < per-request headers',
    '    const headers: Record<string, string> = {',
    '      ...configHeaders,',
    '      ...options?.headers,',
    '    };',
    '    // The declared response types go out as Accept, unless the config or this request already set one.',
    "    if (options?.accept && !Object.keys(headers).some((name) => name.toLowerCase() === 'accept')) {",
    "      headers['Accept'] = options.accept;",
    '    }',
    "    // Only a Content-Type given for this request is the caller's choice. One from the config is a default, and it",
    '    // gives way to what the body needs: a Blob\'s type, a declared JSON type, or no type at all for multipart.',
    "    const isContentType = (name: string): boolean => name.toLowerCase() === 'content-type';",
    '    const callerSetContentType = Object.keys(options?.headers ?? {}).some(isContentType);',
    '    const replaceContentType = (value: string | undefined): void => {',
    '      for (const name of Object.keys(headers)) if (isContentType(name)) delete headers[name];',
    "      if (value) headers['Content-Type'] = value;",
    '    };',
    '',
    ...(convertsDates
      ? [
          '    // `date` values become their local day in a copy, so the caller\'s object is never changed.',
          '    const payload = options?.bodyLayout ? writeDates(options.bodyLayout, options.body) : options?.body;',
          '',
        ]
      : ['    const payload = options?.body;', '']),
    '    // Serialize body: multipart → FormData (browser sets Content-Type with boundary);',
    '    // JSON → JSON.stringify (with optional replacer); no body → undefined.',
    '    let body: BodyInit | undefined;',
    `    if (${isMultipart}) {`,
    '      const formData = new FormData();',
    `      for (const [key, value] of Object.entries(${body} as Record<string, unknown>)) {`,
    '        serializeFormDataValue(formData, key, value);',
    '      }',
    '      body = formData;',
    '      // No Content-Type: fetch sets it with the multipart boundary.',
    '      if (!callerSetContentType) replaceContentType(undefined);',
    '    } else if (payload instanceof Blob) {',
    '      // A binary body goes as it is, with the declared type as the Content-Type, else (a wildcard) its own type.',
    "      if (!callerSetContentType) replaceContentType(options?.contentType ?? (payload.type || undefined));",
    '      body = payload;',
    `    } else if (${hasJsonBody}) {`,
    "      if (!callerSetContentType) replaceContentType(options?.contentType ?? 'application/json');",
    `      body = JSON.stringify(${body}, this.config.replacer);`,
    '    }',
    '',
    '    // Make request. The config defaults go first, so what this request sets wins. `send` is called unbound: a',
    "    // browser's `fetch` throws when called as a method of the config object.",
    '    const send = this.config.fetch ?? fetch;',
    '    const response = await send(url, {',
    '      ...this.config.requestInit,',
    '      method,',
    '      headers,',
    '      body,',
    '      signal: options?.signal ?? this.config.requestInit?.signal,',
    '    });',
    '',
    '    // Handle errors. The text is kept for the error message; the body is its parsed JSON, when it is JSON.',
    '    if (!response.ok) {',
    '      const errorText = await response.text().catch(() => "");',
    `      let body: ${errorBodyType} | undefined;`,
    '      try {',
    `        body = ${stripsNulls ? `nullsToUndefined(JSON.parse(errorText, this.config.reviver)) as ${errorBodyType}` : 'JSON.parse(errorText, this.config.reviver)'};`,
    '      } catch {',
    '        // Ignore JSON parse errors for error responses',
    '      }',
    ...(convertsDates
      ? ['      if (options?.errorLayout) body = readDates(options.errorLayout, body);']
      : []),
    '      throw new ApiError(response.status, response.statusText, response.headers, body, errorText);',
    '    }',
    '',
    '    // A success without a body: 204 No Content, or any 2xx that sends an empty one. A method declared to return',
    '    // text or a file gets an empty one, as its type promises. A JSON response gets what `emptyBody` says, and one',
    '    // declared non-nullable throws rather than hand back an `undefined` its type does not admit.',
    '    const kind = options?.responseKind;',
    '    const emptyBody = (): T => {',
    "      if (kind === 'text') return '' as T;",
    "      if (kind === 'blob') return new Blob([]) as T;",
    "      if (options?.emptyBody === 'null') return null as T;",
    "      if (options?.emptyBody === 'error') {",
    '        const message = `HTTP ${response.status}: the response body was empty, but the response is declared non-nullable.`;',
    "        throw new ApiError(response.status, response.statusText, response.headers, undefined, '', message);",
    '      }',
    '      return undefined as T;',
    '    };',
    "    if (response.status === 204 || response.headers.get('content-length') === '0') return emptyBody();",
    '',
    '    // A body declared as text or binary is read as declared. Otherwise the response content type picks:',
    '    // text/* is a string, JSON (or no content type) is parsed, anything else is binary.',
    "    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();",
    "    if (kind === 'text' || (kind === undefined && contentType.startsWith('text/'))) {",
    '      const text = await response.text();',
    "      return text === '' ? emptyBody() : (text as T);",
    '    }',
    "    if (kind === 'blob' || (contentType !== '' && contentType !== 'application/json' && !contentType.endsWith('+json'))) {",
    '      // A File is a Blob that also carries the name the server declared; without one it stays a plain Blob.',
    '      const blob = await response.blob();',
    "      const fileName = fileNameFromContentDisposition(response.headers.get('content-disposition'));",
    '      return (fileName === undefined ? blob : new File([blob], fileName, { type: blob.type })) as unknown as T;',
    '    }',
    '',
    ...(convertsDates
      ? [
          '    // Parse JSON with the optional reviver, which sees wire values, then convert the dates.',
          '    const text = await response.text();',
          "    if (text.trim() === '') return emptyBody();",
          `    const parsed = ${stripsNulls ? 'nullsToUndefined(JSON.parse(text, this.config.reviver))' : 'JSON.parse(text, this.config.reviver)'};`,
          '    return (options?.responseLayout ? readDates(options.responseLayout, parsed) : parsed) as T;',
        ]
      : [
          '    // Parse JSON response with optional reviver',
          '    const text = await response.text();',
          "    if (text.trim() === '') return emptyBody();",
          `    return ${stripsNulls ? 'nullsToUndefined(JSON.parse(text, this.config.reviver))' : 'JSON.parse(text, this.config.reviver)'} as T;`,
        ]),
    '  }',
    '}',
    '',
  ];
};
