import {spawnSync, type SpawnSyncReturns} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

const TSC = join(import.meta.dir, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');

/** The compiler options every generated-client compile check starts from. */
const BASE_OPTIONS = {
  target: 'ES2022',
  module: 'ESNext',
  moduleResolution: 'Bundler',
  lib: ['ES2022', 'DOM'],
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

/**
 * Type-checks the generated `.ts` files in `dir` under `strict` plus `extraOptions`, through the repo's own `tsc`.
 * Writes a `tsconfig.json` into `dir`. A clean compile has exit status 0 and empty stdout.
 */
export const compileGeneratedTypeScript = (dir: string, extraOptions: Record<string, boolean> = {}): SpawnSyncReturns<string> => {
  const tsconfig = {compilerOptions: {...BASE_OPTIONS, ...extraOptions}, include: ['*.ts']};
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig));
  return spawnSync(process.execPath, [TSC, '-p', join(dir, 'tsconfig.json')], {encoding: 'utf-8'});
};
