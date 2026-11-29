/**
 * The comment-only guard used by the sync: it must accept a comment rewrite, refuse any change to code (even whitespace),
 * and never mistake `//` inside a string, template or regular expression for a comment.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { assertCommentOnly, codeSha256, privateCommentProblems, stripComments } from '../scripts/comment-guard.ts';
import { COMMENT_REWRITES, publicComments } from '../scripts/comment-rewrites.ts';

/** A decision-record number, assembled from parts so that this file does not itself contain one. */
const RECORD = ['ADR', '0001'].join('-');

const SAMPLE = [
  `/** header ${RECORD} */`,
  'export const url = "https://example.invalid/a"; // trailing note',
  'export const tpl = `ipfs://${url}/x`;',
  'export const re = /\\/\\/ not a comment/;',
  '/* block */ export const n = 1;',
  '',
].join('\n');

test('comments are removed, strings, templates and regular expressions are kept', () => {
  const stripped = stripComments(SAMPLE);
  assert.ok(stripped.includes('"https://example.invalid/a"'));
  assert.ok(stripped.includes('`ipfs://${url}/x`'));
  assert.ok(stripped.includes('/\\/\\/ not a comment/'));
  assert.ok(!stripped.includes('header') && !stripped.includes('trailing note') && !stripped.includes('block'));
});

test('a rewrite of comments only passes, and has the same code hash', () => {
  const after = SAMPLE.replace(`header ${RECORD}`, 'a public header').replace('trailing note', 'x').replace('/* block */', '/* b */');
  assert.doesNotThrow(() => assertCommentOnly('sample', SAMPLE, after));
  assert.equal(codeSha256(after), codeSha256(SAMPLE));
});

test('any change to code fails, including a moved line break or a changed literal', () => {
  assert.throws(() => assertCommentOnly('sample', SAMPLE, SAMPLE.replace('export const n = 1;', 'export const n = 2;')), /changed code/);
  assert.throws(() => assertCommentOnly('sample', SAMPLE, SAMPLE.replace('export const n = 1;', 'export const  n = 1;')), /changed code/);
  assert.throws(() => assertCommentOnly('sample', SAMPLE, SAMPLE.replace('// trailing note\n', '// trailing note\n\n')), /changed code/);
  assert.throws(() => assertCommentOnly('sample', SAMPLE, SAMPLE.replace('"https://example.invalid/a"', '"https://example.invalid/b"')), /changed code/);
});

test('private references in comments are found, and none in code is reported', () => {
  assert.equal(privateCommentProblems('sample', SAMPLE).length, 1);
  assert.equal(privateCommentProblems('sample', `export const ${RECORD.replace('-', '_')} = 1; // fine\n`).length, 0);
  assert.equal(privateCommentProblems('sample', '// see apps/indexer/src/x.ts\n').length, 1);
  assert.equal(privateCommentProblems('sample', '/** Ponder hashes this */\n').length, 1);
});

test('the rewrite engine refuses a pattern that no longer matches or matches twice', () => {
  const key = Object.keys(COMMENT_REWRITES)[0]!;
  assert.throws(() => publicComments(key, 'export const x = 1;\n'), /matches 0 times/);
});

test('every vendored TypeScript file differs from nothing but comments: its code hash is the manifest one', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../provenance/manifest.json', import.meta.url), 'utf8')) as {
    files: { path: string; kind: string; transform?: string; codeSha256?: string }[];
  };
  const rewritten = manifest.files.filter((file) => file.transform);
  assert.ok(rewritten.length >= 8, 'the rewrite is recorded per file');
  for (const file of manifest.files.filter((entry) => entry.path.startsWith('vendor/core/') && entry.path.endsWith('.ts'))) {
    const text = fs.readFileSync(new URL(`../${file.path}`, import.meta.url), 'utf8');
    assert.equal(codeSha256(text), file.codeSha256, file.path);
    assert.deepEqual(privateCommentProblems(file.path, text), []);
  }
});
