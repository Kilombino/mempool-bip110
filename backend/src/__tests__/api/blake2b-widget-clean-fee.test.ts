import { computeCleanFee } from '../../api/blake2b-widget-clean-fee';

// A template transaction paying [rate] sat/vB at [weight] WU.
const tx = (id: string, rate: number, weight = 1000, depends: number[] = []) =>
  ({ txid: id, fee: Math.round(rate * weight / 4), weight, depends });

describe('Blake2b widget clean fee', () => {
  test('full block: the cut-off is a low percentile of the rate-ordered tail', () => {
    // Age-priority area first (cheap), then by fee rate, highest first.
    const txs = [tx('p1', 0.1), tx('p2', 0.2)];
    for (let i = 0; i < 40; i++) { txs.push(tx('f' + i, 10 - i * 0.2)); }
    // Waiting clean transactions under the cut-off: the block is full.
    const pool: any = {};
    for (let i = 0; i < 30; i++) { pool['w' + i] = { vsize: 500, adjustedFeePerVsize: 1 }; }
    const r = computeCleanFee(txs, 800000, pool, 0.1);
    expect(r.cleanFeeFull).toBe(true);
    // Tail = last 25% of weight = the last 11 txs, rates 4.2 down to 2.2; the 10th percentile is the second lowest.
    expect(r.cleanFee).toBeCloseTo(2.4, 5);
  });

  test('room for everything: the minimum relay fee', () => {
    const txs = [tx('a', 5), tx('b', 3), tx('c', 1)];
    const r = computeCleanFee(txs, 800000, {}, 0.1);
    expect(r.cleanFeeFull).toBe(false);
    expect(r.cleanFee).toBe(0.1);
  });

  test('spam left out above the cut-off does not make the block full', () => {
    const txs = [tx('a', 5), tx('b', 3), tx('c', 1)];
    const pool: any = { spam: { vsize: 200000, adjustedFeePerVsize: 20 } };
    expect(computeCleanFee(txs, 800000, pool, 0.1).cleanFeeFull).toBe(false);
  });

  test('a cheap parent carried by its child is not the cut-off', () => {
    const txs = [tx('x', 4), tx('y', 4), tx('parent', 0.1), tx('child', 50, 1000, [3])];
    const pool: any = { w: { vsize: 20000, adjustedFeePerVsize: 1 } };
    const r = computeCleanFee(txs, 800000, pool, 0.1);
    expect(r.cleanFeeFull).toBe(true);
    expect(r.cleanFee).toBe(4);
  });

  test('a template as heavy as the limit is full', () => {
    const txs: any[] = [];
    for (let i = 0; i < 780; i++) { txs.push(tx('t' + i, 2, 1000)); }
    expect(computeCleanFee(txs, 800000, {}, 0.1)).toEqual({ cleanFee: 2, cleanFeeFull: true });
  });

  test('no template: nothing', () => {
    expect(computeCleanFee(undefined, undefined, {}, 0.1)).toEqual({ cleanFee: null, cleanFeeFull: null });
  });
});
