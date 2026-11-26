import {pathToFileURL} from 'node:url';
import {isReservedKeyword} from '../codegen/csharp/identifiers.js';
import type {OpenCodegenConfig} from './schema.js';

// A C# identifier: a letter or underscore, then letters, digits, connectors, combining marks and formatting characters.
const CSHARP_IDENTIFIER = /^[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{Nd}\p{Mn}\p{Mc}\p{Pc}\p{Cf}]*$/u;

/**
 * Checks a loaded config's shape at runtime, because a config file is plain JS that the type
 * system never saw. Throws a named error for the first problem found, and returns the config
 * narrowed to `OpenCodegenConfig`.
 */
export const validateConfig = (config: object, configPath: string): OpenCodegenConfig => {
  const fields = config as {language?: unknown; codegen?: unknown};
  const where = `Config file ${configPath}`;

  if (fields.language !== undefined && fields.language !== 'typescript' && fields.language !== 'csharp') {
    throw new Error(
      `${where}: unknown \`language\` ${JSON.stringify(fields.language)}. Use 'typescript' or 'csharp', or omit it for TypeScript.`,
    );
  }

  if (typeof fields.codegen !== 'object' || fields.codegen === null || Array.isArray(fields.codegen)) {
    throw new Error(`${where}: missing \`codegen\` object. Use \`codegen: {}\` to accept every default.`);
  }

  if (fields.language === 'csharp') {
    const namespace = (fields.codegen as {namespace?: unknown}).namespace;
    if (typeof namespace !== 'string') {
      throw new Error(`${where}: \`codegen.namespace\` is required for language 'csharp' and must be a string.`);
    }
    const segments = namespace.split('.');
    const bad = segments.find((segment) => !CSHARP_IDENTIFIER.test(segment) || isReservedKeyword(segment));
    if (bad !== undefined) {
      throw new Error(
        `${where}: \`codegen.namespace\` ${JSON.stringify(namespace)} is not a legal dotted C# identifier ` +
          `(segment ${JSON.stringify(bad)}). Use names like 'Contoso.Api.Client'.`,
      );
    }
  }

  return config as OpenCodegenConfig;
};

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

  const config = configModule.default as object | undefined;

  if (!config) {
    throw new Error(
      `Config file ${configPath} has no default export. ` +
        `Use \`export default defineConfig({...})\` or \`export default { ... }\`.`,
    );
  }

  return validateConfig(config, configPath);
};
