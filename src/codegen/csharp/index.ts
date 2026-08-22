import type {OpenAPIV3} from 'openapi-types';
import {applyCSharpCodegenDefaults, type CSharpCodegenConfig} from '../../config/schema.js';
import {classifyGenerics} from '../generics.js';
import {generateCsharpBase} from './base.js';
import {generateCsharpClients} from './clients.js';
import {generateCsharpTypes} from './types.js';

/**
 * Generate the full C# output: `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs`
 * per OpenAPI tag. Mirrors `typescript/index`'s role (types before clients — client
 * generation resolves schema references to already-decided C# type names, including
 * generic instantiations, the same dependency the TS generator has via its shared
 * classification).
 *
 * `classifyGenerics` runs exactly once here and is threaded into every downstream
 * generator; it has `console.warn` side effects (see `generics.ts`), so calling it a
 * second time anywhere in this call tree would double-print warnings.
 */
export const generateCsharpCode = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> => {
  const files = new Map<string, string>();

  const classification = classifyGenerics(doc);
  // Defaults applied once here and threaded down, same discipline as `classification`
  // above — the emitters no longer each re-derive them from the raw config.
  const fullConfig = applyCSharpCodegenDefaults(config);

  files.set('Types.cs', generateCsharpTypes(doc, fullConfig, classification));
  files.set('BaseClient.cs', generateCsharpBase(fullConfig));

  const clientFiles = generateCsharpClients(doc, fullConfig, classification);
  for (const [fileName, content] of clientFiles) {
    files.set(fileName, content);
  }

  return files;
};
