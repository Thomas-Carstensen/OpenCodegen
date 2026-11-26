import type {OpenAPIV3} from 'openapi-types';
import {
  applyCSharpCodegenDefaults,
  applyCodegenDefaults,
  type CSharpCodegenConfig,
  type CodegenConfig,
} from '../../src/config/schema.js';
import {analyseDocument} from '../../src/codegen/document-analysis.js';
import {classifyGenerics} from '../../src/codegen/generics.js';
import {generateBase as generateBaseWithDefaults, type GenerateBaseOptions} from '../../src/codegen/typescript/base.js';
import {
  collectErrorTypes as collectErrorTypesWithAnalysis,
  generateClients as generateClientsWithAnalysis,
} from '../../src/codegen/typescript/clients.js';
import {generateTypes as generateTypesWithAnalysis} from '../../src/codegen/typescript/types.js';
import {analyzeDateLayouts} from '../../src/codegen/typescript/dates.js';
import {generateCsharpCode as generateCsharpCodeWithAnalysis} from '../../src/codegen/csharp/index.js';
import {generateCsharpClients as generateCsharpClientsWithAnalysis} from '../../src/codegen/csharp/clients.js';
import {generateCsharpTypes as generateCsharpTypesWithAnalysis} from '../../src/codegen/csharp/types.js';
import {createCsharpContext as createCsharpContextWithClassification} from '../../src/codegen/csharp/type-map.js';

/**
 * The inner generators take a config with its defaults applied and the document analysis `generateCode` ran once.
 * Tests call them directly with a partial config and a bare document, so these wrappers do what `generateCode` does
 * before it dispatches: apply the defaults and analyse the document.
 */

export const generateTypes = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): string =>
  generateTypesWithAnalysis(doc, applyCodegenDefaults(config), analyseDocument(doc));

export const collectErrorTypes = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): Set<string> =>
  collectErrorTypesWithAnalysis(doc, applyCodegenDefaults(config), analyseDocument(doc));

export const generateClients = (doc: OpenAPIV3.Document, config: Partial<CodegenConfig>): Map<string, string> => {
  const fullConfig = applyCodegenDefaults(config);
  const analysis = analyseDocument(doc);
  // With dateType 'string' nothing is analysed, as in `generateCode`.
  const dates = fullConfig.dateType === 'string' ? undefined : analyzeDateLayouts(doc, analysis.generics);
  return generateClientsWithAnalysis(doc, fullConfig, analysis, dates);
};

export const generateBase = (configOrOptions: Partial<CodegenConfig> | (Omit<GenerateBaseOptions, 'config'> & {config: Partial<CodegenConfig>})): string =>
  generateBaseWithDefaults(
    'config' in configOrOptions
      ? {...configOrOptions, config: applyCodegenDefaults(configOrOptions.config)}
      : applyCodegenDefaults(configOrOptions),
  );

export const generateCsharpTypes = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): string =>
  generateCsharpTypesWithAnalysis(doc, applyCSharpCodegenDefaults(config), analyseDocument(doc));

export const generateCsharpClients = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> =>
  generateCsharpClientsWithAnalysis(doc, applyCSharpCodegenDefaults(config), analyseDocument(doc));

export const generateCsharpCode = (doc: OpenAPIV3.Document, config: CSharpCodegenConfig): Map<string, string> =>
  generateCsharpCodeWithAnalysis(doc, applyCSharpCodegenDefaults(config), analyseDocument(doc));

export const createCsharpContext = (doc: OpenAPIV3.Document) =>
  createCsharpContextWithClassification(doc, classifyGenerics(doc));
