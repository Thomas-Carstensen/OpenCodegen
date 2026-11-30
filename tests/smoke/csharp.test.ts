import {describe, test, expect, afterAll} from 'bun:test';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseOpenApiSpec} from '../../src/parser/index.js';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';
import type {CSharpCodegenConfig, CSharpConfig} from '../../src/config/schema.js';

// Compile-correctness smoke test: generates a client into the fixture .csproj and runs a real `dotnet build`.
// Gated behind OPENCODEGEN_CSHARP_SMOKE so plain `bun test` never needs a .NET SDK; `bun run test:smoke:csharp` sets it and hard-requires the SDK (a missing SDK fails loudly, never a silent skip).
const RUN_CSHARP_SMOKE = process.env.OPENCODEGEN_CSHARP_SMOKE === '1';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const FIXTURE_PROJECT_DIR = join(REPO_ROOT, 'tests', 'smoke', 'csharp-fixture');
const GENERATED_DIR = join(FIXTURE_PROJECT_DIR, 'generated');
const CSPROJ_PATH = join(FIXTURE_PROJECT_DIR, 'csharp-fixture.csproj');

/**
 * The specs generated into the one project, each into its own folder and namespace so their type names cannot clash.
 * The hostile-text spec carries `#error injected` after every line terminator in its comments and string literals, so
 * spec text that escapes its context fails the build. The third-party-shapes spec rebuilds Dalux and EnergyKey
 * shapes, and the fixture's Program.cs runs round-trip checks against its types (see `expectChecksPass`). The same
 * spec is generated a second time with every non-default option on, so each option's output compiles and Program.cs
 * checks its behaviour.
 */
const THIRD_PARTY_SPEC = join(REPO_ROOT, 'tests', 'fixtures', 'third-party-shapes-spec.json');
const FIXTURES: {spec: string; folder: string; options: Omit<CSharpCodegenConfig, 'objectStyle'>}[] = [
  {spec: join(REPO_ROOT, 'tests', 'fixtures', 'csharp-spec.json'), folder: 'main', options: {namespace: 'OpenCodegen.Smoke'}},
  {spec: join(REPO_ROOT, 'tests', 'fixtures', 'hostile-text-spec.json'), folder: 'hostile', options: {namespace: 'OpenCodegen.Smoke.Hostile'}},
  {spec: THIRD_PARTY_SPEC, folder: 'third-party', options: {namespace: 'OpenCodegen.Smoke.ThirdParty'}},
  {
    spec: THIRD_PARTY_SPEC,
    folder: 'options',
    options: {
      namespace: 'OpenCodegen.Smoke.Options',
      numberType: 'decimal',
      dateTimeType: 'DateTime',
      additionalProperties: 'extensionData',
      openEnums: true,
      omitNullProperties: true,
      clientInterfaces: true,
    },
  },
];

/** The fixture project's target frameworks: the net8.0 floor, and net10.0 for the NET9_0_OR_GREATER branch. */
const TARGET_FRAMEWORKS = ['net8.0', 'net10.0'];

const dotnetSdkAvailable = (): boolean => {
  const result = spawnSync('dotnet', ['--version'], {encoding: 'utf-8'});
  return result.status === 0;
};

if (RUN_CSHARP_SMOKE && !dotnetSdkAvailable()) {
  throw new Error(
    'OPENCODEGEN_CSHARP_SMOKE=1 was set but no local .NET SDK was found (`dotnet --version` failed). ' +
      'test:smoke:csharp hard-requires a .NET SDK - install one (net8.0 or later) rather than skipping this gate.',
  );
}

// Both objectStyles are built because they emit genuinely different declarations, and an untested mode's breakage is invisible — `record` once shipped an uncompilable pure-dictionary declaration for exactly that reason.
const generateFixtures = async (objectStyle: 'class' | 'record'): Promise<void> => {
  rmSync(GENERATED_DIR, {recursive: true, force: true});
  for (const {spec, folder, options} of FIXTURES) {
    const config: CSharpConfig = {
      source: spec,
      target: join(GENERATED_DIR, folder),
      language: 'csharp',
      codegen: {...options, objectStyle},
    };

    const doc = await parseOpenApiSpec(config.source);
    await writeGeneratedFiles(generateCode(doc, config), config.target);
  }
};

const expectCleanBuild = (objectStyle: string): void => {
  const result = spawnSync('dotnet', ['build', CSPROJ_PATH, '--nologo'], {encoding: 'utf-8'});

  if (result.status !== 0) {
    throw new Error(
      `dotnet build (objectStyle: ${objectStyle}) exited with code ${result.status}.\n` +
        `stdout:\n${result.stdout}\n` +
        `stderr:\n${result.stderr}`,
    );
  }

  // Assert the summary line too, so a config regression weakening TreatWarningsAsErrors (e.g. NoWarn creeping back) still fails this even if the exit code stays 0.
  expect(result.stdout).toMatch(/Build succeeded/i);
  expect(result.stdout).toMatch(/\b0 Warning\(s\)/);
};

/** Runs the built fixture once per target framework; its Program.cs exits non-zero naming the first runtime check that failed. */
const expectChecksPass = (objectStyle: string): void => {
  for (const framework of TARGET_FRAMEWORKS) {
    const result = spawnSync('dotnet', ['run', '--no-build', '--project', CSPROJ_PATH, '-f', framework], {encoding: 'utf-8'});

    if (result.status !== 0) {
      throw new Error(
        `The fixture's runtime checks (objectStyle: ${objectStyle}, ${framework}) exited with code ${result.status}.\n` +
          `stdout:\n${result.stdout}\n` +
          `stderr:\n${result.stderr}`,
      );
    }
    expect(result.stdout).toContain('Third-party shape checks passed.');
  }
};

describe.skipIf(!RUN_CSHARP_SMOKE)('C# smoke test (dotnet build)', () => {
  afterAll(() => {
    rmSync(GENERATED_DIR, {recursive: true, force: true});
    rmSync(join(FIXTURE_PROJECT_DIR, 'bin'), {recursive: true, force: true});
    rmSync(join(FIXTURE_PROJECT_DIR, 'obj'), {recursive: true, force: true});
  });

  // Generous on purpose: NuGet restore + cold-machine MSBuild startup exceed bun's 5s default, and this is the only compile-correctness gate for the C# target — it must fail for real reasons only.
  const DOTNET_BUILD_TIMEOUT_MS = 300_000;

  test(
    'generated C# compiles warning-free with dotnet build (objectStyle: class)',
    async () => {
      await generateFixtures('class');
      expectCleanBuild('class');
      expectChecksPass('class');
    },
    DOTNET_BUILD_TIMEOUT_MS,
  );

  test(
    'generated C# compiles warning-free with dotnet build (objectStyle: record)',
    async () => {
      await generateFixtures('record');
      expectCleanBuild('record');
      expectChecksPass('record');
    },
    DOTNET_BUILD_TIMEOUT_MS,
  );
});
