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

/**
 * Code generation options for the C# target. Smaller than `CodegenConfig` -
 * `int64Type`, `nullableType`, `propertyNameStyle`, `dateType`, `enumType`,
 * and `methodNameStyle` have no C# equivalent (see root CLAUDE.md).
 */
export interface CSharpCodegenConfig extends NamingHooks {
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
}

export interface CodegenConfig extends NamingHooks {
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
} as const satisfies {[K in keyof ResolvedCodegenConfig]-?: readonly NonNullable<CodegenConfig[K]>[]};

/** Legal values of every enumerated C# option; `namespace` is free text and checked by the loader. */
export const CSHARP_CODEGEN_CHOICES = {
  objectStyle: ['class', 'record'],
  setterStyle: ['init', 'set'],
  clientSuffix: ['Client', 'Api'],
} as const satisfies {[K in Exclude<keyof ResolvedCSharpCodegenConfig, 'namespace'>]-?: readonly NonNullable<CSharpCodegenConfig[K]>[]};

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

/** Same role as `ResolvedCodegenConfig`, for the C# arm. */
export type ResolvedCSharpCodegenConfig = Required<Omit<CSharpCodegenConfig, keyof NamingHooks>>;

/** Single source of truth for `CodegenConfig` defaults. */
export const applyCodegenDefaults = (config: Partial<CodegenConfig>): ResolvedCodegenConfig => ({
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
  namespace: config.namespace,
  objectStyle: config.objectStyle ?? 'class',
  setterStyle: config.setterStyle ?? 'init',
  clientSuffix: config.clientSuffix ?? 'Client',
});
