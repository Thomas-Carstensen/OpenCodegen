import chalk from 'chalk';
import {existsSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {generateResolvedCode, removeStaleFiles, writeGeneratedFiles, type GeneratedFiles} from '../../codegen/index.js';
import {loadConfig} from '../../config/loader.js';
import {resolveConfig, type OpenCodegenConfig, type ResolvedConfig} from '../../config/schema.js';
import {errorMessage} from '../../errors.js';
import {getSpecSummary, isUrl, parseOpenApiSpec, type OpenAPIV3} from '../../parser/index.js';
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

/** `v1` stays `v1` and `1.1` becomes `v1.1`, so the log never reads `vv1`. */
export const formatVersion = (version: string): string => (/^v/i.test(version) ? version : `v${version}`);

/** How one step of a run reports itself: before it starts in verbose mode, and through the spinner otherwise. */
interface Step {
  /** What the verbose log prints before the step. */
  verbose: string;
  /** The spinner's text while the step runs. */
  running: string;
  /** The spinner's text once it has. */
  done: string;
  /** The spinner's text when it failed, and the start of the error message the run exits with. */
  failed: string;
}

/** Runs one step of a run, reporting it, and exits with `step.failed` and the error's message when it throws. */
const withStep = async <T>(step: Step, verbose: boolean, run: () => Promise<T> | T): Promise<T> => {
  if (verbose) console.log(chalk.dim(step.verbose));
  const spinner = verbose ? null : startSpinner(step.running);
  try {
    const result = await run();
    spinner?.succeed(step.done);
    return result;
  } catch (error) {
    spinner?.fail(step.failed);
    throw exitWithError(`${step.failed}: ${errorMessage(error)}`);
  }
};

export const generate = async (options: GenerateOptions): Promise<void> => {
  const configPath = resolve(options.config ?? 'opencodegen.config.ts');
  const verbose = options.verbose ?? false;

  if (!existsSync(configPath)) {
    exitWithError(`Config file not found: ${configPath}`, 'Create an opencodegen.config.ts file or specify one with --config');
  }
  const config = await withStep(
    {verbose: `Loading config from ${configPath}`, running: 'Loading config', done: 'Loaded config', failed: 'Failed to load config'},
    verbose,
    () => loadConfig(configPath),
  );
  const resolved = resolveConfig(config);
  const paths = resolveRunPaths(config, configPath, options);
  if (verbose) printConfiguration(resolved, paths);

  const doc = await withStep(
    {
      verbose: `Parsing OpenAPI spec from ${paths.source}`,
      running: 'Parsing OpenAPI spec',
      done: 'Parsed OpenAPI spec',
      failed: 'Failed to parse OpenAPI spec',
    },
    verbose,
    () => parseOpenApiSpec(paths.source),
  );
  printSpecSummary(doc);

  const files = await withStep(
    {verbose: 'Generating code...', running: 'Generating code', done: 'Generated code', failed: 'Failed to generate code'},
    verbose,
    () => generateResolvedCode(doc, resolved),
  );

  await withStep(
    {
      verbose: `Writing files to ${paths.targetDir}`,
      running: 'Writing and formatting files',
      done: 'Wrote and formatted files',
      failed: 'Failed to write generated files',
    },
    verbose,
    () => writeGeneratedFiles(files, paths.targetDir),
  );
  if (options.clean !== false && resolved.codegen.cleanTarget) await cleanStep(files, paths.targetDir, resolved);

  console.log(chalk.green(`Generated ${files.size} file(s) in ${paths.targetDir}`));
  for (const filename of files.keys()) {
    console.log(`  ${chalk.cyan(filename)}`);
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

const printConfiguration = (config: ResolvedConfig, paths: RunPaths): void => {
  console.log(chalk.yellow('Configuration:'));
  console.log(`  Source: ${chalk.cyan(paths.source)}`);
  console.log(`  Target: ${chalk.cyan(paths.targetDir)}`);
  console.log(`  Language: ${chalk.cyan(config.language)}`);
  if (config.language === 'csharp') {
    console.log(`  Namespace: ${chalk.cyan(config.codegen.namespace)}`);
    console.log(`  Object style: ${chalk.cyan(config.codegen.objectStyle)}`);
  } else {
    console.log(`  Date type: ${chalk.cyan(config.codegen.dateType)}`);
    console.log(`  Enum type: ${chalk.cyan(config.codegen.enumType)}`);
  }
  console.log();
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

/** Deletes the files an earlier run generated and this one did not, logging each; runs only once every file is written. */
const cleanStep = async (files: GeneratedFiles, targetDir: string, config: ResolvedConfig): Promise<void> => {
  try {
    await removeStaleFiles(files, targetDir, config.language, (fileName) =>
      console.log(`${chalk.yellow('Removed')} ${fileName} (generated by an earlier run, not by this one)`),
    );
  } catch (error) {
    throw exitWithError(errorMessage(error), 'Delete the file yourself, or turn the cleanup off with --no-clean or `cleanTarget: false`.');
  }
};
