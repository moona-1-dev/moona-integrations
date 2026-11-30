/** Runs an example's `main` only when the file is executed directly, so tests can import its pure functions. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { RegistryNotPopulatedError } from './registry.ts';

export function runMain(metaUrl: string, main: () => Promise<void>): void {
  const entry = process.argv[1];
  if (!entry || pathToFileURL(path.resolve(entry)).href !== metaUrl) return;
  main().catch((error: unknown) => {
    // A chain with no deployment in the registry is an expected state, not a bug: say so plainly and exit non-zero.
    console.error(error instanceof RegistryNotPopulatedError ? `${error.name}: ${error.message}` : error);
    process.exitCode = 1;
  });
}

/** Minimal `--flag value` reader for the examples; positional arguments are those before the first flag. */
export function parseArgs(argv: readonly string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg.startsWith('--')) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      flags.set(arg.slice(2), value);
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

/** JSON with bigint as decimal strings. */
export function json(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2);
}
