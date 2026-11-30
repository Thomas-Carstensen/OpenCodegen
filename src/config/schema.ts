/**
 * Configuration for OpenCodegen. Create an `opencodegen.config.ts`:
 * ```ts
 * import { defineConfig } from 'opencodegen';
 *
 * export default defineConfig({
 *   source: './openapi.yaml',
 *   target: './src/api',
 *   codegen: {
 *     dateType: 'string',
 *     enumType: 'union',
 *   },
 * });
 * ```
 *
 * Discriminated union on `language`; omitting it means TypeScript.
 */
export type OpenCodegenConfig = TypeScriptConfig | CSharpConfig;

/**
 * Target language for generated output.
 *
 * - `'typescript'` - TypeScript client (`types.ts`, `base.ts`, `<tag>-client.ts`)
 * - `'csharp'` - C# client (`Types.cs`, `BaseClient.cs`, `{Tag}Client.cs`)
 */
export type TargetLanguage = 'typescript' | 'csharp';

interface ConfigBase {
  /**
   * Path to the OpenAPI specification file.
   * Supports JSON and YAML formats.
   *
   * @example './openapi.yaml'
   * @example './specs/api.json'
   */
  source: string;

  /**
   * Directory where generated code will be written.
   * Will be created if it doesn't exist.
   *
   * @example './src/api'
   * @example './generated'
   */
  target: string;
}

/**
 * Configuration for the TypeScript target (the default when `language` is omitted).
 */
export interface TypeScriptConfig extends ConfigBase {
  /**
   * Target language. Omit or set to `'typescript'` for TypeScript output.
   *
   * @default 'typescript'
   */
  language?: 'typescript';

  /**
   * Code generation options that affect the generated TypeScript output.
   */
  codegen: CodegenConfig;
}

/**
 * Configuration for the C# target.
 *
 * Generated code targets net8.0 (C# 12) with nullable reference types enabled,
 * uses `System.Text.Json`, and depends only on the BCL - no NuGet packages.
 */
export interface CSharpConfig extends ConfigBase {
  /** Target language. */
  language: 'csharp';

  /**
   * Code generation options that affect the generated C# output.
   */
  codegen: CSharpCodegenConfig;
}

/**
 * Resolve the target language of a config. Absent `language` means TypeScript.
 */
export const resolveLanguage = (config: OpenCodegenConfig): TargetLanguage => config.language ?? 'typescript';

/** What the `operationName` hook is told about an operation. */
export interface OperationNameInput {
  /** As declared, or undefined when the spec declares none. */
  operationId?: string;
  /** Upper case, as in `GET /pets`. */
  method: string;
  path: string;
  /** As declared; empty for an untagged operation. */
  tags: string[];
}

/**
 * Hooks that rename what the spec names, without editing a third-party spec. Each returns a base name, which is
 * then cased for the target language (and, for a C# method, given `Async`), or `undefined` to keep the default.
 * The same hooks serve both languages.
 */
export interface NamingHooks {
  /**
   * The base name of an operation's method, replacing its operationId (and the `{Tag}_` prefix stripping).
   *
   * @example operationName: (op) => op.operationId?.replace(/UsingGET\d*$/, '')
   */
  operationName?: (op: OperationNameInput) => string | undefined;

  /**
   * The base name of the type generated for a `components.schemas` entry.
   *
   * @example schemaName: (name) => name.replace(/«|»/g, '')
   */
  schemaName?: (name: string) => string | undefined;

  /**
   * The base name of the client generated for a tag, before the client suffix.
   *
   * @example tagName: (tag) => (tag === 'Energy reports' ? 'Reports' : undefined)
   */
  tagName?: (tag: string) => string | undefined;
}

/** The option names of `NamingHooks`, which the loader checks are functions. */
export const NAMING_HOOKS = ['operationName', 'schemaName', 'tagName'] as const satisfies readonly (keyof NamingHooks)[];

/** Options both languages offer beside the naming hooks. */
export interface SharedCodegenOptions extends NamingHooks {
  /**
   * Whether enum types also accept values the spec does not list, so a server that adds a value does not break
   * the client. TypeScript widens each enum type with `| (string & {})` (or `| (number & {})`), which needs
   * `enumType` `'constObject'` or `'union'`. C# gives each string enum an `Unknown` member (`UnknownValue` when
   * `Unknown` is taken) that an unlisted value reads as. Dictionary key types are unaffected.
   *
   * @default false
   */
  openEnums?: boolean;

  /**
   * Operations whose success response is meant to have no body, by operationId or as `METHOD /path`
   * (`'GET /health'`). Generation warns about every operation whose success response declares no content, since a
   * body the server sends would be unreachable. A listed operation is left out of that warning.
   *
   * @example acknowledgedBodylessOperations: ['deletePet', 'POST /pets/{id}/archive']
   * @default []
   */
  acknowledgedBodylessOperations?: string[];

  /**
   * Whether a run deletes the files an earlier run generated into `target` and this run did not, such as the client
   * of a renamed tag. Only files of the run's language that carry the generated header are deleted, and only after
   * every file has been written. Turn it off for a folder two configs generate into. `--no-clean` does the same
   * for one run.
   *
   * @default true
   */
  cleanTarget?: boolean;
}

/**
 * Code generation options for the C# target. Smaller than `CodegenConfig` -
 * `int64Type`, `nullableType`, `propertyNameStyle`, `dateType`, `enumType`,
 * and `methodNameStyle` have no C# equivalent (see root CLAUDE.md).
 */
export interface CSharpCodegenConfig extends SharedCodegenOptions {
  /**
   * Namespace declared by every generated file. Required - no sensible default.
   *
   * @example 'Contoso.Api.Client'
   */
  namespace: string;

  /**
   * Whether generated DTOs are classes or records (always property-style, never positional).
   *
   * @default 'class'
   */
  objectStyle?: 'class' | 'record';

  /**
   * Property setter style on generated DTOs.
   *
   * - `'init'` - `{ get; init; }` (immutable after construction)
   * - `'set'` - `{ get; set; }` (mutable)
   *
   * @default 'init'
   */
  setterStyle?: 'init' | 'set';

  /**
   * Suffix for generated client class names.
   *
   * - `'Client'` - `PetsClient`, `StoreClient`
   * - `'Api'` - `PetsApi`, `StoreApi`
   *
   * @default 'Client'
   */
  clientSuffix?: 'Client' | 'Api';

  /**
   * The C# type of a `number` with no `format`. `format: float`, `double` and `decimal` always map to
   * `float`, `double` and `decimal`.
   *
   * @default 'double'
   */
  numberType?: 'double' | 'decimal';

  /**
   * The C# type of a `format: date-time` string. `DateTimeOffset` keeps the offset the server sent. `DateTime`
   * reads a `Z` timestamp as `Kind` `Utc`, one with another offset converted to local time (`Kind` `Local`), and
   * one without an offset as `Kind` `Unspecified`.
   *
   * @default 'DateTimeOffset'
   */
  dateTimeType?: 'DateTimeOffset' | 'DateTime';

  /**
   * What happens to JSON fields a type does not declare.
   *
   * - `'ignore'` - they are dropped when read
   * - `'extensionData'` - the root type of each generated inheritance chain whose schema allows additional
   *   properties gets `[JsonExtensionData] IDictionary<string, JsonElement> AdditionalProperties`, so they survive
   *   a round trip
   *
   * @default 'ignore'
   */
  additionalProperties?: 'ignore' | 'extensionData';

  /**
   * Whether request bodies leave out properties whose value is null, instead of sending `"name": null`.
   *
   * @default false
   */
  omitNullProperties?: boolean;

  /**
   * Whether each client implements an interface of its public methods (`IPetsClient`), and one aggregate client,
   * with its own interface, exposes every client through its interface. Register the aggregate with
   * `services.AddHttpClient<IPetstoreClient, PetstoreClient>(...)`.
   *
   * @default false
   */
  clientInterfaces?: boolean;

  /**
   * The name of the aggregate client `clientInterfaces` generates, its interface named `I` plus this. Without it,
   * the aggregate is named from `info.title` plus `clientSuffix` (`Petstore API` gives `PetstoreAPIClient`).
   * Needs `clientInterfaces: true`.
   *
   * @example 'DaluxClient'
   */
  aggregateClientName?: string;
}

export interface CodegenConfig extends SharedCodegenOptions {
  /**
   * How to represent date and date-time fields in generated types.
   *
   * - `'string'` - Dates are typed as `string` and sent as they are
   * - `'Date'` - Dates are typed as `Date`
   * - `'dayjs'` - Dates are typed as `Dayjs` (requires `dayjs` package installed)
   *
   * With `'Date'` or `'dayjs'` the generated client converts exactly the fields the schema declares as
   * `date` or `date-time`, in responses and request bodies, and formats date parameters as ISO strings.
   * A `date` is a calendar day in local time. The client's `reviver` and `replacer` options still run,
   * on the wire values.
   *
   * @default 'string'
   */
  dateType: 'string' | 'Date' | 'dayjs';

  /**
   * How to generate TypeScript types for OpenAPI enums.
   *
   * - `'constObject'` - const object + derived type (recommended)
   * - `'union'` - string union type
   * - `'enum'` - TypeScript `enum`
   *
   * @default 'constObject'
   */
  enumType: 'constObject' | 'union' | 'enum';

  /**
   * How to name properties in generated interfaces.
   *
   * - `'original'` - Keep property names as defined in the OpenAPI spec (e.g., `created_at`)
   * - `'camelCase'` - Convert to camelCase (e.g., `createdAt`)
   *
   * @default 'original'
   */
  propertyNameStyle: 'original' | 'camelCase';

  /**
   * How to represent nullable fields in generated types.
   *
   * - `'null'` - Use `| null` (e.g., `name: string | null`)
   * - `'undefined'` - Use `| undefined` (e.g., `name: string | undefined`)
   *
   * @default 'null'
   */
  nullableType: 'null' | 'undefined';

  /**
   * How to name methods in generated client classes.
   *
   * - `'operationId'` - Use the operationId from the OpenAPI spec (e.g., `listPets`, `createPet`)
   *
   * @default 'operationId'
   */
  methodNameStyle?: 'operationId';

  /**
   * Suffix for generated client class names.
   *
   * - `'Client'` - `PetsClient`, `StoreClient`
   * - `'Api'` - `PetsApi`, `StoreApi`
   *
   * @default 'Client'
   */
  clientSuffix?: 'Client' | 'Api';

  /**
   * How to represent `integer` fields with `format: int64`. JS `number` loses
   * precision above 2^53-1; use `'bigint'` or `'string'` for large IDs.
   *
   * - `'number'` - default, may lose precision for large values
   * - `'bigint'` - safe, requires JSON parsing with a reviver
   * - `'string'` - safe, no parsing needed
   *
   * @default 'number'
   */
  int64Type?: 'number' | 'bigint' | 'string';
}

/** Identity helper that gives config literals type checking and autocomplete. */
export const defineConfig = (config: OpenCodegenConfig): OpenCodegenConfig => {
  return config;
};

/**
 * Legal values of every enumerated TypeScript option, next to the defaults below so both have one home. The loader
 * rejects anything else with a named error: an unknown value would otherwise pass the types (a config file is plain
 * JS) and silently generate wrong output, such as `generateEnum` emitting `undefined` for an unknown `enumType`.
 */
export const TS_CODEGEN_CHOICES = {
  dateType: ['string', 'Date', 'dayjs'],
  enumType: ['constObject', 'union', 'enum'],
  propertyNameStyle: ['original', 'camelCase'],
  nullableType: ['null', 'undefined'],
  methodNameStyle: ['operationId'],
  clientSuffix: ['Client', 'Api'],
  int64Type: ['number', 'bigint', 'string'],
} as const satisfies {
  [K in Exclude<keyof ResolvedCodegenConfig, TsBooleanOption | ListOption>]-?: readonly NonNullable<CodegenConfig[K]>[];
};

/** Legal values of every enumerated C# option; `namespace` is free text and checked by the loader. */
export const CSHARP_CODEGEN_CHOICES = {
  objectStyle: ['class', 'record'],
  setterStyle: ['init', 'set'],
  clientSuffix: ['Client', 'Api'],
  numberType: ['double', 'decimal'],
  dateTimeType: ['DateTimeOffset', 'DateTime'],
  additionalProperties: ['ignore', 'extensionData'],
} as const satisfies {
  [K in Exclude<keyof ResolvedCSharpCodegenConfig, 'namespace' | CSharpBooleanOption | ListOption>]-?: readonly NonNullable<
    CSharpCodegenConfig[K]
  >[];
};

/** The TypeScript options that are switches, which the loader checks are booleans. */
export const TS_BOOLEAN_OPTIONS = ['openEnums', 'cleanTarget'] as const satisfies readonly (keyof CodegenConfig)[];
type TsBooleanOption = (typeof TS_BOOLEAN_OPTIONS)[number];

/** The C# options that are switches, which the loader checks are booleans. */
export const CSHARP_BOOLEAN_OPTIONS = [
  'openEnums',
  'omitNullProperties',
  'cleanTarget',
  'clientInterfaces',
] as const satisfies readonly (keyof CSharpCodegenConfig)[];
type CSharpBooleanOption = (typeof CSHARP_BOOLEAN_OPTIONS)[number];

/** The options both languages offer that are lists of strings, which the loader checks. */
export const STRING_LIST_OPTIONS = ['acknowledgedBodylessOperations'] as const satisfies readonly (keyof SharedCodegenOptions)[];
type ListOption = (typeof STRING_LIST_OPTIONS)[number];

/** The first option in `codegen` whose value is not one of its legal choices, or undefined when all are. An absent option is fine. */
export const findInvalidChoice = (
  codegen: Readonly<Record<string, unknown>>,
  choices: Readonly<Record<string, readonly string[]>>,
): {option: string; value: unknown; legal: readonly string[]} | undefined => {
  for (const [option, legal] of Object.entries(choices)) {
    const value = codegen[option];
    if (value !== undefined && !legal.includes(value as string)) return {option, value, legal};
  }
  return undefined;
};

/**
 * A TypeScript `codegen` with every default applied: what the generator reads. The naming hooks are not in it,
 * since `analyseDocument` settles every name before a generator runs.
 */
export type ResolvedCodegenConfig = Required<Omit<CodegenConfig, keyof NamingHooks>>;

/**
 * Same role as `ResolvedCodegenConfig`, for the C# arm. `aggregateClientName` is a name, which the name table
 * settles like the hooks' names, so it is not in it either.
 */
export type ResolvedCSharpCodegenConfig = Required<Omit<CSharpCodegenConfig, keyof NamingHooks | 'aggregateClientName'>>;

/** The options both languages share, with every default applied. */
type ResolvedSharedOptions = Required<Omit<SharedCodegenOptions, keyof NamingHooks>>;

/** Single source of truth for the defaults of the options both languages share. */
const applySharedDefaults = (config: SharedCodegenOptions): ResolvedSharedOptions => ({
  openEnums: config.openEnums ?? false,
  acknowledgedBodylessOperations: config.acknowledgedBodylessOperations ?? [],
  cleanTarget: config.cleanTarget ?? true,
});

/** Single source of truth for `CodegenConfig` defaults. */
export const applyCodegenDefaults = (config: Partial<CodegenConfig>): ResolvedCodegenConfig => ({
  ...applySharedDefaults(config),
  dateType: config.dateType ?? 'string',
  enumType: config.enumType ?? 'constObject',
  propertyNameStyle: config.propertyNameStyle ?? 'original',
  nullableType: config.nullableType ?? 'null',
  methodNameStyle: config.methodNameStyle ?? 'operationId',
  clientSuffix: config.clientSuffix ?? 'Client',
  int64Type: config.int64Type ?? 'number',
});

/** Same role as `applyCodegenDefaults`, for the C# arm of the config union. */
export const applyCSharpCodegenDefaults = (config: CSharpCodegenConfig): ResolvedCSharpCodegenConfig => ({
  ...applySharedDefaults(config),
  namespace: config.namespace,
  objectStyle: config.objectStyle ?? 'class',
  setterStyle: config.setterStyle ?? 'init',
  clientSuffix: config.clientSuffix ?? 'Client',
  numberType: config.numberType ?? 'double',
  dateTimeType: config.dateTimeType ?? 'DateTimeOffset',
  additionalProperties: config.additionalProperties ?? 'ignore',
  omitNullProperties: config.omitNullProperties ?? false,
  clientInterfaces: config.clientInterfaces ?? false,
});

/** A TypeScript config resolved once for a run: its options with every default applied, and its naming hooks. */
export interface ResolvedTypeScriptConfig {
  language: 'typescript';
  codegen: ResolvedCodegenConfig;
  naming: NamingHooks;
}

/** A C# config resolved once for a run: as for TypeScript, plus the aggregate client's name the name table settles. */
export interface ResolvedCSharpConfig {
  language: 'csharp';
  codegen: ResolvedCSharpCodegenConfig;
  naming: NamingHooks & Pick<CSharpCodegenConfig, 'aggregateClientName'>;
}

/** A config with its defaults applied, once per run, which everything after loading reads. */
export type ResolvedConfig = ResolvedTypeScriptConfig | ResolvedCSharpConfig;

/** Applies a config's defaults, the one place a run does. */
export const resolveConfig = (config: OpenCodegenConfig): ResolvedConfig =>
  config.language === 'csharp'
    ? {language: 'csharp', codegen: applyCSharpCodegenDefaults(config.codegen), naming: config.codegen}
    : {language: 'typescript', codegen: applyCodegenDefaults(config.codegen), naming: config.codegen};
