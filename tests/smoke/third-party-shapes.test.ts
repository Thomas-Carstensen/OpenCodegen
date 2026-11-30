import {describe, test, expect} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {OpenAPIV3} from 'openapi-types';
import {generateCode, writeGeneratedFiles} from '../../src/codegen/index.js';
import {compileGeneratedTypeScript} from '../helpers/tsc.js';

// Generates the TypeScript client for the third-party-shapes fixture (minimal rebuilds of Dalux and EnergyKey
// shapes) through the real write path and compiles it, as a consumer's strict Vite project would.
// tests/smoke/csharp.test.ts builds the same fixture as C# and runs round-trip checks on it.

const FIXTURE_SPEC = join(import.meta.dir, '..', 'fixtures', 'third-party-shapes-spec.json');

describe('third-party shapes', () => {
  test.each(['string', 'Date'] as const)('the generated client compiles under tsc --strict (dateType %s)', async (dateType) => {
    const dir = mkdtempSync(join(tmpdir(), `opencodegen-third-party-${dateType}-`));
    try {
      const doc = JSON.parse(readFileSync(FIXTURE_SPEC, 'utf-8')) as OpenAPIV3.Document;
      const files = generateCode(doc, {
        source: FIXTURE_SPEC,
        target: dir,
        codegen: {dateType, enumType: 'constObject', propertyNameStyle: 'original', nullableType: 'null'},
      });
      await writeGeneratedFiles(files, dir);

      const result = compileGeneratedTypeScript(dir, {verbatimModuleSyntax: true});

      expect(result.stdout).toBe('');
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }, 120_000);
});
