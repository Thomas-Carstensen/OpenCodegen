import type {OpenAPIV3} from 'openapi-types';

/**
 * An OpenAPI 3.1 document of `schemas` and `paths`, for a test that builds its spec inline. `overrides` replaces any
 * top-level field (`info`, `tags`).
 */
export const openApiDoc = (
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject> = {},
  paths: OpenAPIV3.PathsObject = {},
  overrides: Partial<OpenAPIV3.Document> = {},
): OpenAPIV3.Document => ({
  openapi: '3.1.0',
  info: {title: 'Test', version: '1.0.0'},
  paths,
  components: {schemas},
  ...overrides,
});
