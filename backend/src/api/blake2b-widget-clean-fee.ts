/**
 * The clean next-block fee from getblocktemplate (see blake2b-widget-blocks.ts). No imports, so
 * it can be tested on its own.
 */

// The consensus limit (REDUCED_DATA_MAX_BLOCK_WEIGHT under rdts); cesspool's jars use the same.
export const BLOCK_WEIGHT_LIMIT = 800_000;
// Weight the node keeps free for the coinbase.
const COINBASE_RESERVE = 8_000;
// Clean transactions left out of the template, in vbytes, above which the block counts as full.
const LEFT_OUT_FULL_VB = 10_000;
// Share of the template's weight (taken from its end, the part filled by fee rate) whose low
// percentile is the cut-off.
const TAIL_SHARE = 0.25;
// …and at least this many lone transactions in it.
const MIN_TAIL = 5;

/**
 * Pure part of the clean fee, testable. [txs] are getblocktemplate's transactions in template
 * order; [pool] the backend's mempool (to see whether clean transactions were left out).
 */
export function computeCleanFee(txs: any[] | undefined, weightLimit: number | undefined,
  pool: { [txid: string]: { vsize?: number; weight?: number; adjustedFeePerVsize?: number; effectiveFeePerVsize?: number } } | undefined,
  minRelay: number | null): { cleanFee: number | null, cleanFeeFull: boolean | null } {
  if (!Array.isArray(txs)) { return { cleanFee: null, cleanFeeFull: null }; }
  const limit = (typeof weightLimit === 'number' && weightLimit > 0 ? weightLimit : BLOCK_WEIGHT_LIMIT) - COINBASE_RESERVE;
  const rate = (t: any): number => t.fee * 4 / t.weight; // sat per vbyte
  const total = txs.reduce((s, t) => s + (t.weight || 0), 0);
  const inTemplate = new Set<string>(txs.map(t => t.txid));
  // The block is full when transactions were left out for their fee rate: in the mempool, not
  // in the template, paying at least the relay minimum but no more than the cut-off. One paying
  // more and still left out was left out for being spam (or spending spam), so it doesn't count.
  const children = new Set<number>();
  for (const t of txs) { for (const d of (t.depends || [])) { children.add(d - 1); } }
  // The tail: the last TAIL_SHARE of the template's weight, filled by fee rate. Lone transactions
  // only (no parent or child in the template): a parent carried by its child's fee would read low.
  const tail: number[] = [];
  let acc = 0;
  for (let i = txs.length - 1; i >= 0 && (acc < total * TAIL_SHARE || tail.length < MIN_TAIL); i--) {
    const t = txs[i];
    acc += t.weight || 0;
    if (!(t.weight > 0) || typeof t.fee !== 'number') { continue; }
    if ((t.depends || []).length || children.has(i)) { continue; }
    tail.push(rate(t));
  }
  if (!tail.length) {
    return { cleanFee: minRelay, cleanFeeFull: txs.length ? null : false };
  }
  tail.sort((a, b) => a - b);
  // A low percentile rather than the minimum, so one odd transaction doesn't set it.
  const cut = tail[Math.floor(tail.length * 0.1)];
  let leftOutVb = 0;
  for (const txid in (pool || {})) {
    if (inTemplate.has(txid)) { continue; }
    const p = pool![txid];
    const r = p.adjustedFeePerVsize ?? p.effectiveFeePerVsize;
    if (typeof r !== 'number' || r > cut) { continue; }
    if (minRelay !== null && r < minRelay) { continue; }
    leftOutVb += p.vsize ?? (p.weight ? p.weight / 4 : 0);
  }
  const full = leftOutVb > LEFT_OUT_FULL_VB || total >= limit * 0.97;
  if (!full) { return { cleanFee: minRelay ?? cut, cleanFeeFull: false }; }
  return { cleanFee: Math.round(cut * 100) / 100, cleanFeeFull: true };
}
