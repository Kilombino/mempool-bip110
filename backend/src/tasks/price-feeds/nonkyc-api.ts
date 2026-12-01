import { query } from '../../utils/axios-query';
import priceUpdater, { PriceFeed, PriceHistory } from '../price-updater';
import NeoxaApi from './neoxa-api';

/**
 * BTCB2 price from NonKYC's XBT/USDT market (ex BTCB2/USDT) (USDT taken as USD), the busiest
 * BTCB2 market now that Neoxa is winding down. Neoxa's BTCB2/USDC is only the
 * fallback, used when NonKYC does not answer, so the two are never averaged.
 * NonKYC refuses Tor exits: this has to run without the SOCKS5 proxy.
 */
class NonkycApi implements PriceFeed {
  public name: string = 'NonKYC';
  public currencies: string[] = ['USD'];

  // NonKYC renamed the market BTCB2 -> XBT on 1 Dec 2026 (same marketid). The old
  // symbol is kept as a last resort in case they revert; it answers {} meanwhile.
  public symbols: string[] = ['XBT', 'BTCB2'];
  public url: string = 'https://api.nonkyc.io/api/v2/ticker/XBT_USDT';
  public urlHist: string = 'https://api.nonkyc.io/api/v2/market/candles?symbol=XBT/USDT&resolution=60&countBack=168&firstDataRequest=1';

  private fallback = new NeoxaApi();

  /** @asyncUnsafe */
  public async $fetchPrice(currency): Promise<number> {
    if (currency !== 'USD') {
      return -1;
    }
    for (const sym of this.symbols) {
      try {
        const response = await query(`https://api.nonkyc.io/api/v2/ticker/${sym}_USDT`);
        const last = response ? parseFloat(response['last_price']) : NaN;
        if (last > 0 && isFinite(last)) {
          return Math.round(last * 100) / 100;
        }
      } catch (e) {
        // try the next symbol, then Neoxa
      }
    }
    return this.fallback.$fetchPrice(currency);
  }

  /** @asyncUnsafe */
  public async $fetchRecentPrice(currencies: string[], type: 'hour' | 'day'): Promise<PriceHistory> {
    const priceHistory: PriceHistory = {};
    if (currencies.includes('USD') === false) {
      return priceHistory;
    }

    let bars: any[] = [];
    for (const sym of this.symbols) {
      try {
        const response = await query(this.urlHist.replace('symbol=XBT/', `symbol=${sym}/`));
        bars = response && Array.isArray(response['bars']) ? response['bars'] : [];
      } catch (e) {
        bars = [];
      }
      if (bars.length > 0) {
        break;
      }
    }
    if (bars.length === 0) {
      return this.fallback.$fetchRecentPrice(currencies, type);
    }
    for (const bar of bars) {
      // NonKYC's bar times are milliseconds; mempool's are seconds.
      const t = Math.floor(bar['time'] / 1000);
      if (!(t > 0) || !(bar['close'] > 0)) {
        continue;
      }
      if (priceHistory[t] === undefined) {
        priceHistory[t] = priceUpdater.getEmptyPricesObj();
      }
      priceHistory[t]['USD'] = bar['close'];
    }

    return priceHistory;
  }
}

export default NonkycApi;
