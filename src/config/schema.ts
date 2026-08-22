/**
 * Configuration for OpenCodegen.
 *
 * Create an `opencodegen.config.ts` file in your project root:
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
 * The config is a discriminated union on `language`. Omitting `language` means
 * TypeScript, so configs written before the C# target existed are unchanged.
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

/**
 * Code generation options for the C# target.
 *
 * Deliberately smaller than `CodegenConfig`: several TypeScript knobs have no C#
 * counterpart. `int64Type` dissolves (C# `long` is a true 64-bit integer),
 * `nullableType` dissolves (nullable reference types use `?`),
 * `propertyNameStyle` dissolves (properties are always PascalCase, with
 * `[JsonPropertyName]` when the wire name differs), `dateType` dissolves
 * (`format: date-time` maps to `DateTimeOffset`, `format: date` to `DateOnly`),
 * `enumType` dissolves (always a real C# `enum`), and `methodNameStyle`
 * dissolves (operationId with path-segment fallback is the only naming).
 */
export interface CSharpCodegenConfig {
  /**
   * Namespace declared by every generated file. Required - there is no sensible
   * default, and a wrong guess produces code that compiles but doesn't resolve
   * from the consumer's own namespace.
   *
   * @example 'Contoso.Api.Client'
   */
  namespace: string;

  /**
   * Whether generated DTOs are classes or records.
   *
   * Records are emitted property-style (`{ get; init; }` bodies), never positional,
   * so the two styles differ only in the declaration keyword and record's
   * value-equality semantics.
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

export interface CodegenConfig {
  /**
   * How to represent date and date-time fields in generated types.
   *
   * - `'string'` - Dates are typed as `string` (safer, no parsing needed)
   * - `'Date'` - Dates are typed as `Date` (requires parsing from JSON)
   * - `'dayjs'` - Dates are typed as `Dayjs` (requires `dayjs` package installed)
   *   Automatically generates reviver/replacer for JSON serialization.
   *
   * @default 'string'
   */
  dateType: 'string' | 'Date' | 'dayjs';

  /**
   * How to generate TypeScript types for OpenAPI enums.
   *
   * - `'constObject'` - Const object with derived type (recommended):
   *   ```ts
   *   const Status = { Active: 'active', Inactive: 'inactive' } as const;
   *   type Status = typeof Status[keyof typeof Status];
   *   ```
   * - `'union'` - String union type: `type Status = 'active' | 'inactive'`
   * - `'enum'` - TypeScript enum: `enum Status { Active = 'active' }`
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
   * How to represent `integer` fields with `format: int64` in generated types.
   *
   * JavaScript's `number` type cannot safely represent all 64-bit integer values
   * (precision is lost above 2^53 - 1). C# `long` fields (common for database IDs
   * and large counters) are serialized as int64 and frequently exceed this limit.
   *
   * - `'number'` - Use `number` (default; backward-compatible, but may lose precision for large values)
   * - `'bigint'` - Use `bigint` (safe for all int64 values; requires JSON parsing with a reviver)
   * - `'string'` - Use `string` (safe, no parsing needed; common for APIs that serialize large IDs as strings)
   *
   * @default 'number'
   */
  int64Type?: 'number' | 'bigint' | 'string';
}

/**
 * Helper function to define configuration with type checking and autocomplete.
 *
 * @example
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
 */
export const defineConfig = (config: OpenCodegenConfig): OpenCodegenConfig => {
  return config;
};

/**
 * Fill in defaults for any unset codegen options. Centralised so types.ts and
 * index.ts can't drift out of sync.
 */
export const applyCodegenDefaults = (config: Partial<CodegenConfig>): Required<CodegenConfig> => ({
  dateType: config.dateType ?? 'string',
  enumType: config.enumType ?? 'constObject',
  propertyNameStyle: config.propertyNameStyle ?? 'original',
  nullableType: config.nullableType ?? 'null',
  methodNameStyle: config.methodNameStyle ?? 'operationId',
  clientSuffix: config.clientSuffix ?? 'Client',
  int64Type: config.int64Type ?? 'number',
});

/**
 * Fill in defaults for any unset C# codegen options. Same single-source-of-truth
 * role as `applyCodegenDefaults`, for the C# arm of the config union.
 */
export const applyCSharpCodegenDefaults = (config: CSharpCodegenConfig): Required<CSharpCodegenConfig> => ({
  namespace: config.namespace,
  objectStyle: config.objectStyle ?? 'class',
  setterStyle: config.setterStyle ?? 'init',
  clientSuffix: config.clientSuffix ?? 'Client',
});
