import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import prettier from 'prettier';
import type {OpenAPIV3} from 'openapi-types';
import {applyCodegenDefaults, type OpenCodegenConfig} from '../config/schema.js';
import {generateBase} from './base.js';
import {generateClients, collectErrorTypes} from './clients.js';
import {generateTypes} from './types.js';
import {classifyGenerics} from './generics.js';

export {generateTypes} from './types.js';
export {generateBase} from './base.js';
export {generateClients} from './clients.js';

/**
 * Map of filename to generated content.
 */
export type GeneratedFiles = Map<string, string>;

/**
 * Generate all code files from an OpenAPI document.
 * Returns a map of filename to content.
 */
export const generateCode = (doc: OpenAPIV3.Document, config: OpenCodegenConfig): GeneratedFiles => {
  const files: GeneratedFiles = new Map();
  const fullConfig = applyCodegenDefaults(config.codegen);

  // Classify generics once — result is shared by every downstream generator.
  const classification = classifyGenerics(doc);

  const errorTypes = collectErrorTypes(doc, fullConfig, classification);

  const typesContent = generateTypes(doc, config.codegen, classification);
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
 * Each file is formatted with Prettier before being written.
 */
export const writeGeneratedFiles = async (files: GeneratedFiles, targetDir: string): Promise<void> => {
  // Ensure target directory exists
  await mkdir(targetDir, {recursive: true});

  // Write each file
  for (const [filename, content] of files) {
    const filePath = join(targetDir, filename);
    const formatted = await formatWithPrettier(filePath, content);
    await writeFile(filePath, formatted, 'utf-8');
  }
};
