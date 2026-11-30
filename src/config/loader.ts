import {pathToFileURL} from 'node:url';
import {findIllegalNamespaceSegment} from './csharp-namespace.js';
import {
  CSHARP_BOOLEAN_OPTIONS,
  CSHARP_CODEGEN_CHOICES,
  NAMING_HOOKS,
  TS_BOOLEAN_OPTIONS,
  TS_CODEGEN_CHOICES,
  findInvalidChoice,
  type OpenCodegenConfig,
} from './schema.js';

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
    throw new Error(`${where}: missing \`codegen\` object. Add one with the options the README lists for your language.`);
  }

  const codegen = fields.codegen as Record<string, unknown>;
  const invalid = findInvalidChoice(codegen, fields.language === 'csharp' ? CSHARP_CODEGEN_CHOICES : TS_CODEGEN_CHOICES);
  if (invalid) {
    throw new Error(
      `${where}: unknown \`codegen.${invalid.option}\` ${JSON.stringify(invalid.value)}. ` +
        `Use ${invalid.legal.map((choice) => `'${choice}'`).join(', ')}, or omit it for the default.`,
    );
  }

  const booleanOptions: readonly string[] = fields.language === 'csharp' ? CSHARP_BOOLEAN_OPTIONS : TS_BOOLEAN_OPTIONS;
  const notABoolean = booleanOptions.find((option) => codegen[option] !== undefined && typeof codegen[option] !== 'boolean');
  if (notABoolean) {
    throw new Error(
      `${where}: \`codegen.${notABoolean}\` must be true or false, got ${JSON.stringify(codegen[notABoolean])}. ` +
        'Use a boolean, or omit it for the default.',
    );
  }

  // A TypeScript `enum` is a closed declaration, so there is no type to widen with the values it does not list.
  if (fields.language !== 'csharp' && codegen.openEnums === true && codegen.enumType === 'enum') {
    throw new Error(
      `${where}: \`codegen.openEnums\` cannot widen a TypeScript \`enum\`. Use \`enumType\` 'constObject' or 'union' with it.`,
    );
  }

  const notAFunction = NAMING_HOOKS.find((hook) => codegen[hook] !== undefined && typeof codegen[hook] !== 'function');
  if (notAFunction) {
    throw new Error(
      `${where}: \`codegen.${notAFunction}\` must be a function that returns a name or undefined, ` +
        `got ${JSON.stringify(codegen[notAFunction])}. Use a function, or omit it for the default naming.`,
    );
  }

  if (fields.language === 'csharp') {
    const namespace = (fields.codegen as {namespace?: unknown}).namespace;
    if (typeof namespace !== 'string') {
      throw new Error(`${where}: \`codegen.namespace\` is required for language 'csharp' and must be a string.`);
    }
    const bad = findIllegalNamespaceSegment(namespace);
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
