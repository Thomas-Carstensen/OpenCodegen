import type {OpenAPIV3} from 'openapi-types';
import {applyCSharpCodegenDefaults, type CSharpCodegenConfig} from '../../config/schema.js';
import {classifyGenerics} from '../generics.js';
import {resolveDictionaryKeys} from '../dictionary-keys.js';
import {generateCsharpBase} from './base.js';
import {generateCsharpClients} from './clients.js';
import {generateCsharpTypes} from './types.js';

/**
 * Generate the full C# output: `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs`
 * per OpenAPI tag. Types generate before clients — client generation resolves schema
 * references to already-decided C# type names, including generic instantiations.
 *
 * `classifyGenerics` runs exactly once here and is threaded into every downstream
 * generator — it has `console.warn` side effects, so calling it again would double-print.
 */
export const generateCsharpCode = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> => {
  const files = new Map<string, string>();

  // Before anything is emitted, so a broken x-dictionary-key throws with its location.
  resolveDictionaryKeys(doc);

  const classification = classifyGenerics(doc);
  // Defaults applied once here and threaded down, same discipline as `classification` above.
  const fullConfig = applyCSharpCodegenDefaults(config);

  files.set('Types.cs', generateCsharpTypes(doc, fullConfig, classification));
  files.set('BaseClient.cs', generateCsharpBase(fullConfig));

  const clientFiles = generateCsharpClients(doc, fullConfig, classification);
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
