import {spawnSync} from 'node:child_process';

/** Whether a .NET SDK answers `dotnet --version`. */
export const dotnetAvailable = (): boolean => spawnSync('dotnet', ['--version'], {encoding: 'utf-8'}).status === 0;

/** What one `dotnet build` reported. */
export interface CsharpBuild {
  /** The exit code, null when the process could not run. */
  status: number | null;
  stdout: string;
  stderr: string;
  /** The count in MSBuild's `N Warning(s)` summary line; NaN when the build printed none. */
  warnings: number;
}

/** Builds a C# project with `dotnet build`, as the C# smoke test and the acceptance gate both do. */
export const buildCsharp = (project: string): CsharpBuild => {
  const result = spawnSync('dotnet', ['build', project, '--nologo'], {encoding: 'utf-8'});
  const warnings = Number(/(\d+) Warning\(s\)/.exec(`${result.stdout}${result.stderr}`)?.[1] ?? NaN);
  return {status: result.status, stdout: result.stdout, stderr: result.stderr, warnings};
};
