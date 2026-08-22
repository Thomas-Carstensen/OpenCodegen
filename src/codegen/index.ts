import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import prettier from 'prettier';
import type {OpenAPIV3} from 'openapi-types';
import {applyCodegenDefaults, type OpenCodegenConfig, type TypeScriptConfig} from '../config/schema.js';
import {generateBase} from './typescript/base.js';
import {generateClients, collectErrorTypes} from './typescript/clients.js';
import {generateTypes} from './typescript/types.js';
import {classifyGenerics} from './generics.js';
import {generateCsharpCode} from './csharp/index.js';

export {generateTypes} from './typescript/types.js';
export {generateBase} from './typescript/base.js';
export {generateClients} from './typescript/clients.js';
export {generateCsharpCode} from './csharp/index.js';

/**
 * Map of filename to generated content.
 */
export type GeneratedFiles = Map<string, string>;

/**
 * Generate all code files from an OpenAPI document.
 * Returns a map of filename to content.
 *
 * This is the single language-dispatch point - nothing upstream of here knows
 * about target languages, and nothing downstream handles more than one.
 */
export const generateCode = (doc: OpenAPIV3.Document, config: OpenCodegenConfig): GeneratedFiles => {
  if (config.language === 'csharp') {
    return generateCsharpCode(doc, config.codegen);
  }

  return generateTypeScriptCode(doc, config);
};

/**
 * Generate the TypeScript client files (types.ts, base.ts, one <tag>-client.ts per tag).
 */
const generateTypeScriptCode = (doc: OpenAPIV3.Document, config: TypeScriptConfig): GeneratedFiles => {
  const files: GeneratedFiles = new Map();
  const fullConfig = applyCodegenDefaults(config.codegen);

  // Classify generics once — result is shared by every downstream generator.
  const classification = classifyGenerics(doc);

  const errorTypes = collectErrorTypes(doc, fullConfig, classification);

  const typesContent = generateTypes(doc, fullConfig, classification);
  files.set('types.ts', typesContent);

  const baseContent = generateBase({config: fullConfig, errorTypes});
  files.set('base.ts', baseContent);

  const clientFiles = generateClients(doc, fullConfig, classification);
  for (const [fileName, content] of clientFiles) {
    files.set(fileName, content);
  }

  return files;
};

/**
 * Format file content with Prettier.
 * Resolves the user's prettier config (walks up from the file's location);
 * falls back to prettier defaults if no config is found.
 * Throws a descriptive error if formatting fails (e.g. invalid syntax in
 * generated output - this would indicate a codegen bug).
 */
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

/**
 * Write generated files to the target directory.
 * Creates the directory if it doesn't exist.
 *
 * TypeScript output is formatted with Prettier before being written. C# output
 * is written verbatim - Prettier has no C# parser, so the C# emitters are
 * responsible for producing already-formatted source.
 */
export const writeGeneratedFiles = async (files: GeneratedFiles, targetDir: string): Promise<void> => {
  // Ensure target directory exists
  await mkdir(targetDir, {recursive: true});

  // Files are independent (distinct filenames, no shared state), so format+write runs
  // concurrently rather than serially — a spec with many tags emits one client file per
  // tag, and each .ts file pays a Prettier config resolution plus a disk write.
  await Promise.all(
    Array.from(files, async ([filename, content]) => {
      const filePath = join(targetDir, filename);
      const output = filename.endsWith('.cs') ? content : await formatWithPrettier(filePath, content);
      await writeFile(filePath, output, 'utf-8');
    }),
  );
};
