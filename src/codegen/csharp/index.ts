import type {OpenAPIV3} from 'openapi-types';
import type {ResolvedCSharpCodegenConfig} from '../../config/schema.js';
import type {DocumentAnalysis} from '../document-analysis.js';
import {generateCsharpBase} from './base.js';
import {generateCsharpClients} from './clients.js';
import {generateCsharpTypes} from './types.js';
import {createCsharpContext} from './type-map.js';

/**
 * Generate the full C# output: `Types.cs`, `BaseClient.cs`, and one `{Tag}Client.cs` per OpenAPI tag.
 *
 * One context runs through both passes, so every synthesised type is declared once, in `Types.cs`. The clients are
 * generated first, since resolving their operations is what queues the inline types of operation schemas, and
 * `Types.cs` is rendered once everything is queued. Every name was settled by the name table, so nothing in the
 * client files depends on `Types.cs` having been rendered.
 *
 * The `analysis` (generics classification, operations, validated dictionary keys) is read once by
 * `generateCode` and threaded into every generator: `classifyGenerics` has `console.warn` side
 * effects, so running it again would double-print. `config` already has its defaults applied.
 */
export const generateCsharpCode = (
  doc: OpenAPIV3.Document,
  config: ResolvedCSharpCodegenConfig,
  analysis: DocumentAnalysis,
): Map<string, string> => {
  const ctx = createCsharpContext(doc, analysis);
  const clientFiles = generateCsharpClients(config, analysis, ctx);

  const files = new Map<string, string>();
  files.set('Types.cs', generateCsharpTypes(config, ctx));
  files.set('BaseClient.cs', generateCsharpBase(config));
  // A tag cannot overwrite `BaseClient.cs`: the name table reserves `BaseClient` for the base class.
  for (const [fileName, content] of clientFiles) files.set(fileName, content);

  return files;
};
