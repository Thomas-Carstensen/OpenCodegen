import {describe, test, expect, beforeAll, afterAll} from 'bun:test';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';

// Runs the actual dist/cli/index.js (not source, unlike `bun link`) to catch bundle-only breakages. Run via `bun run test:smoke` (builds first).

const REPO_ROOT = join(import.meta.dir, '..', '..');
const CLI_PATH = join(REPO_ROOT, 'dist', 'cli', 'index.js');
const FIXTURE_SPEC = join(REPO_ROOT, 'tests', 'fixtures', 'petstore.json');
const SWAGGER_2_SPEC = join(REPO_ROOT, 'tests', 'fixtures', 'swagger-2.json');

const distExists = existsSync(CLI_PATH);

const TS_CODEGEN = `{
    dateType: 'string',
    enumType: 'constObject',
    propertyNameStyle: 'original',
    nullableType: 'null',
  }`;

/** Runs the built CLI in `cwd` and returns its result; `cli` is the bundle to run. */
const runCli = (args: string[], cwd: string, cli = CLI_PATH) => spawnSync('node', [cli, ...args], {cwd, encoding: 'utf-8'});

const expectSuccess = (result: ReturnType<typeof runCli>): void => {
  if (result.status !== 0) {
    throw new Error(`CLI exited with code ${result.status}.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  }
};

describe.skipIf(!distExists)('CLI smoke test (built dist)', () => {
  let workDir: string;
  let configPath: string;
  let targetDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'opencodegen-smoke-'));
    configPath = join(workDir, 'opencodegen.config.js');
    targetDir = join(workDir, 'generated');

    // Plain JS config — node can dynamic-import this without TS support
    writeFileSync(
      configPath,
      `export default {
  source: ${JSON.stringify(FIXTURE_SPEC)},
  target: ${JSON.stringify(targetDir)},
  codegen: ${TS_CODEGEN},
};
`,
    );
    // Mark the workdir as ESM so node treats the .js config as a module
    writeFileSync(join(workDir, 'package.json'), '{"type": "module"}');
  });

  afterAll(() => {
    rmSync(workDir, {recursive: true, force: true});
  });

  test('built CLI generates expected files from a fixture spec', () => {
    const result = runCli(['-c', configPath], workDir);
    expectSuccess(result);

    expect(existsSync(join(targetDir, 'base.ts'))).toBe(true);
    expect(existsSync(join(targetDir, 'types.ts'))).toBe(true);
    // Version log (T5): `1.0.0` is logged as `v1.0.0`.
    expect(result.stdout).toContain('Parsed: Petstore v1.0.0');
  });

  test('built CLI prints version with --version', () => {
    const result = spawnSync('node', [CLI_PATH, '--version'], {encoding: 'utf-8'});
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe.skipIf(!distExists)('CLI surface (built dist)', () => {
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'opencodegen-surface-'));
    writeFileSync(join(workDir, 'package.json'), '{"type": "module"}');
  });

  afterAll(() => {
    rmSync(workDir, {recursive: true, force: true});
  });

  /** A config in its own folder of `workDir`, with relative paths, which resolve from that folder. */
  const writeConfig = (folder: string, fields: {source: string; target: string; extra?: string}): string => {
    const dir = join(workDir, folder);
    mkdirSync(dir, {recursive: true});
    const path = join(dir, 'opencodegen.config.js');
    writeFileSync(
      path,
      `export default {
  source: ${JSON.stringify(fields.source)},
  target: ${JSON.stringify(fields.target)},
  codegen: {...${TS_CODEGEN}, ${fields.extra ?? ''}},
};
`,
    );
    return path;
  };

  test('--source and --target replace the config values and resolve from the working directory (T12)', () => {
    const configPath = writeConfig('flags', {source: './missing.json', target: './not-here'});
    copyFileSync(FIXTURE_SPEC, join(workDir, 'spec.json'));

    const result = runCli(['-c', configPath, '--source', 'spec.json', '--target', 'from-flags'], workDir);
    expectSuccess(result);

    expect(existsSync(join(workDir, 'from-flags', 'types.ts'))).toBe(true);
    expect(existsSync(join(workDir, 'flags', 'not-here'))).toBe(false);
  });

  test('config paths resolve from the config file folder (T12)', () => {
    const configPath = writeConfig('relative', {source: '../spec.json', target: './out'});
    copyFileSync(FIXTURE_SPEC, join(workDir, 'spec.json'));

    expectSuccess(runCli(['-c', configPath], REPO_ROOT));

    expect(existsSync(join(workDir, 'relative', 'out', 'types.ts'))).toBe(true);
  });

  test('a version that starts with v is logged as it is (T5)', () => {
    const spec = JSON.parse(readFileSync(FIXTURE_SPEC, 'utf-8'));
    writeFileSync(join(workDir, 'v-spec.json'), JSON.stringify({...spec, info: {...spec.info, version: 'v1'}}));
    const configPath = writeConfig('version', {source: '../v-spec.json', target: './out'});

    const result = runCli(['-c', configPath], workDir);
    expectSuccess(result);

    expect(result.stdout).toContain('Parsed: Petstore v1\n');
  });

  test('stale generated files are removed and logged; --no-clean and a failed run keep them (S2)', () => {
    const configPath = writeConfig('clean', {source: FIXTURE_SPEC, target: './out'});
    const out = join(workDir, 'clean', 'out');
    expectSuccess(runCli(['-c', configPath], workDir));
    const stale = join(out, 'renamed-client.ts');
    const generatedText = readFileSync(join(out, 'types.ts'), 'utf-8');
    writeFileSync(stale, generatedText);
    writeFileSync(join(out, 'client.ts'), 'export const handWritten = true;\n');

    expectSuccess(runCli(['-c', configPath, '--no-clean'], workDir));
    expect(existsSync(stale)).toBe(true);

    const failing = writeConfig('clean-failing', {source: SWAGGER_2_SPEC, target: '../clean/out', extra: "openEnums: 'yes'"});
    expect(runCli(['-c', failing], workDir).status).not.toBe(0);
    expect(existsSync(stale)).toBe(true);

    const result = runCli(['-c', configPath], workDir);
    expectSuccess(result);
    expect(existsSync(stale)).toBe(false);
    expect(result.stdout).toContain('Removed renamed-client.ts');
    expect(existsSync(join(out, 'client.ts'))).toBe(true);
  });

  test('cleanTarget: false in the config keeps stale files (S2)', () => {
    const configPath = writeConfig('no-clean-config', {source: FIXTURE_SPEC, target: './out', extra: 'cleanTarget: false'});
    expectSuccess(runCli(['-c', configPath], workDir));
    const stale = join(workDir, 'no-clean-config', 'out', 'renamed-client.ts');
    writeFileSync(stale, readFileSync(join(workDir, 'no-clean-config', 'out', 'types.ts'), 'utf-8'));

    expectSuccess(runCli(['-c', configPath], workDir));

    expect(existsSync(stale)).toBe(true);
  });

  test('a Swagger 2.0 spec is converted through swagger2openapi, which the bundle imports at run time (S4)', () => {
    const configPath = writeConfig('swagger', {source: SWAGGER_2_SPEC, target: './out'});

    expectSuccess(runCli(['-c', configPath], workDir));

    expect(readFileSync(join(workDir, 'swagger', 'out', 'types.ts'), 'utf-8')).toContain('export interface PageReport');
  });

  test('without swagger2openapi installed, the bundled CLI names the install command (S4)', () => {
    // A copy of the bundle outside the repo, where no node_modules holds swagger2openapi.
    const isolated = mkdtempSync(join(tmpdir(), 'opencodegen-isolated-'));
    try {
      mkdirSync(join(isolated, 'dist', 'cli'), {recursive: true});
      copyFileSync(CLI_PATH, join(isolated, 'dist', 'cli', 'index.js'));
      copyFileSync(join(REPO_ROOT, 'package.json'), join(isolated, 'package.json'));
      const configPath = writeConfig('swagger-missing', {source: SWAGGER_2_SPEC, target: './out'});

      const result = runCli(['-c', configPath], workDir, join(isolated, 'dist', 'cli', 'index.js'));

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('this is a Swagger 2.0 (OpenAPI 2.x) spec');
      expect(result.stderr).toContain('npm install --save-dev swagger2openapi');
    } finally {
      rmSync(isolated, {recursive: true, force: true});
    }
  });
});

if (!distExists) {
  // eslint-disable-next-line no-console
  console.log(
    `[smoke] dist/cli/index.js not found — skipping smoke tests. Run \`bun run build\` first.`,
  );
}
