/**
 * Comment-only guard for vendored TypeScript.
 *
 * `scripts/sync-core.ts` rewrites the comments of the files it vendors (see `comment-rewrites.ts`). This module proves that
 * such a rewrite touched nothing but comments: it finds every comment with the TypeScript parser (so a `//` inside a string,
 * a template literal or a regular expression is never mistaken for one), removes them, and compares what is left, byte for
 * byte, before and after. Whitespace outside comments counts, so even a moved line break fails.
 *
 * The sha256 of the comment-free text (`codeSha256`) is recorded in provenance/manifest.json for every rewritten file, equal
 * for the core's blob and for the file as written here. `scripts/verify-provenance.ts` recomputes it offline.
 */
import { createHash } from 'node:crypto';
import ts from 'typescript';

export interface CommentRange {
  readonly pos: number;
  readonly end: number;
}

/** Every comment of a TypeScript source, in order, found through the parser's token trivia. */
export function commentRanges(source: string): CommentRange[] {
  const file = ts.createSourceFile('vendored.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found = new Map<number, CommentRange>();
  const collect = (ranges: readonly ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) found.set(range.pos, { pos: range.pos, end: range.end });
  };
  const visit = (node: ts.Node): void => {
    // JSDoc nodes are comments; the same text is collected as trivia of the token that follows.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(file);
    if (children.length === 0) {
      collect(ts.getLeadingCommentRanges(source, node.getFullStart()));
      collect(ts.getTrailingCommentRanges(source, node.getFullStart()));
      return;
    }
    for (const child of children) visit(child);
  };
  visit(file);
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

/** The source with every comment removed and everything else untouched. */
export function stripComments(source: string): string {
  let out = '';
  let at = 0;
  for (const range of commentRanges(source)) {
    out += source.slice(at, range.pos);
    at = range.end;
  }
  return out + source.slice(at);
}

/** sha256 of the comment-free source: identical before and after a comment-only rewrite. */
export function codeSha256(source: string): string {
  return createHash('sha256').update(stripComments(source)).digest('hex');
}

/** Fails unless `after` differs from `before` in comments only. */
export function assertCommentOnly(label: string, before: string, after: string): void {
  const a = stripComments(before);
  const b = stripComments(after);
  if (a === b) return;
  let at = 0;
  while (at < a.length && at < b.length && a[at] === b[at]) at += 1;
  const show = (text: string) => JSON.stringify(text.slice(Math.max(0, at - 30), at + 50));
  throw new Error(`${label}: the rewrite changed code, not only comments (first difference at code offset ${at}: before ${show(a)}, after ${show(b)})`);
}

/**
 * Text that must not appear in a published comment: internal decision-record numbers, private repository paths, the name of
 * the indexing framework and of internal deployments, and package specifiers that only resolve inside the private repository.
 */
export const PRIVATE_COMMENT_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['decision-record number', /\bADR[-_ ]?\d{4}\b/i],
  ['private repository path', /\b(apps|packages)\/[\w.@-]/],
  ['indexing framework name', /\bPonder\b/i],
  ['internal deployment id', /\b46630\b/],
  ['private package specifier', /@moona\//],
  ['dated owner note', /\(owner\b/i],
  ['real token name from indexed data', /\bGAMMA\b/],
];

/** One line per private reference found in the comments of `source`. */
export function privateCommentProblems(label: string, source: string): string[] {
  const problems: string[] = [];
  for (const range of commentRanges(source)) {
    const text = source.slice(range.pos, range.end);
    for (const [name, pattern] of PRIVATE_COMMENT_PATTERNS) {
      const match = pattern.exec(text);
      if (match) problems.push(`${label}: comment contains a ${name} (${JSON.stringify(match[0])})`);
    }
  }
  return problems;
}
