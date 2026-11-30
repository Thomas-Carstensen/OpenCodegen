import chalk from 'chalk';
import {existsSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {generateCode, removeStaleFiles, writeGeneratedFiles, type GeneratedFiles} from '../../codegen/index.js';
import {loadConfig} from '../../config/loader.js';
import {applyCSharpCodegenDefaults, applyCodegenDefaults, resolveLanguage, type OpenCodegenConfig} from '../../config/schema.js';
import {getSpecSummary, parseOpenApiSpec, type OpenAPIV3} from '../../parser/index.js';
import {startSpinner} from '../spinner.js';

export interface GenerateOptions {
  config?: string;
  verbose?: boolean;
  /** `--source`: replaces the config's `source`, resolved from the working directory. */
  source?: string;
  /** `--target`: replaces the config's `target`, resolved from the working directory. */
  target?: string;
  /** False for `--no-clean`: leave stale generated files in the target whatever the config says. */
  clean?: boolean;
}

/** Where a run reads its spec from and writes its files to. */
interface RunPaths {
  /** A URL as given, or an absolute file path. */
  source: string;
  isUrl: boolean;
  /** Absolute. */
  targetDir: string;
}

/** Print an error message and exit. */
const exitWithError = (message: string, hint?: string): never => {
  console.error(chalk.red(`Error: ${message}`));
  if (hint) {
    console.error(chalk.dim(hint));
  }
  process.exit(1);
  throw new Error(message); // unreachable; satisfies TS's control-flow analysis
};

const getErrorMessage = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error);
};

const isUrl = (source: string): boolean => source.startsWith('http://') || source.startsWith('https://');

/** `v1` stays `v1` and `1.1` becomes `v1.1`, so the log never reads `vv1`. */
export const formatVersion = (version: string): string => (/^v/i.test(version) ? version : `v${version}`);

export const generate = async (options: GenerateOptions): Promise<void> => {
  const configPath = resolve(options.config ?? 'opencodegen.config.ts');
  const verbose = options.verbose ?? false;

  const config = await loadConfigStep(configPath, verbose);
  const paths = resolveRunPaths(config, configPath, options);
  if (verbose) printConfiguration(config, paths);

  const doc = await parseStep(paths, verbose);
  printSpecSummary(doc);

  if (verbose) console.log(chalk.dim('Generating code...'));
  const generateSpinner = verbose ? null : startSpinner('Generating code');
  const files = generateCode(doc, config);
  generateSpinner?.succeed('Generated code');

  await writeStep(files, paths.targetDir, verbose);
  if (options.clean !== false && cleanTargetOf(config)) await cleanStep(files, paths.targetDir, config);

  console.log(chalk.green(`Generated ${files.size} file(s) in ${paths.targetDir}`));
  for (const filename of files.keys()) {
    console.log(`  ${chalk.cyan(filename)}`);
  }
};

const loadConfigStep = async (configPath: string, verbose: boolean): Promise<OpenCodegenConfig> => {
  if (!existsSync(configPath)) {
    exitWithError(`Config file not found: ${configPath}`, 'Create an opencodegen.config.ts file or specify one with --config');
  }
  if (verbose) console.log(chalk.dim(`Loading config from ${configPath}`));

  const spinner = verbose ? null : startSpinner('Loading config');
  try {
    const config = await loadConfig(configPath);
    spinner?.succeed('Loaded config');
    return config;
  } catch (error) {
    spinner?.fail('Failed to load config');
    throw exitWithError(`Failed to load config: ${getErrorMessage(error)}`);
  }
};

/**
 * The spec and target of the run. `--source` and `--target` replace the config's values and resolve from the working
 * directory, as any command-line path does; the config's own paths resolve from the config file's folder.
 */
const resolveRunPaths = (config: OpenCodegenConfig, configPath: string, options: GenerateOptions): RunPaths => {
  const configDir = dirname(configPath);
  const pick = (flag: string | undefined, fromConfig: string | undefined, name: 'source' | 'target') => {
    if (flag !== undefined) return {value: flag, base: process.cwd()};
    if (fromConfig !== undefined) return {value: fromConfig, base: configDir};
    return exitWithError(`No ${name} to generate from: set \`${name}\` in the config, or pass --${name}.`);
  };

  const source = pick(options.source, config.source, 'source');
  const target = pick(options.target, config.target, 'target');
  const sourceIsUrl = isUrl(source.value);
  const paths: RunPaths = {
    source: sourceIsUrl ? source.value : resolve(source.base, source.value),
    isUrl: sourceIsUrl,
    targetDir: resolve(target.base, target.value),
  };
  if (!paths.isUrl && !existsSync(paths.source)) exitWithError(`OpenAPI spec not found: ${paths.source}`);
  return paths;
};

const printConfiguration = (config: OpenCodegenConfig, paths: RunPaths): void => {
  console.log(chalk.yellow('Configuration:'));
  console.log(`  Source: ${chalk.cyan(paths.source)}`);
  console.log(`  Target: ${chalk.cyan(paths.targetDir)}`);
  console.log(`  Language: ${chalk.cyan(resolveLanguage(config))}`);
  if (config.language === 'csharp') {
    // Defaults come from applyCSharpCodegenDefaults, not inlined here, so they can't go stale.
    const csharp = applyCSharpCodegenDefaults(config.codegen);
    console.log(`  Namespace: ${chalk.cyan(csharp.namespace)}`);
    console.log(`  Object style: ${chalk.cyan(csharp.objectStyle)}`);
  } else {
    console.log(`  Date type: ${chalk.cyan(config.codegen.dateType)}`);
    console.log(`  Enum type: ${chalk.cyan(config.codegen.enumType)}`);
  }
  console.log();
};

const parseStep = async (paths: RunPaths, verbose: boolean): Promise<OpenAPIV3.Document> => {
  if (verbose) console.log(chalk.dim(`Parsing OpenAPI spec from ${paths.source}`));
  const spinner = verbose ? null : startSpinner('Parsing OpenAPI spec');
  try {
    const doc = await parseOpenApiSpec(paths.source);
    spinner?.succeed('Parsed OpenAPI spec');
    return doc;
  } catch (error) {
    spinner?.fail('Failed to parse OpenAPI spec');
    throw exitWithError(`Failed to parse OpenAPI spec: ${getErrorMessage(error)}`);
  }
};

const printSpecSummary = (doc: OpenAPIV3.Document): void => {
  const summary = getSpecSummary(doc);
  console.log(chalk.green(`Parsed: ${summary.title} ${formatVersion(summary.version)}`));
  console.log(`  OpenAPI: ${summary.openApiVersion}`);
  console.log(`  Paths: ${summary.pathCount}`);
  console.log(`  Operations: ${summary.operationCount}`);
  console.log(`  Schemas: ${summary.schemaCount}`);
  if (summary.tags.length > 0) {
    console.log(`  Tags: ${summary.tags.join(', ')}`);
  }
  console.log();
};

const writeStep = async (files: GeneratedFiles, targetDir: string, verbose: boolean): Promise<void> => {
  if (verbose) console.log(chalk.dim(`Writing files to ${targetDir}`));
  const spinner = verbose ? null : startSpinner('Writing and formatting files');
  try {
    await writeGeneratedFiles(files, targetDir);
    spinner?.succeed('Wrote and formatted files');
  } catch (error) {
    spinner?.fail('Failed to write generated files');
    throw exitWithError(`Failed to write generated files: ${getErrorMessage(error)}`);
  }
};

/** The config's `cleanTarget`, its default applied by the language's defaults. */
const cleanTargetOf = (config: OpenCodegenConfig): boolean =>
  config.language === 'csharp' ? applyCSharpCodegenDefaults(config.codegen).cleanTarget : applyCodegenDefaults(config.codegen).cleanTarget;

/** Deletes the files an earlier run generated and this one did not, logging each; runs only once every file is written. */
const cleanStep = async (files: GeneratedFiles, targetDir: string, config: OpenCodegenConfig): Promise<void> => {
  try {
    await removeStaleFiles(files, targetDir, resolveLanguage(config), (fileName) =>
      console.log(`${chalk.yellow('Removed')} ${fileName} (generated by an earlier run, not by this one)`),
    );
  } catch (error) {
    throw exitWithError(getErrorMessage(error), 'Delete the file yourself, or turn the cleanup off with --no-clean or `cleanTarget: false`.');
  }
};
