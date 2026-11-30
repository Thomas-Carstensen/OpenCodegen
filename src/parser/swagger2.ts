/**
 * Swagger 2.0 support through the optional `swagger2openapi` peer dependency, imported only when a document declares
 * `swagger: "2.0"`, so an OpenAPI 3 user never needs it. The bundled CLI keeps it external, so the import resolves
 * against the consumer's own installation.
 */

/** Converts a parsed Swagger 2.0 document into an OpenAPI 3.0 one. */
export type Swagger2Converter = (swagger: object) => Promise<object>;

/** Loads the converter, or gives undefined when `swagger2openapi` is not installed. A parameter, so a test can drive both paths. */
export type Swagger2ConverterLoader = () => Promise<Swagger2Converter | undefined>;

/** The install command the not-installed error names. */
export const SWAGGER2OPENAPI_INSTALL = 'npm install --save-dev swagger2openapi';

/** Whether an import failed because `swagger2openapi` itself is missing, not because of an error inside it. */
const isMissingPackage = (error: unknown): boolean => {
  const {code, message} = error as {code?: unknown; message?: unknown};
  const notFound = code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND';
  return notFound && typeof message === 'string' && message.includes('swagger2openapi');
};

/**
 * Imports `swagger2openapi` and converts with its `patch` option, which repairs the small errors common in generated
 * Swagger 2.0 documents (a missing `type` beside `items`, say) instead of failing on them.
 */
export const loadSwagger2Converter: Swagger2ConverterLoader = async () => {
  let module: typeof import('swagger2openapi') & {default?: typeof import('swagger2openapi')};
  try {
    module = await import('swagger2openapi');
  } catch (error) {
    if (isMissingPackage(error)) return undefined;
    throw error;
  }
  // A CommonJS package: its exports arrive as named exports or on `default`, depending on the runtime.
  const {convertObj} = module.default ?? module;
  return async (swagger) => (await convertObj(swagger, {patch: true})).openapi;
};

/**
 * Converts a Swagger 2.0 document in memory. Without `swagger2openapi` installed this throws what 0.4.0 said about
 * every Swagger 2.0 document, plus the install command.
 */
export const convertSwagger2 = async (
  swagger: object,
  version: string,
  load: Swagger2ConverterLoader = loadSwagger2Converter,
): Promise<object> => {
  const convert = await load();
  if (!convert) {
    throw new Error(
      `Invalid OpenAPI document: this is a Swagger ${version} (OpenAPI 2.x) spec, which is not supported without the ` +
        `optional swagger2openapi package. OpenCodegen requires OpenAPI 3.0+. Install swagger2openapi ` +
        `(\`${SWAGGER2OPENAPI_INSTALL}\`) to have OpenCodegen convert it, or convert your spec with a tool like ` +
        `swagger2openapi (https://github.com/Mermade/oas-kit).`,
    );
  }
  return convert(swagger);
};
