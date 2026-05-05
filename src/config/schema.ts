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
 */
export interface OpenCodegenConfig {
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

  /**
   * Code generation options that affect the generated TypeScript output.
   */
  codegen: CodegenConfig;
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
