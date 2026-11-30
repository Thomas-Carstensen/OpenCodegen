import {pathToFileURL} from 'node:url';
import {errorMessage} from '../errors.js';
import {findIllegalNamespaceSegment} from './csharp-namespace.js';
import {
  CSHARP_BOOLEAN_OPTIONS,
  CSHARP_CODEGEN_CHOICES,
  NAMING_HOOKS,
  STRING_LIST_OPTIONS,
  TS_BOOLEAN_OPTIONS,
  TS_CODEGEN_CHOICES,
  findInvalidChoice,
  type OpenCodegenConfig,
} from './schema.js';

/** The fields of a loaded config the checks read, before any of them is known to hold the right type. */
interface UncheckedConfig {
  language?: unknown;
  source?: unknown;
  target?: unknown;
  codegen?: unknown;
}

/** A `codegen` object, its option values not yet checked. */
type UncheckedCodegen = Readonly<Record<string, unknown>>;

/**
 * Checks a loaded config's shape at runtime, because a config file is plain JS that the type
 * system never saw. Throws a named error for the first problem found, and returns the config
 * narrowed to `OpenCodegenConfig`.
 */
export const validateConfig = (config: object, configPath: string): OpenCodegenConfig => {
  const fields: UncheckedConfig = config;
  const where = `Config file ${configPath}`;

  checkLanguage(fields.language, where);
  checkPaths(fields, where);
  const codegen = checkCodegenObject(fields.codegen, where);
  const csharp = fields.language === 'csharp';
  checkChoices(codegen, csharp, where);
  checkOptionType(codegen, csharp ? CSHARP_BOOLEAN_OPTIONS : TS_BOOLEAN_OPTIONS, isBoolean, BOOLEAN, where);
  checkOptionType(codegen, STRING_LIST_OPTIONS, isStringList, STRING_LIST, where);
  checkOptionType(codegen, NAMING_HOOKS, isFunction, HOOK, where);
  if (csharp) checkCsharpOptions(codegen, where);
  else checkTypeScriptOptions(codegen, where);

  return config as OpenCodegenConfig;
};

const checkLanguage = (language: unknown, where: string): void => {
  if (language !== undefined && language !== 'typescript' && language !== 'csharp') {
    throw new Error(
      `${where}: unknown \`language\` ${JSON.stringify(language)}. Use 'typescript' or 'csharp', or omit it for TypeScript.`,
    );
  }
};

/** `source` and `target` may be left to `--source` and `--target`, but when given they must be strings. */
const checkPaths = (fields: UncheckedConfig, where: string): void => {
  for (const field of ['source', 'target'] as const) {
    const value = fields[field];
    if (value !== undefined && typeof value !== 'string') {
      throw new Error(`${where}: \`${field}\` must be a string, got ${JSON.stringify(value)}.`);
    }
  }
};

const checkCodegenObject = (codegen: unknown, where: string): UncheckedCodegen => {
  if (typeof codegen !== 'object' || codegen === null || Array.isArray(codegen)) {
    throw new Error(`${where}: missing \`codegen\` object. Add one with the options the README lists for your language.`);
  }
  return codegen as UncheckedCodegen;
};

const checkChoices = (codegen: UncheckedCodegen, csharp: boolean, where: string): void => {
  const invalid = findInvalidChoice(codegen, csharp ? CSHARP_CODEGEN_CHOICES : TS_CODEGEN_CHOICES);
  if (invalid) {
    throw new Error(
      `${where}: unknown \`codegen.${invalid.option}\` ${JSON.stringify(invalid.value)}. ` +
        `Use ${invalid.legal.map((choice) => `'${choice}'`).join(', ')}, or omit it for the default.`,
    );
  }
};

/** What an option must hold, worded for the error: what it must be, and what to do instead. */
interface ExpectedType {
  mustBe: string;
  remedy: string;
}

const BOOLEAN: ExpectedType = {mustBe: 'true or false', remedy: 'Use a boolean, or omit it for the default.'};
const STRING_LIST: ExpectedType = {mustBe: 'an array of strings', remedy: 'Use an array of strings, or omit it for the default.'};
const HOOK: ExpectedType = {
  mustBe: 'a function that returns a name or undefined',
  remedy: 'Use a function, or omit it for the default naming.',
};

const isBoolean = (value: unknown): boolean => typeof value === 'boolean';
const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every((entry) => typeof entry === 'string');
const isFunction = (value: unknown): boolean => typeof value === 'function';

/** Throws for the first of `options` that is set to a value `holdsType` refuses. An absent option is fine. */
const checkOptionType = (
  codegen: UncheckedCodegen,
  options: readonly string[],
  holdsType: (value: unknown) => boolean,
  expected: ExpectedType,
  where: string,
): void => {
  const wrong = options.find((option) => codegen[option] !== undefined && !holdsType(codegen[option]));
  if (wrong) {
    throw new Error(
      `${where}: \`codegen.${wrong}\` must be ${expected.mustBe}, got ${JSON.stringify(codegen[wrong])}. ${expected.remedy}`,
    );
  }
};

const checkTypeScriptOptions = (codegen: UncheckedCodegen, where: string): void => {
  // A TypeScript `enum` is a closed declaration, so there is no type to widen with the values it does not list.
  if (codegen.openEnums === true && codegen.enumType === 'enum') {
    throw new Error(
      `${where}: \`codegen.openEnums\` cannot widen a TypeScript \`enum\`. Use \`enumType\` 'constObject' or 'union' with it.`,
    );
  }
};

const checkCsharpOptions = (codegen: UncheckedCodegen, where: string): void => {
  const namespace = codegen.namespace;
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

  const aggregateClientName = codegen.aggregateClientName;
  if (aggregateClientName !== undefined && typeof aggregateClientName !== 'string') {
    throw new Error(
      `${where}: \`codegen.aggregateClientName\` must be a string, got ${JSON.stringify(aggregateClientName)}. ` +
        'Use a class name, or omit it to name the aggregate client from info.title.',
    );
  }
  // Only `clientInterfaces` generates an aggregate client, so the name would otherwise be silently unused.
  if (aggregateClientName !== undefined && codegen.clientInterfaces !== true) {
    throw new Error(
      `${where}: \`codegen.aggregateClientName\` names the aggregate client, which needs \`codegen.clientInterfaces: true\`.`,
    );
  }
};

/** Load a TS/JS config file. Bun imports it natively, no transpilation step. */
export const loadConfig = async (configPath: string): Promise<OpenCodegenConfig> => {
  const configUrl = pathToFileURL(configPath).href;

  let configModule;
  try {
    configModule = await import(configUrl);
  } catch (err) {
    throw new Error(`Could not load config file: ${errorMessage(err)}`);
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
