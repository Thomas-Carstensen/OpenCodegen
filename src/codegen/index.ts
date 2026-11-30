import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import prettier from 'prettier';
import type {OpenAPIV3} from 'openapi-types';
import {applyCSharpCodegenDefaults, applyCodegenDefaults, type ResolvedCodegenConfig, type OpenCodegenConfig} from '../config/schema.js';
import {generateBase, tsGeneratedTypeNames} from './typescript/base.js';
import {CSHARP_GENERATED_TYPE_NAMES} from './csharp/base.js';
import {generateClients, collectErrorTypes} from './typescript/clients.js';
import {createGenerationContext, declareSchemas, renderTypesFile} from './typescript/types.js';
import {analyzeDateLayouts, renderDateLayoutsFile} from './typescript/dates.js';
import {analyseDocument, type DocumentAnalysis} from './document-analysis.js';
import {generateCsharpCode} from './csharp/index.js';
import {findBodylessSuccessOperations} from './operations.js';
import {namingOptions, type NamingOptions} from './naming.js';
import {normalizeInlinedUnionVariants} from './discriminated-unions.js';

/** Map of filename to generated content. */
export type GeneratedFiles = Map<string, string>;

/** The single language-dispatch point in the pipeline. */
export const generateCode = (doc: OpenAPIV3.Document, config: OpenCodegenConfig): GeneratedFiles => {
  // Language-neutral rewrite, so both generators see union variants as references.
  const normalized = normalizeInlinedUnionVariants(doc);

  // Defaults are applied here and nowhere below. The naming hooks stay behind: only `analyseDocument` reads them.
  if (config.language === 'csharp') {
    const codegen = applyCSharpCodegenDefaults(config.codegen);
    const analysis = analyse(normalized, namingOptions(config.codegen, codegen.clientSuffix, CSHARP_GENERATED_TYPE_NAMES));
    return generateCsharpCode(normalized, codegen, analysis);
  }

  const codegen = applyCodegenDefaults(config.codegen);
  const analysis = analyse(normalized, namingOptions(config.codegen, codegen.clientSuffix, tsGeneratedTypeNames(codegen)));
  return generateTypeScriptCode(normalized, codegen, analysis);
};

/**
 * Everything language-neutral is read once, here: classifyGenerics warns, so a second run would print every warning
 * twice, and every name is settled before either generator runs.
 */
const analyse = (doc: OpenAPIV3.Document, naming: NamingOptions): DocumentAnalysis => {
  const analysis = analyseDocument(doc, naming);
  warnAboutSuffixedInlineNames(analysis);
  warnAboutBodylessSuccessResponses(doc, analysis);
  return analysis;
};

/** One warning listing every inline type that took a numeral suffix, with where it sits and what holds its name. */
const warnAboutSuffixedInlineNames = (analysis: DocumentAnalysis): void => {
  const {suffixed} = analysis.names;
  if (suffixed.length === 0) return;

  const listed = suffixed.map((s) => `  ${s.location}: ${s.name} (${s.wanted} is ${s.heldBy})`).join('\n');
  console.warn(
    `${suffixed.length} inline schema(s) would take a type name already in use, so a numeral suffix was added. ` +
      `Suffixes follow the schemas' locations, so reordering the spec does not change them:\n${listed}`,
  );
};

/** One warning for every operation whose generated method returns nothing though it declares a 2xx without content. */
const warnAboutBodylessSuccessResponses = (doc: OpenAPIV3.Document, analysis: DocumentAnalysis): void => {
  const bodyless = findBodylessSuccessOperations(doc, analysis.operations);
  if (bodyless.length === 0) return;

  const listed = bodyless.map((op) => `  ${op.method.toUpperCase()} ${op.path}`).join('\n');
  console.warn(
    `${bodyless.length} operation(s) declare a success response without content, so the generated methods return nothing ` +
      `and any body the server sends is unreachable:\n${listed}\n` +
      'If an operation returns a body, declare its content type in the spec.',
  );
};

/** Generates types.ts, dates.ts when a schema reaches a date object, base.ts, and one <tag>-client.ts per tag. */
const generateTypeScriptCode = (
  doc: OpenAPIV3.Document,
  config: ResolvedCodegenConfig,
  analysis: DocumentAnalysis,
): GeneratedFiles => {
  const files: GeneratedFiles = new Map();

  // One emitter context for the schemas and the operations, so an inline type an operation names lands in types.ts.
  // The schemas are declared first, which runs the dictionary-key checks before any client-side resolution.
  const ctx = createGenerationContext(doc, config, analysis);
  const schemaDeclarations = declareSchemas(ctx, analysis);

  // With dateType 'string' dates stay strings, so nothing is analysed and nothing can throw.
  const dateAnalysis = config.dateType === 'string' ? undefined : analyzeDateLayouts(doc, analysis.generics);
  const hasDateLayouts = dateAnalysis !== undefined && dateAnalysis.layouts.size > 0;

  const errorTypes = collectErrorTypes(ctx, analysis);
  const clientFiles = generateClients(ctx, analysis, dateAnalysis);

  // Rendered once every operation is resolved, so it holds the types they named.
  files.set('types.ts', renderTypesFile(ctx, schemaDeclarations));
  if (hasDateLayouts) {
    files.set('dates.ts', renderDateLayoutsFile(dateAnalysis.layouts));
  }
  files.set('base.ts', generateBase({config, errorTypes, hasDateLayouts}));
  for (const [fileName, content] of clientFiles) {
    files.set(fileName, content);
  }

  return files;
};

/** Formats with the user's resolved Prettier config; a failure here means invalid syntax in generated output (a codegen bug). */
const formatWithPrettier = async (filePath: string, content: string): Promise<string> => {
  const userConfig = await prettier.resolveConfig(filePath);
  try {
    return await prettier.format(content, {
      ...userConfig,
      filepath: filePath,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to format generated file ${filePath} with Prettier. ` +
        `This usually indicates invalid syntax in the generated code (a codegen bug).\n\n` +
        `Prettier error: ${message}`,
    );
  }
};

/** Writes generated files to the target directory; .ts files go through Prettier, .cs files are written verbatim (no C# parser available). */
export const writeGeneratedFiles = async (files: GeneratedFiles, targetDir: string): Promise<void> => {
  await mkdir(targetDir, {recursive: true});

  // Independent files, so format+write runs concurrently rather than serially.
  await Promise.all(
    Array.from(files, async ([filename, content]) => {
      const filePath = join(targetDir, filename);
      const output = filename.endsWith('.cs') ? content : await formatWithPrettier(filePath, content);
      await writeFile(filePath, output, 'utf-8');
    }),
  );
};
