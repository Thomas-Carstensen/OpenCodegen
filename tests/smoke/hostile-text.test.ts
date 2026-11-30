import {describe, test, expect, beforeAll, afterAll} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';
import {compileGeneratedTypeScript} from '../helpers/tsc.js';

// Generates the TypeScript client for the hostile-text fixture through the real write path (Prettier included) and
// imports it. Every description, name and value in the fixture carries a payload that throws when it runs, so a
// payload that escapes its comment or string literal fails the import. Escaping is proven by running the code, not
// by matching its text. tests/smoke/csharp.test.ts builds the same fixture as C#.

const FIXTURE_SPEC = join(import.meta.dir, '..', 'fixtures', 'hostile-text-spec.json');
const readFixture = (): OpenAPIV3.Document => JSON.parse(readFileSync(FIXTURE_SPEC, 'utf-8')) as OpenAPIV3.Document;

/** Generates the fixture into a fresh temp folder, returning the folder. */
const generateInto = async (enumType: 'constObject' | 'enum'): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), `opencodegen-hostile-${enumType}-`));
  const files = generateCode(readFixture(), {
    source: FIXTURE_SPEC,
    target: dir,
    codegen: {dateType: 'string', enumType, propertyNameStyle: 'original', nullableType: 'null'},
  });
  await writeGeneratedFiles(files, dir);
  return dir;
};

describe.each(['constObject', 'enum'] as const)('hostile spec text, enumType %s', (enumType) => {
  let dir: string;

  // Generating, formatting and importing a client outlasts bun's 5s hook default on a loaded machine.
  beforeAll(async () => {
    dir = await generateInto(enumType);
  }, 60_000);

  afterAll(() => {
    rmSync(dir, {recursive: true, force: true});
  });

  test('every generated module imports without running spec text', async () => {
    const modules = await Promise.all(
      ['types.ts', 'base.ts', 'hostile-text-client.ts'].map((file) => import(join(dir, file))),
    );

    expect(modules[2].HostileTextClient).toBeFunction();
  });

  test('enum values reach the generated code unchanged', async () => {
    const {HostileLevel} = await import(join(dir, 'types.ts'));
    const declared = (readFixture().components!.schemas!.HostileLevel as OpenAPIV3.SchemaObject).enum;

    expect(Object.values(HostileLevel)).toEqual(declared!);
  });
});

test('the generated client compiles under tsc --strict', async () => {
  const dir = await generateInto('constObject');
  try {
    const result = compileGeneratedTypeScript(dir, {verbatimModuleSyntax: true});

    expect(result.stdout).toBe('');
    expect(result.status).toBe(0);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}, 120_000);
