import {pathToFileURL} from 'node:url';
import type {OpenCodegenConfig} from './schema.js';

/**
 * Load a TypeScript/JavaScript config file.
 * Bun natively supports TypeScript imports, so no transpilation needed.
 *
 * @param configPath - Absolute path to the config file
 * @returns The loaded configuration object
 */
export const loadConfig = async (configPath: string): Promise<OpenCodegenConfig> => {
  // Convert path to file URL for dynamic import
  const configUrl = pathToFileURL(configPath).href;

  // Import the config file (Bun handles TypeScript natively)
  let configModule;
  try {
    configModule = await import(configUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not load config file: ${message}`);
  }

  // Get the default export
  const config = configModule.default as OpenCodegenConfig | undefined;

  if (!config) {
    throw new Error(
      `Config file ${configPath} has no default export. ` +
        `Use \`export default defineConfig({...})\` or \`export default { ... }\`.`,
    );
  }

  return config;
};
