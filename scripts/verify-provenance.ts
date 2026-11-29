/**
 * Offline provenance check: every file the manifest lists exists with the recorded sha256, and no file in the
 * synced folders is missing from the manifest. For a file whose comments were rewritten (`transform`), it also recomputes
 * the sha256 of the comment-free text and requires it to equal the `codeSha256` the sync recorded for the core's blob: the
 * file's code is then the core's code, and only comments differ. No file may carry a private reference in a comment.
 * It does not need the core repository; to compare with the core itself, run `npm run sync:core -- --core <path> --check`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeSha256, privateCommentProblems } from './comment-guard.ts';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNCED_DIRS = ['abis', 'vendor/core', 'registry'] as const;
/** Not copies of core data: the schema is authored here. */
const AUTHORED = new Set(['registry/registry.schema.json']);

interface Manifest {
  coreCommit: string;
  files: { path: string; sha256: string; codeSha256?: string; transform?: string }[];
}

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'provenance', 'manifest.json'), 'utf8')) as Manifest;
const problems: string[] = [];
if (!/^[0-9a-f]{40}$/.test(manifest.coreCommit)) problems.push(`coreCommit is not a 40-hex commit: ${manifest.coreCommit}`);

const listed = new Set(manifest.files.map((file) => file.path));
for (const file of manifest.files) {
  const target = path.join(ROOT, file.path);
  if (!fs.existsSync(target)) {
    problems.push(`${file.path}: listed in the manifest but missing`);
    continue;
  }
  const actual = createHash('sha256').update(fs.readFileSync(target)).digest('hex');
  if (actual !== file.sha256) problems.push(`${file.path}: sha256 ${actual} differs from the manifest's ${file.sha256}`);
  if (file.path.endsWith('.ts') && file.path.startsWith('vendor/core/')) {
    const text = fs.readFileSync(target, 'utf8');
    if (!file.codeSha256) problems.push(`${file.path}: the manifest records no codeSha256`);
    else if (codeSha256(text) !== file.codeSha256) problems.push(`${file.path}: its code (comments removed) differs from the core's: the manifest's codeSha256 is ${file.codeSha256}`);
    problems.push(...privateCommentProblems(file.path, text));
  }
}
for (const dir of SYNCED_DIRS) {
  for (const name of fs.readdirSync(path.join(ROOT, dir))) {
    const relative = `${dir}/${name}`;
    if (!listed.has(relative) && !AUTHORED.has(relative)) problems.push(`${relative}: present but not in the manifest`);
  }
}

if (problems.length) {
  console.error(`provenance FAILED (${problems.length}):\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log(`provenance OK: ${manifest.files.length} files match core commit ${manifest.coreCommit}`);
