import axios from 'axios';
import bitcoinClient from './bitcoin/bitcoin-client';
import blocks from './blocks';
import mempool from './mempool';
import feeApi from './fee-api';
import logger from '../logger';
import { BLOCK_WEIGHT_LIMIT, computeCleanFee } from './blake2b-widget-clean-fee';

export { BLOCK_WEIGHT_LIMIT };

/**
 * The widget's "recent blocks" row and the clean next-block fee (see blake2b-widget.ts).
 *
 * Recent blocks: the last few blocks the backend already holds in memory, each with how full
 * it is (weight out of the 800,000 consensus limit, as cesspool.lol draws its jars) and its
 * sewage grade from cesspool.lol's public API. The grade is fetched by the SERVER once per
 * block hash and kept; phones never call cesspool. If cesspool is down or has not graded the
 * block yet, the block is still listed, with grade null, and the grade is asked for again on a
 * later refresh (at most once a minute per block, given the widget's 60 s cache).
 *
 * Clean fee: the fee rate needed to enter the next block counting only transactions that are
 * not spam. Our mining node already keeps spam out of its own template (Sift marks spam with
 * prioritisetransaction -1e15, and the node's filters refuse the rest at admission), so the
 * node's getblocktemplate IS the clean next block. While the template is full, the rate to
 * get in is the lowest one among the transactions the node picked last (it adds them by fee
 * rate, after the age-priority area at the start of the block). While there is room for every
 * clean transaction, anything paying the node's minimum relay fee gets in.
 */

// The widget shows up to 11: the newest one big and two rows of five.
const RECENT = 11;
const CESSPOOL = 'https://cesspool.lol/api/v1/block/';
const CESSPOOL_TIMEOUT_MS = 6_000;
// cesspool asks for under 30 requests a minute; we make at most RECENT per widget refresh (60 s).
const GRADE_RETRY_MS = 60_000;
// After this long without a grade the block stays "unknown" for good (cesspool skipped it).
const GRADE_GIVE_UP_MS = 2 * 3600_000;

export interface RecentBlock {
  height: number;
  hash: string;
  time: number;            // block header time (Unix s)
  interval: number | null; // seconds since the previous block's header time
  weight: number;
  size: number;
  txCount: number;
  totalFees: number | null; // sats paid in fees (coinbase reward minus subsidy)
  fullPct: number;         // weight / 800,000 × 100
  pool: string | null;     // mempool's pool name
  grade: string | null;    // pristine | tainted | foul | raw, null if unknown
  gradeLabel: string | null;
  sewagePct: number | null; // share of the block's weight that is sewage, in percent
  url: string | null;      // the block's page on cesspool.lol
}

export interface CleanFee {
  cleanFee: number | null;        // sat/vB to enter the next block without spam
  cleanFeeFull: boolean | null;   // true when the clean block is full (the fee is a real cut-off)
  cleanFeeHeight: number | null;  // the height the template is for
  nextBlockFee: number | null;    // the usual "next block" (high priority) fee, spam included
  cleanBlockTxs: number | null;   // transactions in that clean next block (the template)
  minRelayFee: number | null;     // the node's minimum relay fee, sat/vB
}

interface Grade { hash: string; grade: string | null; label: string | null; share: number | null;
  url: string | null; firstTry: number; lastTry: number; done: boolean; }

class Blake2bWidgetBlocks {
  private grades = new Map<number, Grade>();

  public async $recentBlocks(): Promise<RecentBlock[] | null> {
    // Consecutive blocks from the newest down; memory can have gaps (a restart from an old cache).
    const run = (list: any[] | undefined): any[] => {
      const sorted = [...(list || [])].filter(b => !b.stale).sort((a, b) => b.height - a.height);
      const out: any[] = [];
      for (const b of sorted) {
        if (out.length && b.height !== out[out.length - 1].height - 1) { break; }
        if (!out.length || b.height !== out[out.length - 1].height) { out.push(b); }
        if (out.length > RECENT) { break; }
      }
      return out;
    };
    let sorted = run(blocks.getBlocks());
    // Fewer in memory than shown (right after a start): the same lookup /api/v1/blocks makes.
    if (sorted.length < RECENT + 1) {
      try {
        const more = run(await blocks.$getBlocks(undefined, RECENT + 1));
        if (more.length > sorted.length) { sorted = more; }
      } catch (e) { /* keep what memory has */ }
    }
    if (!sorted.length) { return null; }
    const shown = sorted.slice(0, RECENT);
    await Promise.all(shown.map(b => this.$grade(b.height, b.id)));
    this.trim(shown[shown.length - 1].height);
    return shown.map((b, i) => {
      const prev = sorted[i + 1];
      const g = this.grades.get(b.height);
      const own = g && g.hash === b.id ? g : null;
      return {
        height: b.height,
        hash: b.id,
        time: b.timestamp,
        interval: prev && prev.height === b.height - 1 ? b.timestamp - prev.timestamp : null,
        weight: b.weight,
        size: b.size,
        txCount: b.tx_count,
        totalFees: typeof b.extras?.totalFees === 'number' && isFinite(b.extras.totalFees) ? b.extras.totalFees : null,
        fullPct: Math.round(b.weight / BLOCK_WEIGHT_LIMIT * 1000) / 10,
        pool: b.extras?.pool?.name ?? null,
        grade: own?.grade ?? null,
        gradeLabel: own?.label ?? null,
        sewagePct: own?.share != null ? Math.round(own.share * 10000) / 100 : null,
        url: own?.url ?? null,
      };
    });
  }

  /** Asks cesspool for one block's grade, unless known or asked too recently. Never throws. */
  private async $grade(height: number, hash: string): Promise<void> {
    const now = Date.now();
    let g = this.grades.get(height);
    if (g && g.hash !== hash) { g = undefined; } // reorg: a different block at this height
    if (g && (g.done || now - g.lastTry < GRADE_RETRY_MS)) { return; }
    if (!g) { g = { hash, grade: null, label: null, share: null, url: null, firstTry: now, lastTry: 0, done: false }; }
    g.lastTry = now;
    this.grades.set(height, g);
    try {
      const r = await axios.get(`${CESSPOOL}${height}.json`, {
        timeout: CESSPOOL_TIMEOUT_MS,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; block-widget)', 'Accept': 'application/json' },
        validateStatus: s => s === 200 || s === 404,
      });
      const d = r.status === 200 ? r.data : null;
      // Key on the hash: near the tip a block can be replaced by a reorg.
      if (d && d.hash === hash && typeof d.grade === 'string') {
        g.grade = d.grade;
        g.label = typeof d.grade_label === 'string' ? d.grade_label : null;
        g.share = typeof d.sewage_share === 'number' && isFinite(d.sewage_share) ? d.sewage_share : null;
        g.url = typeof d.url === 'string' && d.url.startsWith('https://cesspool.lol/') ? d.url : null;
        g.done = true;
      }
    } catch (e) {
      logger.debug(`blake2b widget: cesspool grade for ${height} failed: ` + (e instanceof Error ? e.message : e));
    }
    if (!g.done && now - g.firstTry > GRADE_GIVE_UP_MS) { g.done = true; }
  }

  private trim(lowest: number): void {
    for (const h of this.grades.keys()) {
      if (h < lowest - 10) { this.grades.delete(h); }
    }
  }

  public async $cleanFee(): Promise<CleanFee> {
    let nextBlockFee: number | null = null;
    try {
      const f = feeApi.getRecommendedFee();
      nextBlockFee = typeof f?.fastestFee === 'number' && isFinite(f.fastestFee) ? f.fastestFee : null;
    } catch (e) { nextBlockFee = null; }
    const none: CleanFee = { cleanFee: null, cleanFeeFull: null, cleanFeeHeight: null, nextBlockFee, minRelayFee: null, cleanBlockTxs: null };
    let gbt: any;
    try {
      gbt = await bitcoinClient.getBlockTemplate({ rules: ['segwit', 'blake2b'] });
    } catch (e) {
      logger.debug('blake2b widget: getblocktemplate failed: ' + (e instanceof Error ? e.message : e));
      return none;
    }
    const info: any = mempool.getMempoolInfo();
    const minRelay = typeof info?.mempoolminfee === 'number' ? Math.round(info.mempoolminfee * 1e8) / 1000 : null; // BTC/kvB → sat/vB
    const r = computeCleanFee(gbt?.transactions, gbt?.weightlimit, mempool.getMempool(), minRelay);
    return { ...none, ...r, cleanFeeHeight: typeof gbt?.height === 'number' ? gbt.height : null, minRelayFee: minRelay,
      cleanBlockTxs: Array.isArray(gbt?.transactions) ? gbt.transactions.length : null };
  }
}

export default new Blake2bWidgetBlocks();
