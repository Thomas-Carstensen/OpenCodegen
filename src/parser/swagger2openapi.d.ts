// swagger2openapi ships no type declarations. This covers the one function the Swagger 2.0 adapter calls.
declare module 'swagger2openapi' {
  /** What a conversion resolves with: the options it was given, with the converted document as `openapi`. */
  export interface ConvertResult {
    openapi: object;
  }

  /** Converts a parsed Swagger 2.0 document. `patch` fixes small errors in the source instead of failing on them. */
  export function convertObj(swagger: object, options: {patch?: boolean}): Promise<ConvertResult>;
}
