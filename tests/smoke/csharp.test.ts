import {describe, test, expect, afterAll} from 'bun:test';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {parseOpenApiSpec} from '../../src/parser/index.js';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';
import type {CSharpConfig} from '../../src/config/schema.js';

// Compile-correctness smoke test: generates a client into the fixture .csproj and runs a real `dotnet build`.
// Gated behind OPENCODEGEN_CSHARP_SMOKE so plain `bun test` never needs a .NET SDK; `bun run test:smoke:csharp` sets it and hard-requires the SDK (a missing SDK fails loudly, never a silent skip).
const RUN_CSHARP_SMOKE = process.env.OPENCODEGEN_CSHARP_SMOKE === '1';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const FIXTURE_SPEC = join(REPO_ROOT, 'tests', 'fixtures', 'csharp-spec.json');
const FIXTURE_PROJECT_DIR = join(REPO_ROOT, 'tests', 'smoke', 'csharp-fixture');
const GENERATED_DIR = join(FIXTURE_PROJECT_DIR, 'generated');
const CSPROJ_PATH = join(FIXTURE_PROJECT_DIR, 'csharp-fixture.csproj');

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
const generateFixture = async (objectStyle: 'class' | 'record'): Promise<void> => {
  const config: CSharpConfig = {
    source: FIXTURE_SPEC,
    target: GENERATED_DIR,
    language: 'csharp',
    codegen: {
      namespace: 'OpenCodegen.Smoke',
      objectStyle,
    },
  };

  const doc = await parseOpenApiSpec(config.source);
  const files = generateCode(doc, config);
  rmSync(GENERATED_DIR, {recursive: true, force: true});
  await writeGeneratedFiles(files, GENERATED_DIR);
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
      await generateFixture('class');
      expectCleanBuild('class');
    },
    DOTNET_BUILD_TIMEOUT_MS,
  );

  test(
    'generated C# compiles warning-free with dotnet build (objectStyle: record)',
    async () => {
      await generateFixture('record');
      expectCleanBuild('record');
    },
    DOTNET_BUILD_TIMEOUT_MS,
  );
});
