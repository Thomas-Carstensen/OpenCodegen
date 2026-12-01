import type {OpenAPIV3} from 'openapi-types';
import type {ResolvedCSharpCodegenConfig} from '../../config/schema.js';
import type {DocumentAnalysis} from '../document-analysis.js';
import {createGeneratedFileSet, type GeneratedFiles} from '../generated-files.js';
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
): GeneratedFiles => {
  const files = createGeneratedFileSet();
  const ctx = createCsharpContext(doc, analysis, config);
  generateCsharpClients(analysis, ctx, files);
  files.add({name: 'Types.cs', content: generateCsharpTypes(ctx), source: 'the types file'});
  files.add({name: 'BaseClient.cs', content: generateCsharpBase(config), source: 'the base client file'});
  return files.files;
};
