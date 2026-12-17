import config from '../../config';
import Client from '@mempool/electrum-client';
import { AbstractBitcoinApi } from './bitcoin-api-abstract-factory';
import { IEsploraApi } from './esplora-api.interface';
import { IElectrumApi } from './electrum-api.interface';
import BitcoinApi from './bitcoin-api';
import logger from '../../logger';
import crypto from 'crypto-js';
import loadingIndicators from '../loading-indicators';
import memoryCache from '../memory-cache';

class BitcoindElectrsApi extends BitcoinApi implements AbstractBitcoinApi {
  private electrumClient: any;

  constructor(bitcoinClient: any) {
    super(bitcoinClient);

    const electrumConfig = { client: 'mempool-v2', version: '1.4' };
    const electrumPersistencePolicy = { retryPeriod: 1000, maxRetry: Number.MAX_SAFE_INTEGER, callback: null };

    const electrumCallbacks = {
      onConnect: (client, versionInfo) => { logger.info(`Connected to Electrum Server at ${config.ELECTRUM.HOST}:${config.ELECTRUM.PORT} (${JSON.stringify(versionInfo)})`); },
      onClose: (client) => { logger.info(`Disconnected from Electrum Server at ${config.ELECTRUM.HOST}:${config.ELECTRUM.PORT}`); },
      onError: (err) => { logger.err(`Electrum error: ${JSON.stringify(err)}`); },
      onLog: (str) => { logger.debug(str); },
    };

    this.electrumClient = new Client(
      config.ELECTRUM.PORT,
      config.ELECTRUM.HOST,
      config.ELECTRUM.TLS_ENABLED ? 'tls' : 'tcp',
      null,
      electrumCallbacks
    );

    this.electrumClient.initElectrum(electrumConfig, electrumPersistencePolicy)
      .then(() => { })
      .catch((err) => {
        logger.err(`Error connecting to Electrum Server at ${config.ELECTRUM.HOST}:${config.ELECTRUM.PORT}`);
      });
  }

  /** @asyncUnsafe */
  async $getAddress(address: string): Promise<IEsploraApi.Address> {
    const addressInfo = await this.bitcoindClient.validateAddress(address);
    if (!addressInfo || !addressInfo.isvalid) {
      throw new Error('Invalid Bitcoin address');
    }

    try {
      const balance = await this.$getScriptHashBalance(addressInfo.scriptPubKey);
      const history = await this.$getScriptHashHistory(addressInfo.scriptPubKey);
      const utxoCounts = await this.$countUtxos(this.encodeScriptHash(addressInfo.scriptPubKey));

      const unconfirmed = history.filter((h) => h.fee).length;

      return {
        'address': addressInfo.address,
        'chain_stats': {
          'funded_txo_count': utxoCounts.confirmed,
          'funded_txo_sum': balance.confirmed ? balance.confirmed : 0,
          'spent_txo_count': 0,
          'spent_txo_sum': balance.confirmed < 0 ? balance.confirmed : 0,
          'tx_count': history.length - unconfirmed,
        },
        'mempool_stats': {
          'funded_txo_count': utxoCounts.unconfirmed,
          'funded_txo_sum': balance.unconfirmed > 0 ? balance.unconfirmed : 0,
          'spent_txo_count': 0,
          'spent_txo_sum': balance.unconfirmed < 0 ? -balance.unconfirmed : 0,
          'tx_count': unconfirmed,
        },
        'electrum': true,
      };
    } catch (e: any) {
      throw new Error(typeof e === 'string' ? e : e && e.message || e);
    }
  }

  /** @asyncUnsafe */
  async $getAddressTransactions(address: string, lastSeenTxId: string): Promise<IEsploraApi.Transaction[]> {
    const addressInfo = await this.bitcoindClient.validateAddress(address);
    if (!addressInfo || !addressInfo.isvalid) {
      throw new Error('Invalid Bitcoin address');
    }

    try {
      loadingIndicators.setProgress('address-' + address, 0);

      const transactions: IEsploraApi.Transaction[] = [];
      const history = await this.$getScriptHashHistory(addressInfo.scriptPubKey);
      history.sort((a, b) => (b.height || 9999999) - (a.height || 9999999));

      let startingIndex = 0;
      if (lastSeenTxId) {
        const pos = history.findIndex((historicalTx) => historicalTx.tx_hash === lastSeenTxId);
        if (pos) {
          startingIndex = pos + 1;
        }
      }
      const endIndex = Math.min(startingIndex + 10, history.length);

      for (let i = startingIndex; i < endIndex; i++) {
        const tx = await this.$getRawTransaction(history[i].tx_hash, false, true);
        transactions.push(tx);
        loadingIndicators.setProgress('address-' + address, (i + 1) / endIndex * 100);
      }

      return transactions;
    } catch (e: any) {
      loadingIndicators.setProgress('address-' + address, 100);
      throw new Error(typeof e === 'string' ? e : e && e.message || e);
    }
  }

  async $getScriptHash(scripthash: string): Promise<IEsploraApi.ScriptHash> {
    try {
      const balance = await this.electrumClient.blockchainScripthash_getBalance(scripthash);
      let history = memoryCache.get<IElectrumApi.ScriptHashHistory[]>('Scripthash_getHistory', scripthash);
      if (!history) {
        history = await this.electrumClient.blockchainScripthash_getHistory(scripthash);
        memoryCache.set('Scripthash_getHistory', scripthash, history, 2);
      }

      const unconfirmed = history ? history.filter((h) => h.fee).length : 0;
      const utxoCounts = await this.$countUtxos(scripthash);

      return {
        'scripthash': scripthash,
        'chain_stats': {
          'funded_txo_count': utxoCounts.confirmed,
          'funded_txo_sum': balance.confirmed ? balance.confirmed : 0,
          'spent_txo_count': 0,
          'spent_txo_sum': balance.confirmed < 0 ? balance.confirmed : 0,
          'tx_count': (history?.length || 0) - unconfirmed,
        },
        'mempool_stats': {
          'funded_txo_count': utxoCounts.unconfirmed,
          'funded_txo_sum': balance.unconfirmed > 0 ? balance.unconfirmed : 0,
          'spent_txo_count': 0,
          'spent_txo_sum': balance.unconfirmed < 0 ? -balance.unconfirmed : 0,
          'tx_count': unconfirmed,
        },
        'electrum': true,
      };
    } catch (e: any) {
      throw new Error(typeof e === 'string' ? e : e && e.message || e);
    }
  }

  /** @asyncUnsafe */
  async $getAddressUtxos(address: string): Promise<IEsploraApi.UTXO[]> {
    const addressInfo = await this.bitcoindClient.validateAddress(address);
    if (!addressInfo || !addressInfo.isvalid) {
      throw new Error('Invalid Bitcoin address');
    }
    const scripthash = this.encodeScriptHash(addressInfo.scriptPubKey);
    return this.$getScriptHashUtxos(scripthash);
  }

  /**
   * `pageSize` 10 es lo que usa la web de mempool; las rutas Esplora por scripthash piden
   * 25, que es el tamaño de página de Esplora: los clientes (bdk_esplora, y con él el
   * wallet Ark) dan por acabado el historial cuando una página trae MENOS de 25, así que
   * con 10 se perdían en silencio las transacciones a partir de la décima.
   */
  async $getScriptHashTransactions(scripthash: string, lastSeenTxId?: string, pageSize = 10): Promise<IEsploraApi.Transaction[]> {
    try {
      loadingIndicators.setProgress('address-' + scripthash, 0);

      const transactions: IEsploraApi.Transaction[] = [];
      let history = memoryCache.get<IElectrumApi.ScriptHashHistory[]>('Scripthash_getHistory', scripthash);
      if (!history) {
        history = await this.electrumClient.blockchainScripthash_getHistory(scripthash);
        memoryCache.set('Scripthash_getHistory', scripthash, history, 2);
      }
      if (!history) {
        throw new Error('failed to get scripthash history');
      }
      history.sort((a, b) => (b.height || 9999999) - (a.height || 9999999));

      let startingIndex = 0;
      if (lastSeenTxId) {
        const pos = history.findIndex((historicalTx) => historicalTx.tx_hash === lastSeenTxId);
        // Antes era `if (pos)`: con la última vista en la posición 0 volvía a empezar por el
        // principio, y con una que no existe (-1) también. Ahora: 0 → sigue desde la 1,
        // inexistente → página vacía en vez de repetir la primera.
        if (pos < 0) {
          return [];
        }
        startingIndex = pos + 1;
      }
      const endIndex = Math.min(startingIndex + pageSize, history.length);

      for (let i = startingIndex; i < endIndex; i++) {
        const tx = await this.$getRawTransaction(history[i].tx_hash, false, true);
        transactions.push(tx);
        loadingIndicators.setProgress('address-' + scripthash, (i + 1) / endIndex * 100);
      }

      return transactions;
    } catch (e: any) {
      loadingIndicators.setProgress('address-' + scripthash, 100);
      throw new Error(typeof e === 'string' ? e : e && e.message || e);
    }
  }

  /** @asyncUnsafe */
  async $getScriptHashUtxos(scripthash: string): Promise<IEsploraApi.UTXO[]> {
    const utxos = await this.$getScriptHashUnspent(scripthash);
    const result: IEsploraApi.UTXO[] = [];
    for(const utxo of utxos) {
      if(utxo.height===0) {
        //Unconfirmed
        result.push({
          txid: utxo.tx_hash,
          vout: utxo.tx_pos,
          status: {
            confirmed: false
          },
          value: utxo.value
        });
      } else {
        //Confirmed
        const blockHash = await this.$getBlockHash(utxo.height);
        const block = await this.$getBlock(blockHash);
        result.push({
          txid: utxo.tx_hash,
          vout: utxo.tx_pos,
          status: {
            confirmed: true,
            block_height: utxo.height,
            block_hash: blockHash,
            block_time: block.timestamp
          },
          value: utxo.value
        });
      }
    }
    return result;
  }

  private $getScriptHashUnspent(scriptHash: string): Promise<IElectrumApi.ScriptHashUtxos[]> {
    return this.electrumClient.blockchainScripthash_listunspent(scriptHash);
  }

  /** @asyncUnsafe */
  async $getTransactionMerkleProof(txId: string): Promise<IEsploraApi.MerkleProof> {
    const tx = await this.$getRawTransaction(txId);
    return this.electrumClient.blockchainTransaction_getMerkle(txId, tx.status.block_height);
  }

  /**
   * Esplora `/tx/:txid/outspend/:vout` COMPLETO para una salida sin gastar o gastada en un
   * bloque (el caso "gastada en el mempool" lo resuelve la ruta con el spendMap).
   * Upstream solo decía `{spent: true}`; Esplora da además quién la gastó (txid, vin) y si
   * está confirmado. El wallet Ark (bark) hace `expect()` sobre esos campos: sin ellos se
   * caía el motor entero en cuanto se gastaba una moneda. El gastador se busca en el
   * historial del script de esa salida (Electrum/Shulcrum), que es como lo hace electrs.
   */
  async $getOutspendDetailed(txId: string, vout: number): Promise<IEsploraApi.Outspend | null> {
    // Formato Esplora (scriptpubkey, status): con skipConversion=true vendría el crudo del
    // nodo (scriptPubKey.hex y sin status) y el historial no se podía consultar.
    const tx = await this.$getRawTransaction(txId, false, false);
    if (vout < 0 || vout >= tx.vout.length) {
      return null;
    }
    const txOut = await this.bitcoindClient.getTxOut(txId, vout);
    if (txOut !== null) {
      return { spent: false };
    }
    const fromHeight = tx.status?.block_height || 0;
    const history = (await this.$getScriptHashHistory(tx.vout[vout].scriptpubkey))
      .filter((h) => h.tx_hash !== txId && (h.height <= 0 || h.height >= fromHeight))
      .sort((a, b) => (a.height <= 0 ? 1e9 : a.height) - (b.height <= 0 ? 1e9 : b.height))
      .slice(0, 500);
    for (const h of history) {
      const cand = await this.$getRawTransaction(h.tx_hash, false, false);
      const vin = cand.vin.findIndex((i) => i.txid === txId && i.vout === vout);
      if (vin >= 0) {
        return { spent: true, txid: cand.txid, vin, status: cand.status };
      }
    }
    // Gastada según el nodo pero sin gastador localizable (no debería pasar).
    return { spent: true };
  }

  private $getScriptHashBalance(scriptHash: string): Promise<IElectrumApi.ScriptHashBalance> {
    return this.electrumClient.blockchainScripthash_getBalance(this.encodeScriptHash(scriptHash));
  }

  private $getScriptHashHistory(scriptHash: string): Promise<IElectrumApi.ScriptHashHistory[]> {
    const fromCache = memoryCache.get<IElectrumApi.ScriptHashHistory[]>('Scripthash_getHistory', scriptHash);
    if (fromCache) {
      return Promise.resolve(fromCache);
    }
    return this.electrumClient.blockchainScripthash_getHistory(this.encodeScriptHash(scriptHash))
      .then((history) => {
        memoryCache.set('Scripthash_getHistory', scriptHash, history, 2);
        return history;
      });
  }

  /**
   * Cuántas salidas sin gastar tiene el script, confirmadas y en el mempool. Electrum no da
   * recuentos de salidas, y con 0 la web no pedía nunca las UTXOs (ni pintaba las burbujas);
   * se cuentan con listunspent y se sirven como funded_txo_count (spent 0), que es lo único
   * que la web usa: utxos = funded - spent.
   */
  private async $countUtxos(scripthash: string): Promise<{ confirmed: number, unconfirmed: number }> {
    let counts = memoryCache.get<{ confirmed: number, unconfirmed: number }>('Scripthash_utxoCount', scripthash);
    if (!counts) {
      const utxos: IElectrumApi.ScriptHashUtxos[] = await this.electrumClient.blockchainScripthash_listunspent(scripthash) || [];
      const unconfirmed = utxos.filter((u) => !(u.height > 0)).length;
      counts = { confirmed: utxos.length - unconfirmed, unconfirmed };
      memoryCache.set('Scripthash_utxoCount', scripthash, counts, 2);
    }
    return counts;
  }

  /** @asyncUnsafe */
  async $getAddressTransactionSummary(address: string): Promise<IEsploraApi.AddressTxSummary[]> {
    const addressInfo = await this.bitcoindClient.validateAddress(address);
    if (!addressInfo || !addressInfo.isvalid) {
      throw new Error('Invalid Bitcoin address');
    }
    return this.$getScriptHashTransactionSummary(this.encodeScriptHash(addressInfo.scriptPubKey), addressInfo.scriptPubKey);
  }

  /**
   * `/txs/summary` de Esplora sobre Electrum: cuánto cambió el saldo del script en cada
   * transacción confirmada, de la más nueva a la más vieja, como mucho las SUMMARY_MAX_TXS
   * más recientes (Esplora corta igual). Cada tx del historial se lee una vez del nodo (sin
   * prevouts): lo que entra son sus salidas a este script; lo que sale, las entradas que gastan
   * una salida de este script, cuyo valor está en otra tx del mismo historial. Si esa tx queda
   * fuera de la ventana se lee aparte. Las confirmadas no cambian: el resultado por tx se
   * guarda (summaryCache), así que una dirección solo cuesta la primera vez y luego lo nuevo.
   * Una sola consulta a la vez por script (summaryInflight).
   */
  async $getScriptHashTransactionSummary(scripthash: string, scriptPubKey?: string): Promise<IEsploraApi.AddressTxSummary[]> {
    const key = scripthash + (scriptPubKey ? '' : ':sh');
    const running = this.summaryInflight.get(key);
    if (running) {
      return running;
    }
    // Tope global: como mucho SUMMARY_MAX_RUNNING en marcha y SUMMARY_MAX_QUEUED esperando; más,
    // error (la ruta da 500 y la web enseña "no se pudo cargar"). Así muchas direcciones enormes
    // a la vez no pueden tener el nodo ocupado con getrawtransaction.
    if (this.summaryInflight.size >= BitcoindElectrsApi.SUMMARY_MAX_RUNNING + BitcoindElectrsApi.SUMMARY_MAX_QUEUED) {
      throw new Error('summary busy');
    }
    const job = this.$summarySlot(() => this.$buildSummary(scripthash, scriptPubKey)).finally(() => this.summaryInflight.delete(key));
    this.summaryInflight.set(key, job);
    return job;
  }

  private static readonly SUMMARY_MAX_TXS = 5000;
  private static readonly SUMMARY_CACHE_MAX = 500000;
  private static readonly SUMMARY_MAX_RUNNING = 2;
  private static readonly SUMMARY_MAX_RPC = 25000;
  private static readonly SUMMARY_MAX_QUEUED = 8;
  private summaryRunning = 0;
  private summaryWaiting: (() => void)[] = [];
  private summaryInflight = new Map<string, Promise<IEsploraApi.AddressTxSummary[]>>();

  private async $summarySlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.summaryRunning >= BitcoindElectrsApi.SUMMARY_MAX_RUNNING) {
      await new Promise<void>((resolve) => this.summaryWaiting.push(resolve));
    }
    this.summaryRunning++;
    try {
      return await fn();
    } finally {
      this.summaryRunning--;
      const next = this.summaryWaiting.shift();
      if (next) {
        next();
      }
    }
  }
  private summaryCache = new Map<string, { value: number, time: number }>();

  private async $buildSummary(scripthash: string, scriptPubKey?: string): Promise<IEsploraApi.AddressTxSummary[]> {
    let history = memoryCache.get<IElectrumApi.ScriptHashHistory[]>('Scripthash_getHistory', scripthash);
    if (!history) {
      history = await this.electrumClient.blockchainScripthash_getHistory(scripthash) as IElectrumApi.ScriptHashHistory[];
      memoryCache.set('Scripthash_getHistory', scripthash, history, 2);
    }
    const confirmed = (history || []).filter((h) => h.height > 0);
    confirmed.sort((a, b) => b.height - a.height);
    const window = confirmed.slice(0, BitcoindElectrsApi.SUMMARY_MAX_TXS);
    const inHistory = new Set(confirmed.map((h) => h.tx_hash));

    // Lo que falta en caché: se leen las tx y se sacan las salidas del script
    const missing = window.filter((h) => !this.summaryCache.has(scripthash + h.tx_hash));
    if (missing.length) {
      const txs = new Map<string, any>();
      let calls = 0;
      const getTx = async (txid: string): Promise<any> => {
        let tx = txs.get(txid);
        if (!tx) {
          // tope de lecturas al nodo por consulta: una dirección con consolidaciones enormes no
          // puede tener ocupado el nodo horas (lo ya calculado queda en caché para la próxima)
          if (++calls > BitcoindElectrsApi.SUMMARY_MAX_RPC) {
            throw new Error('summary too large');
          }
          tx = await this.$getRawTransaction(txid, true, false);
          // Solo lo que hace falta: script y valor de cada salida, y qué gasta cada entrada
          tx = {
            time: tx.blocktime || tx.time || 0,
            vout: tx.vout.map((o) => ({ s: o.scriptPubKey?.hex, v: o.value })),
            vin: tx.vin.filter((i) => i.txid).map((i) => ({ t: i.txid, n: i.vout })),
          };
        }
        txs.set(txid, tx);
        return tx;
      };
      const script = scriptPubKey || null;
      const isMine = (o: { s: string }): boolean => {
        // Sin el script (ruta por scripthash) se reconoce por su hash
        if (script) {
          return o.s === script;
        }
        return this.encodeScriptHash(o.s) === scripthash;
      };
      for (const h of missing) {
        const tx = await getTx(h.tx_hash);
        let value = 0;
        for (const o of tx.vout) {
          if (isMine(o)) {
            value += o.v;
          }
        }
        for (const i of tx.vin) {
          if (!inHistory.has(i.t)) {
            continue; // no gasta nada de este script
          }
          const prev = await getTx(i.t);
          const o = prev.vout[i.n];
          if (o && isMine(o)) {
            value -= o.v;
          }
        }
        if (this.summaryCache.size >= BitcoindElectrsApi.SUMMARY_CACHE_MAX) {
          // Se olvida lo más viejo (orden de inserción del Map)
          const drop = this.summaryCache.size - BitcoindElectrsApi.SUMMARY_CACHE_MAX + 1;
          const it = this.summaryCache.keys();
          for (let k = 0; k < drop; k++) {
            this.summaryCache.delete(it.next().value as string);
          }
        }
        this.summaryCache.set(scripthash + h.tx_hash, { value, time: tx.time });
      }
    }

    return window.map((h) => {
      const c = this.summaryCache.get(scripthash + h.tx_hash);
      return { txid: h.tx_hash, height: h.height, value: c?.value ?? 0, time: c?.time ?? 0 };
    });
  }

  private encodeScriptHash(scriptPubKey: string): string {
    const addrScripthash = crypto.enc.Hex.stringify(crypto.SHA256(crypto.enc.Hex.parse(scriptPubKey)));
    return addrScripthash!.match(/.{2}/g)!.reverse().join('');
  }

}

export default BitcoindElectrsApi;
