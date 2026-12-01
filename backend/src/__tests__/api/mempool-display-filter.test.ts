import { selectDisplayableTxids } from '../../api/mempool-display-filter';

// fee in sats, sizes in vB; ancestor figures include the tx itself (as getrawmempool reports them)
function entry(fee: number, vsize: number, ancestorFee: number, ancestorSize: number, depends: string[] = []): any {
  return {
    vsize,
    ancestorsize: ancestorSize,
    fees: { base: fee / 1e8, modified: fee / 1e8, ancestor: ancestorFee / 1e8, descendant: fee / 1e8 },
    depends,
  };
}

describe('MIN_DISPLAY_FEERATE mempool filter', () => {
  test('keeps standalone txs at or above the threshold and hides the rest', () => {
    const raw = {
      high: entry(500, 100, 500, 100),     // 5 sat/vB
      exact: entry(90, 100, 90, 100),      // 0.9 sat/vB
      low: entry(50, 100, 50, 100),        // 0.5 sat/vB
      zero: entry(0, 100, 0, 100),
    };
    const result = selectDisplayableTxids(raw, 0.9);
    expect(result.txids.sort()).toEqual(['exact', 'high']);
    expect([...result.hidden].sort()).toEqual(['low', 'zero']);
    expect(result.count).toBe(2);
    expect(result.vsize).toBe(200);
    expect(result.totalFee).toBeCloseTo(590 / 1e8, 12);
    expect(result.hiddenCount).toBe(2);
    expect(result.hiddenVsize).toBe(200);
  });

  test('a high-fee child lifts its low-fee parent (CPFP)', () => {
    const raw = {
      parent: entry(10, 100, 10, 100),                  // 0.1 sat/vB alone
      child: entry(1000, 100, 1010, 200, ['parent']),   // package 5.05 sat/vB
    };
    const result = selectDisplayableTxids(raw, 0.9);
    expect(result.txids.sort()).toEqual(['child', 'parent']);
    expect(result.hiddenCount).toBe(0);
  });

  test('a child whose package stays below the threshold is hidden with its parent', () => {
    const raw = {
      parent: entry(10, 1000, 10, 1000),                // 0.01 sat/vB
      child: entry(200, 100, 210, 1100, ['parent']),    // 2 sat/vB alone, package ~0.19
    };
    const result = selectDisplayableTxids(raw, 0.9);
    expect(result.txids).toEqual([]);
    expect(result.hiddenCount).toBe(2);
  });

  test('a low-fee child of a high-fee parent is hidden, the parent is kept', () => {
    const raw = {
      parent: entry(1000, 100, 1000, 100),              // 10 sat/vB
      child: entry(40, 100, 1040, 200, ['parent']),     // 0.4 sat/vB alone, package 5.2
    };
    const result = selectDisplayableTxids(raw, 0.9);
    expect(result.txids).toEqual(['parent']);
    expect([...result.hidden]).toEqual(['child']);
  });

  test('kept txs never miss an in-mempool ancestor', () => {
    const raw = {
      a: entry(0, 100, 0, 100),
      b: entry(0, 100, 0, 200, ['a']),
      c: entry(2000, 100, 2000, 300, ['b']),            // grandchild pays for all three
      unrelated: entry(10, 100, 10, 100),
    };
    const result = selectDisplayableTxids(raw, 0.9);
    expect(result.txids.sort()).toEqual(['a', 'b', 'c']);
    expect([...result.hidden]).toEqual(['unrelated']);
  });

  test('threshold 0 keeps everything', () => {
    const raw = { a: entry(0, 100, 0, 100), b: entry(1, 100, 1, 100) };
    expect(selectDisplayableTxids(raw, 0).count).toBe(2);
  });
});
