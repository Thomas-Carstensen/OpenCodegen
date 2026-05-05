import {describe, test, expect, beforeAll, afterAll} from 'bun:test';
import {existsSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';

// Smoke test for the bundled CLI in dist/. `bun link` (used by the integration
// repo) loads source files, so it never exercises the build output. This test
// runs the actual `dist/cli/index.js` against a fixture spec to catch bundle
// breakages — bad ESM/CJS interop, missing files in the bundle, broken shebang,
// path resolution issues that only show up post-bundle.
//
// Run with: `bun run build && bun test tests/smoke`
// Or use the convenience script: `bun run test:smoke`

const REPO_ROOT = join(import.meta.dir, '..', '..');
const CLI_PATH = join(REPO_ROOT, 'dist', 'cli', 'index.js');
const FIXTURE_SPEC = join(REPO_ROOT, 'tests', 'fixtures', 'petstore.json');

const distExists = existsSync(CLI_PATH);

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
  codegen: {
    dateType: 'string',
    enumType: 'constObject',
    propertyNameStyle: 'original',
    nullableType: 'null',
  },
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
    const result = spawnSync('node', [CLI_PATH, '-c', configPath], {
      cwd: workDir,
      encoding: 'utf-8',
    });

    if (result.status !== 0) {
      throw new Error(
        `CLI exited with code ${result.status}.\n` +
          `stdout:\n${result.stdout}\n` +
          `stderr:\n${result.stderr}`,
      );
    }

    expect(existsSync(join(targetDir, 'base.ts'))).toBe(true);
    expect(existsSync(join(targetDir, 'types.ts'))).toBe(true);
  });

  test('built CLI prints version with --version', () => {
    const result = spawnSync('node', [CLI_PATH, '--version'], {encoding: 'utf-8'});
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

if (!distExists) {
  // eslint-disable-next-line no-console
  console.log(
    `[smoke] dist/cli/index.js not found — skipping smoke tests. Run \`bun run build\` first.`,
  );
}
