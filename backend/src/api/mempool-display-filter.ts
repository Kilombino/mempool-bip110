import { IBitcoinApi } from './bitcoin/bitcoin-api.interface';

/**
 * MEMPOOL.MIN_DISPLAY_FEERATE: the node keeps every transaction, but the backend only
 * ingests the ones that would pay at least this rate (sat/vB) when mined. Everything
 * built on the backend's mempool cache (projected blocks, GBT, stats, fee histograms,
 * websocket updates) then ignores the rest.
 *
 * Rule, using the node's own package data from `getrawmempool true`:
 *  1. seed: every tx whose own rate AND ancestor package rate (fees.ancestor / ancestorsize,
 *     the score miners sort by) are both >= the threshold.
 *  2. close the set over `depends`, so a kept tx never has a missing in-mempool parent.
 *     This is how a high-fee child lifts its low-fee parents (CPFP).
 * A low-fee child of high-fee parents is not seeded: once its parents are mined its own
 * score is what counts, and that is below the floor.
 *
 * Limitation: a tx that pays >= threshold itself but sits on low-fee parents whose
 * combined package stays below the threshold is hidden, together with those parents
 * (a miner applying the same floor would not pick that package either). Packages are
 * judged by ancestor score only, not by full cluster linearisation.
 */
export interface DisplayFilterResult {
  txids: string[];
  hidden: Set<string>;
  count: number;
  vsize: number;
  totalFee: number; // BTC, kept txs only
  hiddenCount: number;
  hiddenVsize: number;
}

export function selectDisplayableTxids(rawMempool: IBitcoinApi.RawMempool, minFeeRate: number): DisplayFilterResult {
  const keep = new Set<string>();
  const stack: string[] = [];

  for (const txid in rawMempool) {
    const entry = rawMempool[txid];
    const ancestorSize = entry.ancestorsize || entry.vsize;
    const ancestorFee = entry.fees?.ancestor ?? entry.fees?.base ?? 0;
    const ancestorRate = ancestorSize > 0 ? (ancestorFee * 100_000_000) / ancestorSize : 0;
    const ownRate = entry.vsize > 0 ? ((entry.fees?.modified ?? entry.fees?.base ?? 0) * 100_000_000) / entry.vsize : 0;
    if (ancestorRate >= minFeeRate && ownRate >= minFeeRate) {
      keep.add(txid);
      stack.push(txid);
    }
  }

  while (stack.length) {
    const txid = stack.pop() as string;
    for (const parent of rawMempool[txid].depends || []) {
      if (rawMempool[parent] && !keep.has(parent)) {
        keep.add(parent);
        stack.push(parent);
      }
    }
  }

  const txids: string[] = [];
  const hidden = new Set<string>();
  let vsize = 0;
  let totalFee = 0;
  let hiddenVsize = 0;
  for (const txid in rawMempool) {
    if (keep.has(txid)) {
      txids.push(txid);
      vsize += rawMempool[txid].vsize;
      totalFee += rawMempool[txid].fees?.base || 0;
    } else {
      hidden.add(txid);
      hiddenVsize += rawMempool[txid].vsize;
    }
  }

  return { txids, hidden, count: txids.length, vsize, totalFee, hiddenCount: hidden.size, hiddenVsize };
}
