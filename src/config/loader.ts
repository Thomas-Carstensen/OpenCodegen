import {pathToFileURL} from 'node:url';
import type {OpenCodegenConfig} from './schema.js';

/** Load a TS/JS config file. Bun imports it natively, no transpilation step. */
export const loadConfig = async (configPath: string): Promise<OpenCodegenConfig> => {
  const configUrl = pathToFileURL(configPath).href;

  let configModule;
  try {
    configModule = await import(configUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not load config file: ${message}`);
  }

  const config = configModule.default as OpenCodegenConfig | undefined;

  if (!config) {
    throw new Error(
      `Config file ${configPath} has no default export. ` +
        `Use \`export default defineConfig({...})\` or \`export default { ... }\`.`,
    );
  }

  return config;
};
