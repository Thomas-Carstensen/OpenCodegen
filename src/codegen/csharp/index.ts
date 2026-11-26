import type {OpenAPIV3} from 'openapi-types';
import type {CSharpCodegenConfig} from '../../config/schema.js';
import type {DocumentAnalysis} from '../document-analysis.js';
import {generateCsharpBase} from './base.js';
import {generateCsharpClients} from './clients.js';
import {generateCsharpTypes} from './types.js';

/**
 * Generate the full C# output: `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs`
 * per OpenAPI tag. Types generate before clients — client generation resolves schema
 * references to already-decided C# type names, including generic instantiations.
 *
 * The `analysis` (generics classification, operations, validated dictionary keys) is read once by
 * `generateCode` and threaded into every generator: `classifyGenerics` has `console.warn` side
 * effects, so running it again would double-print. `config` already has its defaults applied.
 */
export const generateCsharpCode = (
  doc: OpenAPIV3.Document,
  config: Required<CSharpCodegenConfig>,
  analysis: DocumentAnalysis,
): Map<string, string> => {
  const files = new Map<string, string>();

  files.set('Types.cs', generateCsharpTypes(doc, config, analysis));
  files.set('BaseClient.cs', generateCsharpBase(config));

  const clientFiles = generateCsharpClients(doc, config, analysis);
  for (const [fileName, content] of clientFiles) {
    // A tag named e.g. `Base` yields `BaseClient.cs` and would silently overwrite the shared
    // base — taking BaseClient/ApiException/FileResponse with it.
    if (files.has(fileName)) {
      throw new Error(
        `Generated client file '${fileName}' collides with a reserved OpenCodegen output file. ` +
          `Rename the OpenAPI tag it came from, or set a different 'clientSuffix'.`,
      );
    }
    files.set(fileName, content);
  }

  return files;
};
