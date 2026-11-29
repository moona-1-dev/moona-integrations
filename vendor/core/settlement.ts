/**
 * Where a create or buy request stands, from everything the two chains have recorded about it.
 *
 * ── ONE FUNCTION OF THE FACTS, NOT A LATCH ──
 *
 * A status that is whatever the last handler wrote, with final endings (`refunded`, `cancelled`), depends on the ORDER
 * events were indexed in, which is not fixed across chains, and lets the first refund of any size end a request. Here the
 * status is recomputed from the
 * accumulated facts each time either chain adds one, so every indexing order that sees the same events reaches the
 * same answer, and a reorg that removes a fact removes its effect.
 *
 * ── WHAT "REFUNDED" MEANS, FROM THE CONTRACTS ──
 *
 * Each leg owes a definite amount, and the two are judged SEPARATELY:
 *
 *   ORIGIN (Base). If the request's own Across deposit (the ticket) is never filled, Across refunds its depositor —
 *   the request's `MoonaRefundEscrow` — the deposit's `inputAmount`, which `MoonaBaseIngress._submit` requires to
 *   equal `payment.fundingInput`. `release` forwards the escrow's whole balance to the requester. Owed:
 *   `fundingInput`, unless the ticket reached the market chain.
 *
 *   MARKET (Robinhood Chain). Every wei `MoonaRHReceiver` received for a request that did not execute becomes
 *   `refundable` (`handleV3AcrossMessage` for late or extra fills, `_releasePrincipal` for the credited principal on
 *   a cancel or an expiry) and leaves only through `tryRefund`, which emits `Refunded`. Owed: everything received.
 *
 * WHY NOT "THE MONEY IS IN EXACTLY ONE LEG". The receiver accepts ANY Across fill whose message encodes the request
 * (`handleV3AcrossMessage` checks the spoke pool, the asset and the request, never the ticket), and the message is
 * public in `Requested`. After expiry or a cancel any amount is taken as refundable, so 1 wei filled by a stranger
 * would, under a one-leg rule, move settlement to the market chain and call the request repaid while the ticket's
 * input amount still sat in the escrow on Base. So the ticket counts as having reached the market chain only when
 * a fill delivered at least the principal: the ingress pins the ticket's `outputAmount` to the principal
 * (`MoonaBaseIngress.sol:196`) and Across delivers exactly `outputAmount`. A fill that large that was not the
 * ticket gave the person their principal on the market chain anyway, and any origin refund on top is theirs too.
 *
 * An escrow sweep below `fundingInput` — 1 wei sent to the escrow, or a sweep before Across's refund bundle lands —
 * is recorded and repays nothing.
 *
 * NOT COVERED, and not claimed: the execution budget and any native clamp refund that could not be pushed are paid
 * by `claimUnusedBudget`, which emits nothing. They are not principal and do not enter this test.
 */

/** The receiver's ending, by meaning: CREATED and BOUGHT both executed. */
export type MarketOutcome = 'executed' | 'cancelled' | 'refunded';

export type RequestStatus =
  | 'requested' | 'funded' | 'authenticated' | 'ready'
  | 'executed' | 'cancelled' | 'refunded' | 'expired';

export interface SettlementFacts {
  /** Principal was CREDITED on the market chain. A fill that credited nothing (late, extra, dust) is not funding. */
  readonly funded: boolean;
  readonly authenticated: boolean;
  /** The market chain's ending, or null while it has recorded none. */
  readonly outcome: MarketOutcome | null;
  /** The request's declared principal, the ticket's `outputAmount`; null when the Base request is not indexed. */
  readonly principal: bigint | null;
  /** What the origin leg owes back; null when the ticket was not read, which can never settle on the origin. */
  readonly fundingInput: bigint | null;
  readonly originRecovered: bigint;
  readonly marketReceived: bigint;
  /** The largest single fill the receiver took in. */
  readonly largestFill: bigint;
  /** Refunds the market chain paid while the request had not executed. */
  readonly marketRefunded: bigint;
}

/** `funded` and `authenticated` are independent; `ready` is both, and neither implies the other. */
export function progress(funded: boolean, authenticated: boolean): RequestStatus {
  if (funded && authenticated) return 'ready';
  if (funded) return 'funded';
  if (authenticated) return 'authenticated';
  return 'requested';
}

/** Did the ticket (or a fill as large) reach the market chain? Unknown without the principal, so: no. */
export function ticketReachedMarket(f: SettlementFacts): boolean {
  return f.principal !== null && f.principal > 0n && f.largestFill >= f.principal;
}

/** Has the origin leg nothing left to pay back? */
export function originRepaid(f: SettlementFacts): boolean {
  if (ticketReachedMarket(f)) return true;
  return f.fundingInput !== null && f.originRecovered >= f.fundingInput;
}

/** Has every leg paid back everything it owes? */
export function refundComplete(f: SettlementFacts): boolean {
  return originRepaid(f) && f.marketRefunded >= f.marketReceived;
}

export function requestStatus(f: SettlementFacts): RequestStatus {
  // An execution is never undone by a later refund of something else (a clamp excess, an extra fill, a dust sweep
  // of the escrow): the person has their tokens.
  if (f.outcome === 'executed') return 'executed';
  if (refundComplete(f)) return 'refunded';
  // Confirmed, and a refund is still owed.
  if (f.outcome === 'cancelled') return 'cancelled';
  // The receiver ended it as refunded, or the origin escrow repaid the deposit, but value is still owed: more
  // arrived on the market chain after its refund, or the ticket's refund is still to come on Base.
  if (f.outcome === 'refunded') return 'expired';
  if (!ticketReachedMarket(f) && f.fundingInput !== null && f.originRecovered >= f.fundingInput) return 'expired';
  return progress(f.funded, f.authenticated);
}

/** `MoonaRHReceiver.Terminal`: OPEN 0, CREATED 1, CANCELLED 2, REFUNDED 3, BOUGHT 4. OPEN is not an ending. */
export const MARKET_OUTCOME: Readonly<Record<number, MarketOutcome | undefined>> = {
  0: undefined, 1: 'executed', 2: 'cancelled', 3: 'refunded', 4: 'executed',
};
