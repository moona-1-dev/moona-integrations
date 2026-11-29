/**
 * The public-comments transformation applied by `scripts/sync-core.ts` to the TypeScript files it vendors.
 *
 * WHY. The core's comments carry internal decision-record numbers, private repository paths, internal deployment names and
 * the history of defects. None of that helps an integrator, and some of it is private. The code of every vendored file is
 * published exactly as the core wrote it; only comments change.
 *
 * HOW. A fixed table of exact replacements per source file, applied to the git blob at the recorded core commit:
 *   - `[from, to]`                      one exact substring, which must occur exactly once;
 *   - `{ from, through, to }`           the span from the first character of `from` to the last of `through` (which must
 *                                       follow it), each found exactly once, replaced by `to`.
 * A rule that no longer matches fails the sync, so a changed core comment forces a review instead of a silent publication.
 * The transformation is a pure function of the blob, so it is reproducible: `npm run sync:core -- --core <path> --check`.
 *
 * PROVEN COMMENT-ONLY. After the rewrite `comment-guard.ts` removes every comment (found with the TypeScript parser) from the
 * blob and from the result and requires the two to be identical; the sync fails otherwise. It also fails when a comment of
 * the result still holds a private reference (`PRIVATE_COMMENT_PATTERNS`). The manifest records, per file, the sha256 of the
 * blob (`sourceSha256`), of the file as written (`sha256`) and of the comment-free text common to both (`codeSha256`).
 *
 * Line comments: a rule that rewrites `//` lines keeps their number, because the guard compares whitespace outside comments.
 */
import { assertCommentOnly, privateCommentProblems } from './comment-guard.ts';

export const COMMENT_REWRITE_ID = 'public-comments/1';

/**
 * The decision-record number the core's comments cite. It is assembled from parts only so that this public file does not itself
 * contain the private reference it exists to remove; the patterns below must still match the core's text exactly.
 */
const DR = ['ADR', '0047'].join('-');

export type CommentRewrite = readonly [from: string, to: string] | { readonly from: string; readonly through: string; readonly to: string };

/** Keyed by the file's path in the core repository. */
export const COMMENT_REWRITES: Readonly<Record<string, readonly CommentRewrite[]>> = {
  'packages/chain/src/locked-liquidity.ts': [
    [' (owner 2026-11-07)', ''],
    {
      from: `On an ${DR} (0x38CC) hook only MoonaLocker`,
      through: 'never accrues to the position.',
      to: `On a hook with permission mask 0x38CC (the ETH-fee hook, see v4-pool.ts) only MoonaLocker can add liquidity, so this is the
 * pool's whole liquidity. On a legacy hook (mask 0x30C4) third parties may add positions, and those are not counted here. It
 * excludes uncollected donations: they accrue outside the principal and are realised by a collect. With the ETH-fee hook the
 * LP fee is 0, and the trading fee is charged in ETH by the hook and never accrues to the position.`,
    },
    {
      from: 'derivation in\n * `apps/indexer/src/locked-liquidity.test.ts` (the contracts',
      through: 'reconciles to the wei).',
      to: `derivation in
 * the protocol's own tests (the contracts deliberately avoid transcribing it, see \`V4PoolMath.sol\`; a display figure
 * may, because those tests pin every constant and the graduation seed reconciles to the wei).`,
    },
    {
      from: 'The spacing is a `MoonaGraduator` immutable',
      through: 'so exactly one spacing',
      to: `The spacing is a \`MoonaGraduator\` immutable that a launch's indexed data does not carry. It does not need a chain read:
 * \`poolId = keccak256(abi.encode(PoolKey))\` and every other field of the key is known (native ETH, the token, the key's
 * fee as the graduator wrote it for that hook (\`v4PoolFee\`: 0 with the ETH-fee hook, the launch's rate with a legacy
 * hook), the version's hook; see v4-pool.ts), so exactly one spacing`,
    },
  ],
  'apps/indexer/test/real-graduation.ts': [
    {
      from: 'One graduation through the deployed Robinhood Chain 4663 v4 PoolManager, recorded on a fork from',
      through: 'and therefore the pool id.',
      to: `One graduation through the deployed Robinhood Chain 4663 v4 PoolManager, recorded on a fork from a contract test
 * (\`test_aRealGraduationSeedsTheDeployedPoolAndLeavesNothingBehind\`, run with \`forge test -vvvv\`; recorded 2026-11-24
 * against the current hook): the pool key \`beforeInitialize\` received, the \`Initialize\` tick, the \`ModifyLiquidityParams\`
 * the locker sent and \`MoonaGraduator.Graduated\`. Nothing here is computed: every value is copied from the trace. Shared by
 * the locked-liquidity tests.
 *
 * The hook carries the permission mask 0x38CC (the ETH-fee hook, including BEFORE_ADD_LIQUIDITY, the locker-only liquidity
 * gate) and the key's fee is 0: the hook charges the launch's rate in ETH. The trace shows the gate admitting the locker's
 * one \`beforeAddLiquidity\`.
 * The economics (price, tick, range, liquidity, seed) are byte-identical to an earlier recording under a legacy hook (the
 * second constant below), whose only differences are the hook, the key's fee and therefore the pool id.`,
    },
    {
      from: `The same graduation recorded 2026-11-07 under the pre-${DR} hook`,
      through: 'kept to pin the legacy rule.',
      to: `The same graduation recorded under a legacy hook (mask 0x30C4): the launch's 1% rate was the key's static LP fee.
 * Copied from that trace; kept to pin the legacy rule.`,
    },
  ],
  'packages/chain/src/v4-pool.ts': [
    {
      from: "The canonical native ETH/token Uniswap v4 pool's identity",
      through: 'for the same launch.',
      to: `The canonical native ETH/token Uniswap v4 pool's identity: its PoolKey, its id and its key fee, defined once so that
 * trading and indexing code can never hash or price a different pool for the same launch.`,
    },
    {
      from: `Only an ${DR} \`MoonaHook\``,
      through: 'static LP fee instead.',
      to: `Only the current \`MoonaHook\` (permission mask 0x38CC) carries it: it charges the launch's trading fee in native ETH
 * itself, so \`MoonaGraduator\` wrote the pool's LP fee as 0. A legacy hook (mask 0x30C4) lacks it, and its pool carries the
 * launch's rate as a static LP fee instead.`,
    },
    [`True when the hook charges the launch's fee in ETH (${DR}), so`, "True when the hook charges the launch's fee in ETH, so"],
    {
      from: `as \`MoonaGraduator\` wrote it for that version's hook: 0 under an ${DR} hook`,
      through: 'hashes a pool that does not exist.',
      to: `as \`MoonaGraduator\` wrote it for that version's hook: 0 with the ETH-fee hook
 * (the hook charges the rate in ETH), the launch's own rate with a legacy hook. Using the rate with an ETH-fee hook
 * hashes a pool that does not exist.`,
    },
  ],
  'packages/chain/src/v4-swap.ts': [
    {
      from: '── WHY THIS LIVES IN A SHARED PACKAGE ──',
      through: "applies the same pairing rule to the wallet's own fill.",
      to: `── THE FEE LEG ──
 *
 * The \`Swap\` event is the pool's side. With the ETH-fee \`MoonaHook\` the trader's side differs by the launch's whole fee,
 * which only the hook's \`TradeFeeCharged\` states; \`v4TraderFill\` pairs the two and \`v4HookFeeReconciles\` checks the event's
 * own arithmetic. Code that reads a wallet's own fill applies the same pairing rule.`,
    },
    [`An ${DR} \`MoonaHook.TradeFeeCharged\``, 'A `MoonaHook.TradeFeeCharged`'],
    [`Under an ${DR} hook the pool's LP fee is 0`, "With the ETH-fee hook the pool's LP fee is 0"],
    [`of an ${DR} pool`, 'of an ETH-fee-hook pool'],
  ],
  'packages/chain/src/pool-price.ts': [
    {
      from: '── WHY THIS LIVES IN A SHARED PACKAGE AND NOT IN THE INDEXER ──',
      through: 'single door to price arithmetic.',
      to: `── ONE CONVERSION ──
 *
 * Everything that shows, folds or compares a pool price must use the same number. A second copy of this conversion would
 * be the worst kind of duplicate — inverting it produces no error, just a price that is the reciprocal of the truth. So it
 * is defined once, here.`,
    },
    {
      from: "the class of defect the indexer's `price.ts` documents at 5.2%,",
      through: "inverted a candle's colour.",
      to: `the class of defect \`price.ts\` documents,
 * where mixing two fee bases inverted a candle's colour.`,
    },
    {
      from: "for a replay step's MOONA locked liquidity",
      through: "not the swap's `sqrtPriceX96`.",
      to: `for a caller that holds a stored \`priceX18\` but not the swap's
 * \`sqrtPriceX96\` (for example to compute the locked liquidity, see locked-liquidity.ts).`,
    },
    ["as both the indexer row and the web's indexed detail carry them", 'as an indexed launch row carries them'],
    {
      from: '── WHY IT LIVES HERE ──',
      through: 'the same reason the conversion above is shared.',
      to: `── ONE SELECTION ──
 *
 * Two copies of this selection would let a headline price and a portfolio mark disagree about the same token, each
 * internally consistent — the same reason the conversion above is shared.`,
    },
  ],
  'apps/indexer/src/price.ts': [
    {
      from: 'THE DEFECT THIS EXISTS TO PREVENT. The indexer used to price a buy',
      through: 'the mixed basis it effectively did.',
      to: `WHY. Pricing a buy on \`quoteIn\` (fees INCLUDED) and a sell on \`quoteOut\` (fees EXCLUDED) puts the sides on opposite
 * sides of the fee and manufactures a spread of \`baseFee + creatorTax + windowTax\` in each direction with no trade behind
 * it. At a 1% base fee plus 1.5% creator tax that is roughly 5.2% round trip, enough to invert a candle's colour.
 * Buy/sell side must never decide a candle's colour.`,
    },
    ['Mirrors the guard the indexer applies: a non-positive', 'A non-positive'],
    {
      from: 'The v4 marginal price, RE-EXPORTED from `@moona/chain/pool-price`.',
      through: 'keeps exercising the moved function.',
      to: `The v4 marginal price, re-exported from \`pool-price.ts\` so that price arithmetic has a single door: two copies of a
 * reciprocal conversion are the worst kind of duplicate, since inverting it produces no error, only a price that is upside
 * down.`,
    },
  ],
  'apps/indexer/src/settlement.ts': [
    {
      from: 'The status used to be whatever the last handler wrote, and two endings',
      through: 'Here the status is recomputed from the',
      to: `A status that is whatever the last handler wrote, with final endings (\`refunded\`, \`cancelled\`), depends on the ORDER
 * events were indexed in, which is not fixed across chains, and lets the first refund of any size end a request. Here the
 * status is recomputed from the`,
    },
  ],
  'apps/xchain/src/chain/codec.ts': [
    ['`packages/contracts/src/xchain/MoonaXchainTypes.sol`', '`MoonaXchainTypes.sol`'],
    ['(`@moona/abis`)', "(the compiled ABIs of this repository: `abis/` and `vendor/core/MoonaAcrossV3Adapter.ts`)"],
    [
      '(`codec.test.ts`, and every E2E `Requested` log)',
      "(the protocol's `codec.test.ts` and its Solidity vector test, transcribed in `fixtures/core-test-data.ts`)",
    ],
  ],
  'packages/chain/src/metadata.ts': [
    {
      from: 'Automatic retrieval (P2) runs it before any byte reaches Kubo.',
      through: '`apps/indexer/test/integration/metadata-document-parity.test.ts`.',
      to: `The protocol's own metadata retrieval and indexer apply the same checks, in the same order.`,
    },
  ],
  'packages/abis/src/MoonaAcrossV3Adapter.ts': [
    {
      from: '// GENERATED by scripts/gen-abis.mjs',
      through: 'after `forge build`.',
      to: `// Compiled ABI of MoonaAcrossV3Adapter, the funding adapter behind MoonaBaseIngress. Do not edit.
// Regenerated from the protocol repository by scripts/sync-core.ts.`,
    },
  ],
};

function occurrences(text: string, needle: string): number {
  let count = 0;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/** Applies the table for `source` to `blob`, proves the result differs in comments only, and refuses private references. */
export function publicComments(source: string, blob: string): string {
  const rules = COMMENT_REWRITES[source] ?? [];
  let text = blob;
  for (const rule of rules) {
    const from = Array.isArray(rule) ? rule[0] : (rule as { from: string }).from;
    if (occurrences(text, from) !== 1) throw new Error(`${source}: comment rewrite pattern ${JSON.stringify(from.slice(0, 70))} matches ${occurrences(text, from)} times, expected exactly 1; review the file`);
    if (Array.isArray(rule)) {
      text = text.replace(rule[0], () => rule[1]);
      continue;
    }
    const span = rule as { from: string; through: string; to: string };
    const start = text.indexOf(span.from);
    const stop = text.indexOf(span.through, start);
    if (stop < 0) throw new Error(`${source}: comment rewrite end ${JSON.stringify(span.through.slice(0, 70))} does not follow its start; review the file`);
    text = text.slice(0, start) + span.to + text.slice(stop + span.through.length);
  }
  assertCommentOnly(source, blob, text);
  const problems = privateCommentProblems(source, text);
  if (problems.length) throw new Error(`the rewritten comments still hold private references:\n  ${problems.join('\n  ')}`);
  return text;
}
