import type {OpenAPIV3} from 'openapi-types';
import {
  applyCSharpCodegenDefaults,
  applyCodegenDefaults,
  type CSharpCodegenConfig,
  type CodegenConfig,
} from '../../src/config/schema.js';
import {analyseDocument, type DocumentAnalysis} from '../../src/codegen/document-analysis.js';
import {csharpNamingOptions, typeScriptNamingOptions} from '../../src/codegen/index.js';
import {createGeneratedFileSet} from '../../src/codegen/generated-files.js';
import {generateBase as generateBaseWithDefaults, type GenerateBaseOptions} from '../../src/codegen/typescript/base.js';
import {generateCsharpBase as generateCsharpBaseWithDefaults} from '../../src/codegen/csharp/base.js';
import {
  collectErrorTypes as collectErrorTypesWithAnalysis,
  generateClients as generateClientsWithAnalysis,
} from '../../src/codegen/typescript/clients.js';
import {
  createGenerationContext,
  declareSchemas,
  renderTypesFile,
  type GenerationContext,
} from '../../src/codegen/typescript/types.js';
import {analyzeDateLayouts} from '../../src/codegen/typescript/dates.js';
import {generateCsharpCode as generateCsharpCodeWithAnalysis} from '../../src/codegen/csharp/index.js';
import {generateCsharpClients as generateCsharpClientsWithAnalysis} from '../../src/codegen/csharp/clients.js';
import {buildCsharpMethod, renderCsharpMethod} from '../../src/codegen/csharp/method.js';
import {generateCsharpTypes as generateCsharpTypesWithAnalysis} from '../../src/codegen/csharp/types.js';
import {
  createCsharpContext as createCsharpContextWithAnalysis,
  type CsharpGenerationContext,
} from '../../src/codegen/csharp/type-map.js';
import type {RawOperation} from '../../src/codegen/operations.js';

/**
 * The inner generators take a config with its defaults applied and the document analysis `generateCode` ran once.
 * Tests call them directly with a partial config and a bare document, so these wrappers do what `generateCode` does
 * before it dispatches: apply the defaults and analyse the document, naming hooks included.
 */

const analyseTs = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): DocumentAnalysis =>
  analyseDocument(doc, typeScriptNamingOptions({language: 'typescript', codegen: applyCodegenDefaults(config), naming: config}));

const analyseCsharp = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): DocumentAnalysis =>
  analyseDocument(doc, csharpNamingOptions({language: 'csharp', codegen: applyCSharpCodegenDefaults(config), naming: config}));

/** The `types.ts` of the component schemas alone, with no operation resolved. */
export const generateTypes = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): string => {
  const analysis = analyseTs(doc, config);
  const ctx = createGenerationContext(doc, applyCodegenDefaults(config), analysis);
  return renderTypesFile(ctx, declareSchemas(ctx, analysis), []);
};

export const collectErrorTypes = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): Set<string> => {
  const analysis = analyseTs(doc, config);
  return collectErrorTypesWithAnalysis(createGenerationContext(doc, applyCodegenDefaults(config), analysis), analysis);
};

export const generateClients = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): Map<string, string> => {
  const fullConfig = applyCodegenDefaults(config);
  const analysis = analyseTs(doc, config);
  // With dateType 'string' nothing is analysed, as in `generateCode`.
  const dates = fullConfig.dateType === 'string' ? undefined : analyzeDateLayouts(doc, analysis.generics, analysis.mergedProperties);
  const files = createGeneratedFileSet();
  generateClientsWithAnalysis(createGenerationContext(doc, fullConfig, analysis), analysis, dates, files);
  return files.files;
};

export const generateBase = (configOrOptions: Partial<CodegenConfig> | (Omit<GenerateBaseOptions, 'config'> & {config: Partial<CodegenConfig>})): string =>
  generateBaseWithDefaults(
    'config' in configOrOptions
      ? {...configOrOptions, config: applyCodegenDefaults(configOrOptions.config)}
      : applyCodegenDefaults(configOrOptions),
  );

/**
 * The type emitter's context for a document that also holds `schemas`, which a test then emits one by one with
 * `generateInterface`: every schema it emits must be in the document, since its type name comes from the name table.
 */
export const typeContext = (
  doc: OpenAPIV3.Document,
  config: Partial<CodegenConfig>,
  schemas: Record<string, OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject> = {},
): GenerationContext => {
  const withSchemas = {...doc, components: {...doc.components, schemas: {...doc.components?.schemas, ...schemas}}};
  return createGenerationContext(withSchemas, applyCodegenDefaults(config), analyseTs(withSchemas, config));
};

/** `Types.cs` of the component schemas alone: no operation is resolved, so their inline types are not in it. */
export const generateCsharpTypes = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): string =>
  generateCsharpTypesWithAnalysis(createCsharpContextWithAnalysis(doc, analyseCsharp(doc, config), applyCSharpCodegenDefaults(config)));

/** The client files alone. The inline types their operations reach are in `generateCsharpCode`'s `Types.cs`. */
export const generateCsharpClients = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> => {
  const analysis = analyseCsharp(doc, config);
  const files = createGeneratedFileSet();
  generateCsharpClientsWithAnalysis(analysis, createCsharpContextWithAnalysis(doc, analysis, applyCSharpCodegenDefaults(config)), files);
  return files.files;
};

export const generateCsharpCode = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> =>
  generateCsharpCodeWithAnalysis(doc, applyCSharpCodegenDefaults(config), analyseCsharp(doc, config));

/** `BaseClient.cs` for a partial C# config, its defaults applied. */
export const generateCsharpBase = (config: CSharpCodegenConfig): string => generateCsharpBaseWithDefaults(applyCSharpCodegenDefaults(config));

export const createCsharpContext = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig = {namespace: 'Test.Api'}) =>
  createCsharpContextWithAnalysis(doc, analyseCsharp(doc, config), applyCSharpCodegenDefaults(config));

/** One C# client method, rendered as a member of its client class, named by its full base name. */
export const generateCsharpMethod = (raw: RawOperation, ctx: CsharpGenerationContext): string =>
  renderCsharpMethod(buildCsharpMethod(raw, ctx));
