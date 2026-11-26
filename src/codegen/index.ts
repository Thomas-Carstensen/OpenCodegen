import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import prettier from 'prettier';
import type {OpenAPIV3} from 'openapi-types';
import {applyCodegenDefaults, type OpenCodegenConfig, type TypeScriptConfig} from '../config/schema.js';
import {generateBase} from './typescript/base.js';
import {generateClients, collectErrorTypes} from './typescript/clients.js';
import {generateTypes} from './typescript/types.js';
import {analyzeDateLayouts, renderDateLayoutsFile} from './typescript/dates.js';
import {classifyGenerics} from './generics.js';
import {generateCsharpCode} from './csharp/index.js';
import {normalizeInlinedUnionVariants} from './discriminated-unions.js';

export {generateTypes} from './typescript/types.js';
export {generateBase} from './typescript/base.js';
export {generateClients} from './typescript/clients.js';
export {generateCsharpCode} from './csharp/index.js';

/** Map of filename to generated content. */
export type GeneratedFiles = Map<string, string>;

/** The single language-dispatch point in the pipeline. */
export const generateCode = (doc: OpenAPIV3.Document, config: OpenCodegenConfig): GeneratedFiles => {
  // Language-neutral rewrite, so both generators see union variants as references.
  const normalized = normalizeInlinedUnionVariants(doc);

  if (config.language === 'csharp') {
    return generateCsharpCode(normalized, config.codegen);
  }

  return generateTypeScriptCode(normalized, config);
};

/** Generates types.ts, dates.ts when a schema reaches a date object, base.ts, and one <tag>-client.ts per tag. */
const generateTypeScriptCode = (doc: OpenAPIV3.Document, config: TypeScriptConfig): GeneratedFiles => {
  const files: GeneratedFiles = new Map();
  const fullConfig = applyCodegenDefaults(config.codegen);

  // Must be called only once per run — classifyGenerics has console.warn side effects.
  const classification = classifyGenerics(doc);

  // Types first: generateTypes validates every x-dictionary-key, so a broken one throws with its
  // location before any client-side type resolution reads it.
  const typesContent = generateTypes(doc, fullConfig, classification);
  files.set('types.ts', typesContent);

  // With dateType 'string' dates stay strings, so nothing is analysed and nothing can throw.
  const dateAnalysis = fullConfig.dateType === 'string' ? undefined : analyzeDateLayouts(doc, classification);
  const hasDateLayouts = dateAnalysis !== undefined && dateAnalysis.layouts.size > 0;
  if (hasDateLayouts) {
    files.set('dates.ts', renderDateLayoutsFile(dateAnalysis.layouts));
  }

  const errorTypes = collectErrorTypes(doc, fullConfig, classification);

  const baseContent = generateBase({config: fullConfig, errorTypes, hasDateLayouts});
  files.set('base.ts', baseContent);

  const clientFiles = generateClients(doc, fullConfig, classification, dateAnalysis);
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
