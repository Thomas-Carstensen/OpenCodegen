/**
 * The pre-release acceptance gate: generates real specs in both languages and compiles the output the way a consumer
 * would, failing on any error or warning. The unit and smoke tests judge the generator against fixtures that resemble
 * the specs the tool was built for; this judges it against specs it was not.
 *
 * Usage (from the repo root):
 *   bun run acceptance                      reads .local/acceptance-specs.json
 *   bun run acceptance path/a.json b.yaml   checks the given specs instead
 *
 * The list file is git-ignored, since the specs are often third-party documents. It holds a JSON array of spec paths
 * (file paths or http(s) URLs); a relative path resolves from the list file's folder:
 *   ["C:/specs/dalux-2.1.0.json", "./energykey-swagger.json"]
 *
 * Per spec it generates:
 *   - TypeScript with dateType 'Date' and nullableType 'undefined', compiled by the repo's tsc under `strict` and
 *     `verbatimModuleSyntax`
 *   - C# with the default options, then with objectStyle 'record' and setterStyle 'set', each built by `dotnet build`
 *     in a throwaway net8.0 project with nullable enabled, implicit usings off and TreatWarningsAsErrors
 *
 * Needs a .NET 8 SDK or later. Swagger 2.0 specs need swagger2openapi, which the repo has as a dev dependency. The
 * output goes to a temporary folder, removed when every spec passes and kept (its path printed) when one fails.
 */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {generateCode, writeGeneratedFiles} from '../src/codegen/index.js';
import type {CSharpCodegenConfig, CodegenConfig} from '../src/config/schema.js';
import {parseOpenApiSpec, type OpenAPIV3} from '../src/parser/index.js';
import {compileGeneratedTypeScript} from '../tests/helpers/tsc.js';

const REPO_ROOT = join(import.meta.dir, '..');
const DEFAULT_LIST = join(REPO_ROOT, '.local', 'acceptance-specs.json');

/** One compile of one spec's output, and what it reported. */
interface CheckResult {
  name: string;
  passed: boolean;
  /** The compiler's errors and warnings, or the generator's error, when it failed. */
  detail?: string;
}

const TYPESCRIPT_OPTIONS: CodegenConfig = {
  dateType: 'Date',
  nullableType: 'undefined',
  enumType: 'constObject',
  propertyNameStyle: 'original',
};

/** The C# runs: the defaults, then the other object and setter style, each in its own namespace and project. */
const CSHARP_RUNS: {name: string; options: Omit<CSharpCodegenConfig, 'namespace'>}[] = [
  {name: 'C# (class, init)', options: {}},
  {name: 'C# (record, set)', options: {objectStyle: 'record', setterStyle: 'set'}},
];

/** The throwaway project the C# output is built in: BCL only, as the generated code promises. */
const CSPROJ = `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <OutputType>Library</OutputType>
    <Nullable>enable</Nullable>
    <ImplicitUsings>disable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
    <IsPackable>false</IsPackable>
  </PropertyGroup>
</Project>
`;

/** The specs to check: the command-line paths when given (resolved from the working directory), else the list file. */
const readSpecList = (args: string[]): string[] => {
  if (args.length > 0) return args.map((arg) => (isUrl(arg) ? arg : resolve(arg)));
  if (!existsSync(DEFAULT_LIST)) {
    throw new Error(
      `No specs given and no list at ${DEFAULT_LIST}. Pass spec paths as arguments, or create the list: ` +
        'a JSON array of spec paths, relative ones resolving from its folder.',
    );
  }
  const list: unknown = JSON.parse(readFileSync(DEFAULT_LIST, 'utf-8'));
  if (!Array.isArray(list) || !list.every((entry) => typeof entry === 'string') || list.length === 0) {
    throw new Error(`${DEFAULT_LIST} must hold a non-empty JSON array of spec paths.`);
  }
  return list.map((entry: string) => (isUrl(entry) ? entry : resolve(dirname(DEFAULT_LIST), entry)));
};

const isUrl = (path: string): boolean => path.startsWith('http://') || path.startsWith('https://');

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Generates and type-checks the TypeScript client of one spec. */
const checkTypeScript = async (doc: OpenAPIV3.Document, spec: string, dir: string): Promise<CheckResult> => {
  const name = 'TypeScript (Date, undefined)';
  try {
    await writeGeneratedFiles(generateCode(doc, {source: spec, target: dir, codegen: TYPESCRIPT_OPTIONS}), dir);
  } catch (error) {
    return {name, passed: false, detail: `generation failed: ${errorMessage(error)}`};
  }
  const result = compileGeneratedTypeScript(dir, {verbatimModuleSyntax: true});
  const output = `${result.stdout}${result.stderr}`.trim();
  return result.status === 0 && output === '' ? {name, passed: true} : {name, passed: false, detail: output};
};

/** The error and warning lines of a `dotnet build`, each once (MSBuild repeats them in its summary). */
const diagnosticLines = (output: string): string => [...new Set(output.split(/\r?\n/).filter((line) => /: (error|warning) /.test(line)))].join('\n');

/** Generates one C# run of one spec into its own project and builds it. */
const checkCsharp = async (
  doc: OpenAPIV3.Document,
  spec: string,
  dir: string,
  run: (typeof CSHARP_RUNS)[number],
  index: number,
): Promise<CheckResult> => {
  const generated = join(dir, 'Generated');
  try {
    const codegen: CSharpCodegenConfig = {namespace: `Acceptance.Run${index}`, ...run.options};
    await writeGeneratedFiles(generateCode(doc, {source: spec, target: generated, language: 'csharp', codegen}), generated);
  } catch (error) {
    return {name: run.name, passed: false, detail: `generation failed: ${errorMessage(error)}`};
  }
  writeFileSync(join(dir, 'Acceptance.csproj'), CSPROJ);

  const result = spawnSync('dotnet', ['build', join(dir, 'Acceptance.csproj'), '--nologo'], {encoding: 'utf-8'});
  const output = `${result.stdout}${result.stderr}`;
  const warnings = Number(/(\d+) Warning\(s\)/.exec(output)?.[1] ?? NaN);
  if (result.status === 0 && warnings === 0) return {name: run.name, passed: true};
  return {name: run.name, passed: false, detail: diagnosticLines(output) || output.trim()};
};

/** Every check of one spec. A spec that cannot be read fails as a whole. */
const checkSpec = async (spec: string, dir: string): Promise<CheckResult[]> => {
  let doc: OpenAPIV3.Document;
  try {
    doc = await parseOpenApiSpec(spec);
  } catch (error) {
    return [{name: 'parse', passed: false, detail: errorMessage(error)}];
  }
  // Each generator gets its own copy, since a run may not leave the document as it found it.
  const results = [await checkTypeScript(structuredClone(doc), spec, join(dir, 'ts'))];
  for (const [index, run] of CSHARP_RUNS.entries()) {
    const runDir = join(dir, `cs-${index}`);
    mkdirSync(runDir, {recursive: true});
    results.push(await checkCsharp(structuredClone(doc), spec, runDir, run, index));
  }
  return results;
};

const requireDotnet = (): void => {
  if (spawnSync('dotnet', ['--version'], {encoding: 'utf-8'}).status !== 0) {
    throw new Error('The acceptance gate builds the C# output, so it needs a .NET SDK (net8.0 or later), and `dotnet --version` failed.');
  }
};

const main = async (): Promise<number> => {
  const specs = readSpecList(process.argv.slice(2));
  requireDotnet();
  const workDir = mkdtempSync(join(tmpdir(), 'opencodegen-acceptance-'));

  const summary: {spec: string; results: CheckResult[]}[] = [];
  for (const [index, spec] of specs.entries()) {
    console.log(`\n== ${spec}`);
    const results = await checkSpec(spec, join(workDir, `${index}-${basename(spec).replace(/[^\w.-]/g, '_')}`));
    for (const result of results) {
      console.log(`  ${result.passed ? 'PASS' : 'FAIL'}  ${result.name}`);
      if (result.detail) console.log(result.detail.replace(/^/gm, '        '));
    }
    summary.push({spec, results});
  }

  const failed = summary.filter(({results}) => results.some((result) => !result.passed));
  console.log('\nSummary:');
  for (const {spec, results} of summary) {
    const failing = results.filter((result) => !result.passed).map((result) => result.name);
    console.log(`  ${failing.length === 0 ? 'PASS' : 'FAIL'}  ${spec}${failing.length > 0 ? `  (${failing.join(', ')})` : ''}`);
  }

  if (failed.length > 0) {
    console.log(`\n${failed.length} of ${summary.length} spec(s) failed. The output is kept in ${workDir}`);
    return 1;
  }
  rmSync(workDir, {recursive: true, force: true});
  console.log(`\nAll ${summary.length} spec(s) passed.`);
  return 0;
};

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`Error: ${errorMessage(error)}`);
    process.exit(1);
  },
);
