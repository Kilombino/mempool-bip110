import { Application, Request, Response } from 'express';
import axios from 'axios';
import * as bitcoinjs from 'bitcoinjs-lib';
import config from '../../config';
import websocketHandler from '../websocket-handler';
import mempool from '../mempool';
import feeApi from '../fee-api';
import mempoolBlocks from '../mempool-blocks';
import bitcoinApi from './bitcoin-api-factory';
import { Common } from '../common';
import backendInfo from '../backend-info';
import transactionUtils from '../transaction-utils';
import { IEsploraApi } from './esplora-api.interface';
import loadingIndicators from '../loading-indicators';
import { CpfpInfo, TransactionExtended } from '../../mempool.interfaces';
import logger from '../../logger';
import blocks from '../blocks';
import bitcoinClient from './bitcoin-client';
import difficultyAdjustment from '../difficulty-adjustment';
import transactionRepository from '../../repositories/TransactionRepository';
import rbfCache from '../rbf-cache';
import { calculateMempoolTxCpfp } from '../cpfp';
import { handleError } from '../../utils/api';
import poolsUpdater from '../../tasks/pools-updater';
import chainTips from '../chain-tips';
import blake2bWidget from '../blake2b-widget';
import spamchain from '../spamchain';

const TXID_REGEX = /^[a-f0-9]{64}$/i;
const BLOCK_HASH_REGEX = /^[a-f0-9]{64}$/i;
const ADDRESS_REGEX = /^[a-z0-9]{2,120}$/i;
const SCRIPT_HASH_REGEX = /^([a-f0-9]{2})+$/i;
const MAX_TRANSACTION_TIMES = 100;

class BitcoinRoutes {
  private bitnodesCache: {
    data: any;
    lastUpdated: number;
  } | null = null;
  private readonly BITNODES_CACHE_DURATION = 120 * 60 * 1000;

  private oceanCache: {
    data: any;
    lastUpdated: number;
  } | null = null;
  private readonly OCEAN_CACHE_DURATION = 60 * 60 * 1000;

  private peersVersionCache: {
    data: any;
    lastUpdated: number;
  } | null = null;
  private readonly PEERS_VERSION_CACHE_DURATION = 60 * 1000;

  private chainSizeCache: {
    data: any;
    lastUpdated: number;
  } | null = null;
  private readonly CHAIN_SIZE_CACHE_DURATION = 60 * 1000;

  public initRoutes(app: Application) {
    app
      .get(config.MEMPOOL.API_URL_PREFIX + 'transaction-times', this.getTransactionTimes)
      .get(config.MEMPOOL.API_URL_PREFIX + 'cpfp/:txId', this.$getCpfpInfo)
      .get(config.MEMPOOL.API_URL_PREFIX + 'difficulty-adjustment', this.getDifficultyChange)
      .get(config.MEMPOOL.API_URL_PREFIX + 'fees/recommended', this.getRecommendedFees)
      .get(config.MEMPOOL.API_URL_PREFIX + 'fees/precise', this.getPreciseRecommendedFees)
      .get(config.MEMPOOL.API_URL_PREFIX + 'fee-estimates', this.getPreciseRecommendedFeesEsploraTransformed)
      .get(config.MEMPOOL.API_URL_PREFIX + 'fees/mempool-blocks', this.getMempoolBlocks)
      .get(config.MEMPOOL.API_URL_PREFIX + 'backend-info', this.getBackendInfo)
      .get(config.MEMPOOL.API_URL_PREFIX + 'init-data', this.getInitData)
      .get(config.MEMPOOL.API_URL_PREFIX + 'validate-address/:address', this.validateAddress)
      .get(config.MEMPOOL.API_URL_PREFIX + 'bitnodes/knots-stats', this.getBitnodesKnotsStats.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'ocean/hashrate-stats', this.getOceanHashrateStats.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/peers-by-version', this.getBlake2bPeersByVersion.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/chain-size', this.getBlake2bChainSize.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/widget', this.getBlake2bWidget.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/scarcity', this.getBlake2bScarcity.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/spamchain/tx/:txId', this.getBlake2bSpamchainTx.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blake2b/relay-policy', this.getBlake2bRelayPolicy)
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/blake2b-header', this.getBlake2bBlockHeader.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/rbf', this.getRbfHistory)
      .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/cached', this.getCachedTx)
      .get(config.MEMPOOL.API_URL_PREFIX + 'replacements', this.getRbfReplacements)
      .get(config.MEMPOOL.API_URL_PREFIX + 'fullrbf/replacements', this.getFullRbfReplacements)
      .post(config.MEMPOOL.API_URL_PREFIX + 'tx/push', this.$postTransactionForm)
      .get(config.MEMPOOL.API_URL_PREFIX + 'blocks', this.getBlocks.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blocks/:height', this.getBlocks.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash', this.getBlock)
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/summary', this.getStrippedBlockTransactions)
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/tx/:txid/summary', this.getStrippedBlockTransaction)
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/audit-summary', this.getBlockAuditSummary)
      .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/tx/:txid/audit', this.$getBlockTxAuditSummary)
      .get(config.MEMPOOL.API_URL_PREFIX + 'blocks/tip/height', this.getBlockTipHeight)
      .post(config.MEMPOOL.API_URL_PREFIX + 'psbt/addparents', this.postPsbtCompletion)
      .get(config.MEMPOOL.API_URL_PREFIX + 'blocks-bulk/:from', this.getBlocksByBulk.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'blocks-bulk/:from/:to', this.getBlocksByBulk.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'chain-tips', this.getChainTips.bind(this))
      .get(config.MEMPOOL.API_URL_PREFIX + 'stale-tips', this.getStaleTips.bind(this))
      .post(config.MEMPOOL.API_URL_PREFIX + 'prevouts', this.$getPrevouts)
      .post(config.MEMPOOL.API_URL_PREFIX + 'cpfp', this.getCpfpLocalTxs)
      // Temporarily add txs/package endpoint for all backends until esplora supports it
      .post(config.MEMPOOL.API_URL_PREFIX + 'txs/package', this.$submitPackage)
      // Internal routes
      .get(config.MEMPOOL.API_URL_PREFIX + 'internal/blocks/definition/list', this.getBlockDefinitionHashes)
      .get(config.MEMPOOL.API_URL_PREFIX + 'internal/blocks/definition/current', this.getCurrentBlockDefinitionHash)
      .get(config.MEMPOOL.API_URL_PREFIX + 'internal/blocks/:definitionHash', this.getBlocksByDefinitionHash)
      ;

      if (config.MEMPOOL.BACKEND !== 'esplora') {
        app
          .get(config.MEMPOOL.API_URL_PREFIX + 'mempool', this.getMempool)
          .get(config.MEMPOOL.API_URL_PREFIX + 'mempool/txids', this.getMempoolTxIds)
          .get(config.MEMPOOL.API_URL_PREFIX + 'mempool/recent', this.getRecentMempoolTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId', this.getTransaction)
          .post(config.MEMPOOL.API_URL_PREFIX + 'tx', this.$postTransaction)
          .post(config.MEMPOOL.API_URL_PREFIX + 'txs/test', this.$testTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/hex', this.getRawTransaction)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/status', this.getTransactionStatus)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/outspends', this.getTransactionOutspends)
          // Rutas Esplora que faltaban. Las usa el wallet Ark de Paperclip (bark) cuando
          // se conecta por Esplora en vez de por RPC a un nodo, que es lo que permite
          // llevar Ark a un móvil (Kilombino wallet). Siguen el formato de Blockstream.
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/raw', this.getRawTransactionBinary)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/outspend/:vout', this.getTransactionOutspend)
          .get(config.MEMPOOL.API_URL_PREFIX + 'scripthash/:scripthash/txs/chain/:lastSeen', this.getScriptHashTransactionsChain.bind(this))
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/status', this.getBlockStatus)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/txid/:index', this.getBlockTxidAt)
          .get(config.MEMPOOL.API_URL_PREFIX + 'tx/:txId/merkle-proof', this.getTransactionMerkleProof)
          .get(config.MEMPOOL.API_URL_PREFIX + 'txs/outspends', this.$getBatchedOutspends)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/header', this.getBlockHeader)
          .get(config.MEMPOOL.API_URL_PREFIX + 'blocks/tip/hash', this.getBlockTipHash)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/raw', this.getRawBlock)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/txids', this.getTxIdsForBlock)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/txs', this.getBlockTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block/:hash/txs/:index', this.getBlockTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'block-height/:height', this.getBlockHeight)
          .get(config.MEMPOOL.API_URL_PREFIX + 'address/:address', this.getAddress)
          .get(config.MEMPOOL.API_URL_PREFIX + 'address/:address/txs', this.getAddressTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'address/:address/txs/summary', this.getAddressTransactionSummary)
          .get(config.MEMPOOL.API_URL_PREFIX + 'address/:address/utxo', this.getAddressUtxo)
          .get(config.MEMPOOL.API_URL_PREFIX + 'scripthash/:scripthash', this.getScriptHash)
          .get(config.MEMPOOL.API_URL_PREFIX + 'scripthash/:scripthash/txs', this.getScriptHashTransactions)
          .get(config.MEMPOOL.API_URL_PREFIX + 'scripthash/:scripthash/txs/summary', this.getScriptHashTransactionSummary)
          .get(config.MEMPOOL.API_URL_PREFIX + 'scripthash/:scripthash/utxo', this.getScriptHashUtxo)
          .get(config.MEMPOOL.API_URL_PREFIX + 'address-prefix/:prefix', this.getAddressPrefix)
          ;
      }
  }


  private getInitData(req: Request, res: Response) {
    try {
      const result = websocketHandler.getSerializedInitData();
      res.set('Content-Type', 'application/json');
      res.send(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get init data');
    }
  }

  private getRecommendedFees(req: Request, res: Response) {
    if (!mempool.isInSync()) {
      res.statusCode = 503;
      res.send('Service Unavailable');
      return;
    }
    const result = feeApi.getRecommendedFee();
    res.json(result);
  }

  private getPreciseRecommendedFees(req: Request, res: Response) {
    if (!mempool.isInSync()) {
      res.statusCode = 503;
      res.send('Service Unavailable');
      return;
    }
    const result = feeApi.getPreciseRecommendedFee();
    res.json(result);
  }

  private getPreciseRecommendedFeesEsploraTransformed(req: Request, res: Response) {
    if (!mempool.isInSync()) {
      res.statusCode = 503;
      res.send('Service Unavailable');
      return;
    }
    const precise = feeApi.getPreciseRecommendedFee();
    // Suelo de 1 sat/vB. El nodo retransmite desde 0,1 sat/vB, así que las estimaciones
    // "precisas" bajan de 1 cuando el mempool está vacío; pero la mayoría de mineros usan el
    // blockmintxfee por defecto (1 sat/vB) y no incluyen nada por debajo. Un wallet que se
    // fiaba de esta ruta (el Ark de Paperclip, 1 oct 2026) emitió a 0,51 sat/vB y su
    // transacción se quedó atascada con bloques casi vacíos hasta hacerle CPFP.
    const floor = (v: number): number => Math.max(1, v);
    const result = {
      fastestFee: floor(precise.fastestFee),
      halfHourFee: floor(precise.halfHourFee),
      hourFee: floor(precise.hourFee),
      economyFee: floor(precise.economyFee),
      minimumFee: floor(precise.minimumFee),
    };

    // Sin la clave 'warning' que mete upstream: en Esplora este objeto es SOLO {objetivo: tasa}
    // y los clientes (esplora-client, el wallet Ark) lo leen como mapa número→número; una
    // clave de texto hacía fallar la lectura entera y caían a una comisión por defecto.
    // El aviso de que la ruta está obsoleta va ahora en una cabecera.
    res.setHeader('Warning', '299 - "Deprecated: use /api/v1/fees/precise"');
    res.json({
      '1': result.fastestFee,
      '2': result.fastestFee,
      '3': result.halfHourFee,
      '4': result.halfHourFee,
      '5': result.halfHourFee,
      '6': result.hourFee,
      '7': result.hourFee,
      '8': result.hourFee,
      '9': result.hourFee,
      '10': result.hourFee,
      '11': result.hourFee,
      '12': result.hourFee,
      '13': result.hourFee,
      '14': result.hourFee,
      '15': result.hourFee,
      '16': result.hourFee,
      '17': result.hourFee,
      '18': result.hourFee,
      '19': result.hourFee,
      '20': result.hourFee,
      '21': result.hourFee,
      '22': result.hourFee,
      '23': result.hourFee,
      '24': result.hourFee,
      '25': result.hourFee,
      '144': result.economyFee,
      '504': result.economyFee,
      '1008': result.minimumFee,
    });
  }

  private getMempoolBlocks(req: Request, res: Response) {
    try {
      const result = mempoolBlocks.getMempoolBlocks();
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get mempool blocks');
    }
  }

  private getTransactionTimes(req: Request, res: Response) {
    if (!req.query.txId || typeof req.query.txId !== 'object') {
      handleError(req, res, 400, 'invalid txId format');
      return;
    }

    const requestedTxIds = Object.values(req.query.txId);
    if (requestedTxIds.length > MAX_TRANSACTION_TIMES) {
      handleError(req, res, 400, 'Too many txids requested');
      return;
    }

    const txIds: string[] = [];
    for (const txid of requestedTxIds) {
      if (typeof txid === 'string' && TXID_REGEX.test(txid)) {
        txIds.push(txid);
      }
    }

    const times = mempool.getFirstSeenForTransactions(txIds);
    res.json(times);
  }

  private async $getBatchedOutspends(req: Request, res: Response): Promise<IEsploraApi.Outspend[][] | void> {
    const txids_csv = req.query.txids;
    if (!txids_csv || typeof txids_csv !== 'string') {
      handleError(req, res, 400, 'Invalid txids format');
      return;
    }
    const txids = txids_csv.split(',');
    if (txids.length > 50) {
      handleError(req, res, 400, 'Too many txids requested');
      return;
    }
    if (txids.some((txid) => !TXID_REGEX.test(txid))) {
      handleError(req, res, 400, 'Invalid txids format');
      return;
    }

    try {
      const batchedOutspends = await bitcoinApi.$getBatchedOutspends(txids);
      res.json(batchedOutspends);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get batched outspends');
    }
  }

  private async $getCpfpInfo(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }

    const tx = mempool.getMempool()[req.params.txId];
    if (tx) {
      if (tx?.cpfpChecked) {
        const response: CpfpInfo & { acceleratedBy?: number[], acceleratedAt?: number, feeDelta?: number } = {
          ancestors: tx.ancestors || [],
          bestDescendant: tx.bestDescendant || null,
          descendants: tx.descendants,
          effectiveFeePerVsize: tx.effectiveFeePerVsize,
          sigops: tx.sigops,
          fee: tx.fee,
          adjustedVsize: tx.adjustedVsize,
          acceleration: tx.acceleration,
          acceleratedBy: tx.acceleratedBy || undefined,
          acceleratedAt: tx.acceleratedAt || undefined,
          feeDelta: tx.feeDelta || undefined,
        };
        if (config.MEMPOOL.CLUSTER_MEMPOOL && tx.clusterId != null) {
          const cluster = mempool.clusterMempool?.getClusterForApi(req.params.txId);
          if (cluster) {
            response.cluster = cluster;
          }
        }
        res.json(response);
        return;
      }

      const cpfpInfo = calculateMempoolTxCpfp(tx, mempool.getMempool());

      res.json(cpfpInfo);
      return;
    } else {
      let cpfpInfo;
      if (config.DATABASE.ENABLED) {
        try {
          cpfpInfo = await transactionRepository.$getCpfpInfo(req.params.txId);
        } catch (e) {
          handleError(req, res, 500, 'Failed to get CPFP info');
          return;
        }
      }
      if (cpfpInfo) {
        res.json(cpfpInfo);
        return;
      } else {
        res.json({
          ancestors: []
        });
        return;
      }
    }
  }

  private getBackendInfo(req: Request, res: Response) {
    res.json(backendInfo.getBackendInfo());
  }

  // Campos de cabecera propios del hardfork BLAKE2b (header v2): extranonce, nonce2/3,
  // flags, y sobre todo la clave XOR anti-block-withholding (oblivious shares de Rosenfeld).
  // Se leen en vivo del nodo (getblock verbosity 1) para NO requerir columnas nuevas en la DB
  // y valer igual para bloques históricos. Hoy la clave XOR va a cero en toda la red porque
  // el mecanismo está definido pero aún sin activar (minado solo no lo usa).
  private async getBlake2bBlockHeader(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const b: any = await bitcoinClient.getBlock(req.params.hash, 1);
      res.json({
        header_version: b.header_version ?? null,
        nonce2: b.nonce2 ?? null,
        nonce3: b.nonce3 ?? null,
        extranonce: b.extranonce ?? null,
        time_offset: b.time_offset ?? null,
        header_flags: b.header_flags ?? null,
        xor_key_mask_clear_bits: b.xor_key_mask_clear_bits ?? null,
        xor_key: b.xor_key ?? null,
        mm_rhs: b.mm_rhs ?? null,
      });
    } catch (e) {
      handleError(req, res, 500, 'Failed to get BLAKE2b block header fields');
    }
  }

  // Peers choose their own subver, and the node lets almost any printable character through
  // (including < > " ' &). Keep only what real user agents use, so it is safe to show anywhere.
  private static cleanSubver(raw: unknown): string {
    return String(raw || '').replace(/[^A-Za-z0-9 .,;:_\-\/()@?+]/g, '').slice(0, 120);
  }

  // Etiqueta corta y humana de una subversion (user agent): "Knots 20260508 rc5",
  // "Core 29.1.0", etc. Usada para peers y para nuestro propio nodo.
  private blake2bVersionLabel(rawSubver: string): string {
    const subver: string = BitcoinRoutes.cleanSubver(rawSubver).replace(/\//g, '');
    const knots = /knots/i.test(subver);
    const core = subver.match(/Satoshi:([0-9]+\.[0-9]+\.[0-9]+)/i); // 29.4.1, 29.4.2, …
    const rc = subver.match(/(202[0-9]{5})(rc[0-9]+)?/i);           // 20260508 (+ optional rc)
    if (knots) {
      // The BLAKE2b release is the Knots core version (29.4.1, 29.4.2, …) plus its rc. The
      // 20260508 date is constant across the series, so we drop it — but we MUST keep the core
      // version, or 29.4.1-final and 29.4.2-rcN collapse into one label and "latest" lies.
      if (core) return 'Knots ' + core[1] + (rc && rc[2] ? ' ' + rc[2] : '');
      if (rc) return 'Knots ' + rc[1] + (rc[2] ? ' ' + rc[2] : '');
      return 'Knots';
    }
    if (core) return 'Core ' + core[1];
    return subver || 'unknown';
  }

  // Rank a version label so the newest sorts highest: by core version (major.minor.build), then
  // rc number, with a final (no rc) release ranking above any rc of the same version. Non-Knots or
  // unversioned labels rank below every real release, so they can never be picked as "latest".
  private blake2bVersionRank(label: string): number {
    if (!/^Knots/i.test(label)) return -1;
    const v = label.match(/([0-9]+)\.([0-9]+)\.([0-9]+)/);
    if (!v) return -1;
    const rc = label.match(/rc([0-9]+)/i);
    const maj = parseInt(v[1], 10), min = parseInt(v[2], 10), bld = parseInt(v[3], 10);
    const rcNum = rc ? parseInt(rc[1], 10) : 100000; // no rc = final = newest of its version
    return ((maj * 1000 + min) * 1000 + bld) * 1000000 + rcNum;
  }

  // Alias legibles para nodos públicos conocidos que no anuncian nick propio.
  // Ampliar según se identifiquen más (clave = IP, sin puerto).
  private static readonly KNOWN_ALIASES: Record<string, string> = {
    '82.67.102.15': 'mempool.guide',
  };

  private async getBlake2bPeersByVersion(req: Request, res: Response) {
    try {
      const now = Date.now();
      if (this.peersVersionCache &&
          this.peersVersionCache.lastUpdated &&
          (now - this.peersVersionCache.lastUpdated) < this.PEERS_VERSION_CACHE_DURATION) {
        res.json(this.peersVersionCache.data);
        return;
      }

      const peers: any[] = await bitcoinClient.getPeerInfo();

      // Group connected peers by their advertised subver (user agent). We collapse a
      // full UA like "/Satoshi:29.4.1(Knots20260508rc4)/" or "/Knots:20260508rc4/" to a
      // short, human label focused on the BLAKE2b release (rc4, rc3, …).
      const counts: Record<string, { count: number; inbound: number; outbound: number }> = {};
      // Network type breakdown (from getpeerinfo `network`): ipv4 / ipv6 / onion / i2p / cjdns
      const netCounts: Record<string, number> = {};
      // Custom node labels advertised in the subver comment, e.g. "/Satoshi:29.4.1(Iowa Mining Node 1)/Knots.../"
      const labels: { label: string; version: string }[] = [];
      let total = 0;
      for (const p of peers) {
        const rawSubver: string = BitcoinRoutes.cleanSubver(p.subver);
        const label = this.blake2bVersionLabel(rawSubver);
        if (!counts[label]) counts[label] = { count: 0, inbound: 0, outbound: 0 };
        counts[label].count++;
        if (p.inbound) counts[label].inbound++; else counts[label].outbound++;

        // Network type
        const net = (p.network || 'unknown').toLowerCase();
        netCounts[net] = (netCounts[net] || 0) + 1;

        // Custom nick: primero el comentario entre paréntesis del subver, si lo hay;
        // si no, un alias conocido por IP (nodos públicos como mempool.guide).
        const nick = rawSubver.match(/\(([^)]+)\)/);
        const addr: string = p.addr || '';
        const ip = addr.replace(/^\[/, '').split(']')[0].split(':')[0];
        if (nick && nick[1].trim().length > 1 && !/^Knots/i.test(nick[1])) {
          labels.push({ label: nick[1].trim(), version: label });
        } else {
          const alias = BitcoinRoutes.KNOWN_ALIASES[ip] || (addr.includes('.onion') ? '' : '');
          if (alias) {
            labels.push({ label: alias, version: label });
          }
        }
        total++;
      }

      const versions = Object.entries(counts)
        .map(([version, v]) => ({ version, count: v.count, inbound: v.inbound, outbound: v.outbound }))
        .sort((a, b) => b.count - a.count);

      const networks = Object.entries(netCounts)
        .map(([network, count]) => ({ network, count }))
        .sort((a, b) => b.count - a.count);

      // Nuestra propia version (para marcar "latest" = la del nodo, no la mas comun)
      let ourVersion = '';
      let ourVersionTag = '';
      try {
        const netinfo: any = await bitcoinClient.getNetworkInfo();
        ourVersion = this.blake2bVersionLabel(netinfo?.subversion || '');
        const t = (netinfo?.subversion || '').match(/(rc[0-9]+)/i);
        ourVersionTag = t ? t[1] : ourVersion;
      } catch (e) { /* si falla, ourVersion queda vacio y el front cae al mas comun */ }

      // "Latest" is the newest version actually present on the network — the highest-ranked of
      // the versions seen — NOT our own node's version, which may lag behind the network.
      let latestVersion = '';
      let latestRank = -1;
      for (const v of versions) {
        const r = this.blake2bVersionRank(v.version);
        if (r > latestRank) { latestRank = r; latestVersion = v.version; }
      }
      const latestVersionTag = latestVersion.replace(/^Knots\s*/i, '') || latestVersion;

      const result = { total, versions, networks, labels, ourVersion, ourVersionTag, latestVersion, latestVersionTag, updatedAt: now };
      this.peersVersionCache = { data: result, lastUpdated: now };
      res.json(result);
    } catch (error) {
      logger.err(`Error fetching BLAKE2b peers by version: ${error}`);
      if (this.peersVersionCache && this.peersVersionCache.data) {
        res.json(this.peersVersionCache.data);
        return;
      }
      res.status(500).json({ total: 0, versions: [], error: 'unavailable' });
    }
  }

  /**
   * Lo que pesa la cadena Bitcoin-Blake2b en disco, tal como lo cuenta el propio nodo
   * (`size_on_disk` de getblockchaininfo), en el estilo de learnmeabitcoin.com/technical/blockchain/.
   * OJO: es el tamaño de ESTE nodo; varía un poco entre nodos según los bloques huérfanos
   * que cada uno haya guardado. Cacheado 60s porque el frontend lo pide cada minuto.
   */
  /**
   * Política de retransmisión del nodo que difunde las transacciones de este mempool, tal
   * cual la da getmempoolinfo (BTC/kvB). El wallet Ark de Paperclip la exige antes de abrir
   * posiciones nuevas: sus transacciones de anclaje pagan comisiones muy bajas y solo las
   * acepta un nodo con minrelaytxfee/mempoolminfee ≤ 0,00001 y dustrelayfee ≤ 0,00003.
   * Por RPC lo pregunta al nodo; por Esplora (el móvil) lo pregunta aquí.
   */
  private getBlake2bRelayPolicy(req: Request, res: Response) {
    const info: any = mempool.getMempoolInfo();
    const pick = (k: string): number | null => (typeof info?.[k] === 'number' ? info[k] : null);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({
      minrelaytxfee: pick('minrelaytxfee'),
      mempoolminfee: pick('mempoolminfee'),
      dustrelayfee: pick('dustrelayfee'),
      incrementalrelayfee: pick('incrementalrelayfee'),
    });
  }

  /** Whether this transaction is also on the Spamchain, and which outputs it spent there. Ver api/spamchain.ts. */
  private async getBlake2bSpamchainTx(req: Request, res: Response) {
    if (!/^[a-fA-F0-9]{64}$/.test(req.params.txId)) {
      handleError(req, res, 400, 'Invalid transaction ID');
      return;
    }
    if (!spamchain.enabled) {
      handleError(req, res, 404, 'Spamchain lookups are not configured');
      return;
    }
    try {
      const data = await spamchain.$get(req.params.txId.toLowerCase());
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.json(data);
    } catch (e) {
      handleError(req, res, 500, 'Failed to look up the transaction on the Spamchain');
    }
  }

  /** Datos del cabecero para el widget de Android. Ver api/blake2b-widget.ts. */
  private async getBlake2bScarcity(req: Request, res: Response) {
    try {
      const height = await bitcoinClient.getBlockCount();
      const s = blake2bWidget.scarcityAt(height);
      const splitCoins = blake2bWidget.splitCoins();
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (!s && !splitCoins) {
        res.status(503).send('No measurement yet');
        return;
      }
      res.json({ ...(s || {}), splitCoins });
    } catch (e) {
      handleError(req, res, 500, 'Failed to get scarcity: ' + (e instanceof Error ? e.message : e));
    }
  }

  private async getBlake2bWidget(req: Request, res: Response) {
    try {
      const data = await blake2bWidget.$get();
      // Cache-Control para que cualquier caché intermedia (o Cloudflare) pueda servirlo.
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.json(data);
    } catch (e) {
      handleError(req, res, 503, 'widget data unavailable');
    }
  }

  private async getBlake2bChainSize(req: Request, res: Response) {
    try {
      const now = Date.now();
      if (this.chainSizeCache &&
          this.chainSizeCache.lastUpdated &&
          (now - this.chainSizeCache.lastUpdated) < this.CHAIN_SIZE_CACHE_DURATION) {
        res.json(this.chainSizeCache.data);
        return;
      }

      const bci: any = await bitcoinClient.getBlockchainInfo();
      const sizeOnDisk = typeof bci?.size_on_disk === 'number' ? bci.size_on_disk : null;
      if (sizeOnDisk === null) {
        throw new Error('size_on_disk missing from getblockchaininfo');
      }

      const result = {
        sizeOnDisk,                          // bytes
        sizeGB: sizeOnDisk / 1e9,            // GB decimales, como learnmeabitcoin
        blocks: bci.blocks ?? null,
        pruned: bci.pruned === true,
        updatedAt: now,
      };
      this.chainSizeCache = { data: result, lastUpdated: now };
      res.json(result);
    } catch (error) {
      logger.err(`Error fetching BLAKE2b chain size: ${error}`);
      if (this.chainSizeCache && this.chainSizeCache.data) {
        res.json(this.chainSizeCache.data);
        return;
      }
      res.status(500).json({ error: 'unavailable' });
    }
  }

  private async getBitnodesKnotsStats(req: Request, res: Response) {
    try {
      const now = Date.now();
      if (this.bitnodesCache &&
          this.bitnodesCache.lastUpdated &&
          (now - this.bitnodesCache.lastUpdated) < this.BITNODES_CACHE_DURATION) {
        logger.debug('Serving Bitcoin Knots nodes stats from cache');
        res.json(this.bitnodesCache.data);
        return;
      }

      logger.debug('Fetching fresh Bitcoin Knots nodes stats from Luke Dashjr seeds.txt (includes Tor)');
      const response = await axios.get('https://luke.dashjr.org/programs/bitcoin/files/charts/data/seeds.txt', {
        timeout: 30000,
        headers: {
          'User-Agent': 'Mempool.space/1.0'
        },
        responseType: 'text'
      });

      const lines: string[] = (response.data as string).split('\n');
      let totalBitcoinNodes = 0;
      let totalKnotsNodes = 0;
      let bipcount = 0;
      let ipv4Nodes = 0;
      let ipv6Nodes = 0;
      let torNodes = 0;

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#') || trimmed === '...') continue;

        // Process user agent when found (quoted string starting with /)
        const uaMatch = trimmed.match(/"(\/[^"]*)"/);
        if (uaMatch) {
          totalBitcoinNodes++;
          const ua = uaMatch[1].toLowerCase();
          if (ua.includes('bip110')) bipcount++;
          if (ua.includes('20260508')) bipcount++;
          if (ua.includes('knots')) {
            totalKnotsNodes++;
            // Detect network type: Tor (.onion) → IPv6 (bracket/hex:colon) → IPv4 (default)
            const isTor = trimmed.includes('.onion');
            const isIPv6 = !isTor && (trimmed.startsWith('[') || /^[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,}/.test(trimmed));
            if (isTor) {
              torNodes++;
            } else if (isIPv6) {
              ipv6Nodes++;
            } else {
              ipv4Nodes++;
            }
          }
        }
      }

      // Network percentage and BIP110 count from uainfo.json (active nodes: listening + est_unreachable).
      // seeds.txt inflates the denominator with inactive historical nodes, so use uainfo for percentages.
      let uaiTotalNodes = 0;
      let uaiKnotsNodes = 0;
      let uaiBipCount = 0;
      try {
        const uaResponse = await axios.get('https://luke.dashjr.org/programs/bitcoin/files/charts/data/uainfo.json', {
          timeout: 15000,
          headers: { 'User-Agent': 'Mempool.space/1.0' }
        });
        for (const [ua, data] of Object.entries(uaResponse.data as Record<string, { listening?: number; est_unreachable?: number; services?: Record<string, number> }>)) {
          const active = (data.listening || 0) + (data.est_unreachable || 0);
          uaiTotalNodes += active;
          const ual = ua.toLowerCase();
          if (ual.includes('knots')) { uaiKnotsNodes += active; }
          // BIP110/RDTS signaling is advertised via service bit 27, not (only) the UA string.
          // Counting the UA substring "bip110" undercounts (~5%): the latest Knots signal RDTS
          // readiness via the service bit without putting "bip110" in their user agent (~12%).
          const rdtsFrac = (data.services && data.services['27']) || 0;
          uaiBipCount += active * rdtsFrac;
        }
      } catch (e) {
        logger.warn('Could not fetch uainfo.json for Knots/BIP110 percentages');
      }

      const effectiveBitcoinTotal = uaiTotalNodes > 0 ? uaiTotalNodes : totalBitcoinNodes;
      const effectiveKnotsTotal = uaiKnotsNodes > 0 ? uaiKnotsNodes : totalKnotsNodes;
      const knotsPercentageOfTotal = effectiveBitcoinTotal > 0 ? (effectiveKnotsTotal / effectiveBitcoinTotal) * 100 : 0;

      // BIP110 node signaling %: primary source is bitdis.org (independent crawler),
      // falling back to the Luke Dashjr service-bit-27 count if it is unreachable.
      // Only the % is shown in the UI, so we scale bitdis's ratio onto our node total.
      let bip110Fraction = uaiTotalNodes > 0 ? (uaiBipCount / uaiTotalNodes)
                                             : (effectiveBitcoinTotal > 0 ? bipcount / effectiveBitcoinTotal : 0);
      // Source coherence: the BIP110 % and the "enforcing RDTS" card must come from
      // the same census (uainfo.json service bit 27), otherwise the dashboard shows
      // two different numbers for the same thing. The bitdis.org crawler is kept
      // here but no longer overrides the ratio - flip this to true to go back to it.
      const USE_BITDIS_AS_BIP110_SOURCE = false;
      if (USE_BITDIS_AS_BIP110_SOURCE) {
        try {
          const bdResponse = await axios.get('https://bitdis.org/api/live-data', {
            timeout: 15000,
            headers: { 'User-Agent': 'Mempool.space/1.0' }
          });
          const widgets = (bdResponse.data && bdResponse.data.widgets) || [];
          const bipWidget = widgets.find((w: any) => w.id === 'bip110_nodes');
          const yes = bipWidget && (bipWidget.participants || []).find((p: any) => p.name === 'Yes');
          if (yes && yes.percentage !== undefined) {
            const pct = parseFloat(yes.percentage);
            if (!isNaN(pct) && pct > 0) { bip110Fraction = pct / 100; }
          }
        } catch (e) {
          logger.warn('Could not fetch bitdis.org BIP110 stats; using Luke Dashjr bit-27 fallback');
        }
      }
      const bipCountFinal = Math.round(bip110Fraction * effectiveBitcoinTotal);

      // Network split (IPv4/IPv6/Tor) only exists for reachable Knots (seeds.txt). Scale it
      // proportionally to the full active Knots census so the three sum exactly to the total
      // shown ("Total Knots Nodes"). Tor absorbs the rounding remainder.
      const knotsTotal = Math.round(effectiveKnotsTotal);
      const reachTotal = ipv4Nodes + ipv6Nodes + torNodes;
      const scale = reachTotal > 0 ? knotsTotal / reachTotal : 0;
      const ipv4Scaled = Math.round(ipv4Nodes * scale);
      const ipv6Scaled = Math.round(ipv6Nodes * scale);
      const torScaled = Math.max(0, knotsTotal - ipv4Scaled - ipv6Scaled);

      const result = {
        countries: [],
        totals: {
          totalNodes: knotsTotal,
          ipv4Nodes: ipv4Scaled,
          ipv6Nodes: ipv6Scaled,
          clearnetNodes: ipv4Scaled + ipv6Scaled,
          torNodes: torScaled,
          totalBitcoinNodes: effectiveBitcoinTotal,
          percentageOfTotal: knotsPercentageOfTotal,
          bipCount: bipCountFinal,
          // Knots nodes signalling RDTS/BIP110 via service bit 27 (count, from Luke Dashjr uainfo.json)
          rdtsCount: Math.round(uaiBipCount),
          // Total Knots over the full active census (uainfo) so it is always >= rdtsCount
          knotsActive: Math.round(effectiveKnotsTotal)
        }
      };

      this.bitnodesCache = {
        data: result,
        lastUpdated: now
      };

      logger.debug(`Cached Bitcoin Knots nodes stats: ${totalKnotsNodes} nodes (${knotsPercentageOfTotal.toFixed(2)}% of ${totalBitcoinNodes} total Bitcoin nodes)`);
      res.json(result);
    } catch (error) {
      logger.err(`Error fetching Bitnodes data: ${error}`);
      if (this.bitnodesCache && this.bitnodesCache.data) {
        logger.warn('Serving expired cached data due to API error');
        res.json(this.bitnodesCache.data);
        return;
      }
      handleError(req, res, 500, 'Failed to fetch Bitcoin Knots nodes statistics');
    }
  }

  private async getOceanHashrateStats(req: Request, res: Response) {
    try {
      // Check if we have cached data that's still valid
      const now = Date.now();
      if (this.oceanCache && 
          this.oceanCache.lastUpdated && 
          (now - this.oceanCache.lastUpdated) < this.OCEAN_CACHE_DURATION) {
        logger.debug('Serving Ocean hashrate stats from cache');
        res.json(this.oceanCache.data);
        return;
      }

      logger.debug('Fetching fresh Ocean hashrate stats from API');
      const response = await axios.get('https://api.ocean.xyz/v1/multitemplate_stats', {
        timeout: 10000,
        headers: {
          'User-Agent': 'Mempool.space/1.0'
        }
      });

      const oceanData = response.data;
      if (!oceanData || !oceanData.result || !Array.isArray(oceanData.result.share_tags)) {
        throw new Error('Invalid Ocean API response format');
      }

      const shareTags = oceanData.result.share_tags;
      const snapTs = oceanData.result.snap_ts;
      
      // Calculate total hashrate
      const totalShares = shareTags.reduce((sum: number, shares: number) => sum + shares, 0);
      
      // Indices 0 (Ocean), 2 (Core), 3 (OrdiRespector), 4 (Data-Free) are merged into one "Ocean" template
      const OCEAN_INDICES = new Set([0, 2, 3, 4]);
      const templateNames: { [key: number]: string } = {
        1: 'Datum',
        5: 'Unknown 1',
        6: 'Unknown 2',
        7: 'Unknown 3',
      };

      const mergedOceanShares = shareTags.reduce((sum: number, shares: number, index: number) =>
        OCEAN_INDICES.has(index) ? sum + shares : sum, 0);

      const otherTemplates = shareTags
        .map((shares: number, index: number) => ({ template: templateNames[index] || `Template ${index}`, shares, index }))
        .filter(item => !OCEAN_INDICES.has(item.index) && item.shares > 0)
        .map(item => ({
          template: item.template,
          shares: item.shares,
          percentage: totalShares > 0 ? (item.shares / totalShares) * 100 : 0,
        }));

      const result = [
        ...(mergedOceanShares > 0 ? [{
          template: 'Ocean',
          shares: mergedOceanShares,
          percentage: totalShares > 0 ? (mergedOceanShares / totalShares) * 100 : 0,
        }] : []),
        ...otherTemplates,
      ].sort((a, b) => b.shares - a.shares);

      const processedData = {
        templates: result,
        totalShares: totalShares,
        timestamp: snapTs,
        lastUpdated: now
      };

      // Update cache
      this.oceanCache = {
        data: processedData,
        lastUpdated: now
      };

      logger.debug(`Cached Ocean hashrate stats: ${totalShares} total shares across ${result.length} active templates`);
      res.json(processedData);
    } catch (error) {
      logger.err(`Error fetching Ocean data: ${error}`);
      
      // If we have cached data (even if expired), serve it as fallback
      if (this.oceanCache && this.oceanCache.data) {
        logger.warn('Serving expired Ocean cached data due to API error');
        res.json(this.oceanCache.data);
        return;
      }
      
      handleError(req, res, 500, 'Failed to fetch Ocean hashrate statistics');
    }
  }

  private async getTransaction(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const transaction = await transactionUtils.$getTransactionExtended(req.params.txId, true, false, false, true);
      if (!transaction.status?.confirmed && mempool.isBelowDisplayFeerate(transaction.txid)) {
        // In the node's mempool, but below MEMPOOL.MIN_DISPLAY_FEERATE: not in projected blocks
        res.json({ ...transaction, belowDisplayFeerate: true, minDisplayFeerate: config.MEMPOOL.MIN_DISPLAY_FEERATE });
        return;
      }
      res.json(transaction);
    } catch (e) {
      let statusCode = 500;
      if (e instanceof Error && e instanceof Error && e.message && e.message.indexOf('No such mempool or blockchain transaction') > -1) {
        statusCode = 404;
        handleError(req, res, statusCode, 'No such mempool or blockchain transaction');
        return;
      }
      handleError(req, res, statusCode, 'Failed to get transaction');
    }
  }

  private async getRawTransaction(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const transaction: IEsploraApi.Transaction = await bitcoinApi.$getRawTransaction(req.params.txId, true);
      res.setHeader('content-type', 'text/plain');
      res.send(transaction.hex);
    } catch (e) {
      let statusCode = 500;
      if (e instanceof Error && e.message && e.message.indexOf('No such mempool or blockchain transaction') > -1) {
        statusCode = 404;
        handleError(req, res, statusCode, 'No such mempool or blockchain transaction');
        return;
      }
      handleError(req, res, statusCode, 'Failed to get raw transaction');
    }
  }

  /**
   * Takes the PSBT as text/plain body, parses it, and adds the full
   * parent transaction to each input that doesn't already have it.
   * This is used for BTCPayServer / Trezor users which need access to
   * the full parent transaction even with segwit inputs.
   * It will respond with a text/plain PSBT in the same format (hex|base64).
   */
  private async postPsbtCompletion(req: Request, res: Response): Promise<void> {
    res.setHeader('content-type', 'text/plain');
    const notFoundError = `Couldn't get transaction hex for parent of input`;
    try {
      let psbt: bitcoinjs.Psbt;
      let format: 'hex' | 'base64';
      let isModified = false;
      try {
        psbt = bitcoinjs.Psbt.fromBase64(req.body);
        format = 'base64';
      } catch (e1) {
        try {
          psbt = bitcoinjs.Psbt.fromHex(req.body);
          format = 'hex';
        } catch (e2) {
          throw new Error(`Unable to parse PSBT`);
        }
      }
      for (const [index, input] of psbt.data.inputs.entries()) {
        if (!input.nonWitnessUtxo) {
          // Buffer.from ensures it won't be modified in place by reverse()
          const txid = Buffer.from(psbt.txInputs[index].hash)
            .reverse()
            .toString('hex');

          let transactionHex: string;
          // If missing transaction, return 404 status error
          try {
            transactionHex = await bitcoinApi.$getTransactionHex(txid);
            if (!transactionHex) {
              throw new Error('');
            }
          } catch (err) {
            throw new Error(`${notFoundError} #${index} @ ${txid}`);
          }

          psbt.updateInput(index, {
            nonWitnessUtxo: Buffer.from(transactionHex, 'hex'),
          });
          if (!isModified) {
            isModified = true;
          }
        }
      }
      if (isModified) {
        res.send(format === 'hex' ? psbt.toHex() : psbt.toBase64());
      } else {
        // Not modified
        // 422 Unprocessable Entity
        // https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/422
        handleError(req, res, 422, `Psbt had no missing nonWitnessUtxos.`);
      }
    } catch (e: any) {
      if (e instanceof Error && new RegExp(notFoundError).test(e.message)) {
        handleError(req, res, 404, notFoundError);
      } else {
        handleError(req, res, 500, 'Failed to process PSBT');
      }
    }
  }

  private async getTransactionStatus(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const transaction = await transactionUtils.$getTransactionExtended(req.params.txId, true);
      res.json(transaction.status);
    } catch (e) {
      let statusCode = 500;
      if (e instanceof Error && e.message && e.message.indexOf('No such mempool or blockchain transaction') > -1) {
        statusCode = 404;
        handleError(req, res, statusCode, 'No such mempool or blockchain transaction');
        return;
      }
      handleError(req, res, statusCode, 'Failed to get transaction status');
    }
  }

  private async getStrippedBlockTransactions(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const transactions = await blocks.$getStrippedBlockTransactions(req.params.hash);
      res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24 * 30).toUTCString());
      res.json(transactions);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block summary');
    }
  }

  private async getStrippedBlockTransaction(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    if (!TXID_REGEX.test(req.params.txid)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const transaction = await blocks.$getSingleTxFromSummary(req.params.hash, req.params.txid);
      if (!transaction) {
        handleError(req, res, 404, `Transaction not found in summary`);
        return;
      }
      res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24 * 30).toUTCString());
      res.json(transaction);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get transaction from summary');
    }
  }

  private async getBlock(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const block = await blocks.$getBlock(req.params.hash);

      const blockAge = new Date().getTime() / 1000 - block.timestamp;
      const day = 24 * 3600;
      let cacheDuration;
      if (blockAge > 365 * day) {
        cacheDuration = 30 * day;
      } else if (blockAge > 30 * day) {
        cacheDuration = 10 * day;
      } else {
        cacheDuration = 600;
      }

      res.setHeader('Expires', new Date(Date.now() + 1000 * cacheDuration).toUTCString());
      res.json(block);
    } catch (e: any) {
      handleError(req, res, e?.response?.status === 404 ? 404 : 500, 'Failed to get block');
    }
  }

  private async getBlockHeader(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const blockHeader = await bitcoinApi.$getBlockHeader(req.params.hash);
      res.setHeader('content-type', 'text/plain');
      res.send(blockHeader);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block header');
    }
  }

  private async getBlockAuditSummary(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const auditSummary = await blocks.$getBlockAuditSummary(req.params.hash);
      if (auditSummary) {
        res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24 * 30).toUTCString());
        res.json(auditSummary);
      } else {
        handleError(req, res, 404, `Audit not available`);
        return;
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block audit summary');
    }
  }

  private async $getBlockTxAuditSummary(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    if (!TXID_REGEX.test(req.params.txid)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const auditSummary = await blocks.$getBlockTxAuditSummary(req.params.hash, req.params.txid);
      if (auditSummary) {
        res.setHeader('Expires', new Date(Date.now() + 1000 * 3600 * 24 * 30).toUTCString());
        res.json(auditSummary);
      } else {
        handleError(req, res, 404, `Transaction audit not available`);
        return;
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get transaction audit summary');
    }
  }

  private async getBlocks(req: Request, res: Response) {
    try {
      if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) { // Bitcoin
        const height = req.params.height === undefined ? undefined : parseInt(req.params.height, 10);
        res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
        res.json(await blocks.$getBlocks(height, 15));
      } else { // Liquid
        return await this.getLegacyBlocks(req, res);
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get blocks');
    }
  }

  private async getBlocksByBulk(req: Request, res: Response) {
    try {
      if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) === false) { // Liquid - Not implemented
        handleError(req, res, 404, `This API is only available for Bitcoin networks`);
        return;
      }
      if (config.MEMPOOL.MAX_BLOCKS_BULK_QUERY <= 0) {
        handleError(req, res, 404, `This API is disabled. Set config.MEMPOOL.MAX_BLOCKS_BULK_QUERY to a positive number to enable it.`);
        return;
      }
      if (!Common.indexingEnabled()) {
        handleError(req, res, 404, `Indexing is required for this API`);
        return;
      }

      const from = parseInt(req.params.from, 10);
      if (!req.params.from || from < 0) {
        handleError(req, res, 400, `Parameter 'from' must be a block height (integer)`);
        return;
      }
      const to = req.params.to === undefined ? await bitcoinApi.$getBlockHeightTip() : parseInt(req.params.to, 10);
      if (to < 0) {
        handleError(req, res, 400, `Parameter 'to' must be a block height (integer)`);
        return;
      }
      if (from > to) {
        handleError(req, res, 400, `Parameter 'to' must be a higher block height than 'from'`);
        return;
      }
      if ((to - from + 1) > config.MEMPOOL.MAX_BLOCKS_BULK_QUERY) {
        handleError(req, res, 400, `You can only query ${config.MEMPOOL.MAX_BLOCKS_BULK_QUERY} blocks at once.`);
        return;
      }

      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(await blocks.$getBlocksBetweenHeight(from, to));

    } catch (e) {
      handleError(req, res, 500, 'Failed to get blocks');
    }
  }

  private async getChainTips(req: Request, res: Response) {
    try {
      if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) { // Bitcoin
        res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
        const tips = await chainTips.getChainTips();
        if (tips.length > 0) {
          res.json(tips);
        } else {
          handleError(req, res, 503, `Temporarily unavailable`);
          return;
        }
      } else { // Liquid
        handleError(req, res, 404, `This API is only available for Bitcoin networks`);
        return;
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get chain tips');
    }
  }

  private async getStaleTips(req: Request, res: Response) {
    try {
      if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) { // Bitcoin
        res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
        const tips = await chainTips.getStaleTips();
        if (tips.length > 0) {
          res.json(tips);
        } else {
          handleError(req, res, 503, `Temporarily unavailable`);
          return;
        }
      } else { // Liquid
        handleError(req, res, 404, `This API is only available for Bitcoin networks`);
        return;
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get stale tips');
    }
  }

  private async getLegacyBlocks(req: Request, res: Response) {
    try {
      const returnBlocks: IEsploraApi.Block[] = [];
      const tip = blocks.getCurrentBlockHeight();
      const fromHeight = Math.min(parseInt(req.params.height, 10) || tip, tip);

      // Check if block height exist in local cache to skip the hash lookup
      const blockByHeight = blocks.getBlocks().find((b) => b.height === fromHeight);
      let startFromHash: string | null = null;
      if (blockByHeight) {
        startFromHash = blockByHeight.id;
      } else {
        startFromHash = await bitcoinApi.$getBlockHash(fromHeight);
      }

      let nextHash = startFromHash;
      for (let i = 0; i < 15 && nextHash; i++) {
        const localBlock = blocks.getBlocks().find((b) => b.id === nextHash);
        if (localBlock) {
          returnBlocks.push(localBlock);
          nextHash = localBlock.previousblockhash;
        } else {
          const block = await bitcoinApi.$getBlock(nextHash);
          returnBlocks.push(block);
          nextHash = block.previousblockhash;
        }
      }

      res.setHeader('Expires', new Date(Date.now() + 1000 * 60).toUTCString());
      res.json(returnBlocks);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get blocks');
    }
  }

  private async getBlockTransactions(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      loadingIndicators.setProgress('blocktxs-' + req.params.hash, 0);

      const txIds = await bitcoinApi.$getTxIdsForBlock(req.params.hash);
      const transactions: TransactionExtended[] = [];
      const startingIndex = Math.max(0, parseInt(req.params.index || '0', 10));

      const endIndex = Math.min(startingIndex + 10, txIds.length);
      for (let i = startingIndex; i < endIndex; i++) {
        try {
          const transaction = await transactionUtils.$getTransactionExtended(txIds[i], true, true);
          transactions.push(transaction);
          loadingIndicators.setProgress('blocktxs-' + req.params.hash, (i - startingIndex + 1) / (endIndex - startingIndex) * 100);
        } catch (e) {
          logger.debug('getBlockTransactions error: ' + (e instanceof Error ? e.message : e));
        }
      }
      res.json(transactions);
    } catch (e) {
      loadingIndicators.setProgress('blocktxs-' + req.params.hash, 100);
      handleError(req, res, 500, 'Failed to get block transactions');
    }
  }

  private async getBlockHeight(req: Request, res: Response) {
    try {
      const blockHash = await bitcoinApi.$getBlockHash(parseInt(req.params.height, 10));
      res.send(blockHash);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get block at height');
    }
  }

  private async getAddress(req: Request, res: Response) {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!ADDRESS_REGEX.test(req.params.address)) {
      handleError(req, res, 400, `Invalid address`);
      return;
    }

    try {
      const addressData = await bitcoinApi.$getAddress(req.params.address);
      res.json(addressData);
    } catch (e) {
      if (e instanceof Error && e.message === 'Invalid Bitcoin address') {
        res.status(400).send(e.message);
        return;
      }
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get address');
    }
  }

  private async getAddressTransactions(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!ADDRESS_REGEX.test(req.params.address)) {
      handleError(req, res, 400, `Invalid address`);
      return;
    }

    try {
      let lastTxId: string = '';
      if (req.query.after_txid && typeof req.query.after_txid === 'string') {
        lastTxId = req.query.after_txid;
      }
      const transactions = await bitcoinApi.$getAddressTransactions(req.params.address, lastTxId);
      res.json(transactions);
    } catch (e) {
      if (e instanceof Error && e.message === 'Invalid Bitcoin address') {
        res.status(400).send(e.message);
        return;
      }
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get address transactions');
    }
  }

  private async getAddressUtxo(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!ADDRESS_REGEX.test(req.params.address)) {
      handleError(req, res, 400, `Invalid address`);
      return;
    }

    try {
      const addressData = await bitcoinApi.$getAddressUtxos(req.params.address);
      res.json(addressData);
    } catch (e) {
      if (e instanceof Error && e.message === 'Invalid Bitcoin address') {
        res.status(400).send(e.message);
        return;
      }
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get address');
    }
  }

  private async getAddressTransactionSummary(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND !== 'electrum') {
      handleError(req, res, 405, 'Address summary lookups require mempool/electrs backend.');
      return;
    }
    try {
      res.json(await bitcoinApi.$getAddressTransactionSummary(req.params.address));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get address summary');
    }
  }

  private async getScriptHash(req: Request, res: Response) {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!SCRIPT_HASH_REGEX.test(req.params.scripthash)) {
      handleError(req, res, 400, `Invalid scripthash`);
      return;
    }

    try {
      // electrum expects scripthashes in little-endian
      const electrumScripthash = req.params.scripthash.match(/../g)?.reverse().join('') ?? '';
      const addressData = await bitcoinApi.$getScriptHash(electrumScripthash);
      res.json(addressData);
    } catch (e) {
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get script hash');
    }
  }

  private async getScriptHashTransactions(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!SCRIPT_HASH_REGEX.test(req.params.scripthash)) {
      handleError(req, res, 400, `Invalid scripthash`);
      return;
    }

    try {
      // electrum expects scripthashes in little-endian
      const electrumScripthash = req.params.scripthash.match(/../g)?.reverse().join('') ?? '';
      let lastTxId: string = '';
      if (req.query.after_txid && typeof req.query.after_txid === 'string') {
        lastTxId = req.query.after_txid;
      }
      // 25 = tamaño de página Esplora (ver electrum-api.ts).
      const transactions = await bitcoinApi.$getScriptHashTransactions(electrumScripthash, lastTxId, 25);
      res.json(transactions);
    } catch (e) {
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get script hash transactions');
    }
  }

  private async getScriptHashUtxo(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND === 'none') {
      handleError(req, res, 405, 'Address lookups cannot be used with bitcoind as backend.');
      return;
    }
    if (!SCRIPT_HASH_REGEX.test(req.params.scripthash)) {
      handleError(req, res, 400, `Invalid scripthash`);
      return;
    }

    try {
      // electrum expects scripthashes in little-endian
      const electrumScripthash = req.params.scripthash.match(/../g)?.reverse().join('') ?? '';
      const addressData = await bitcoinApi.$getScriptHashUtxos(electrumScripthash);
      res.json(addressData);
    } catch (e) {
      if (e instanceof Error && e.message && (e.message.indexOf('too long') > 0 || e.message.indexOf('confirmed status') > 0)) {
        handleError(req, res, 413, e.message);
        return;
      }
      handleError(req, res, 500, 'Failed to get script hash');
    }
  }

  private async getScriptHashTransactionSummary(req: Request, res: Response): Promise<void> {
    if (config.MEMPOOL.BACKEND !== 'electrum') {
      handleError(req, res, 405, 'Scripthash summary lookups require mempool/electrs backend.');
      return;
    }
    if (!SCRIPT_HASH_REGEX.test(req.params.scripthash)) {
      handleError(req, res, 400, `Invalid scripthash`);
      return;
    }
    try {
      // electrum expects scripthashes in little-endian
      const electrumScripthash = req.params.scripthash.match(/../g)?.reverse().join('') ?? '';
      res.json(await bitcoinApi.$getScriptHashTransactionSummary(electrumScripthash));
    } catch (e) {
      handleError(req, res, 500, 'Failed to get scripthash summary');
    }
  }

  private async getAddressPrefix(req: Request, res: Response) {
    try {
      const addressPrefix = await bitcoinApi.$getAddressPrefix(req.params.prefix);
      res.send(addressPrefix);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get address prefix');
    }
  }

  private async getRecentMempoolTransactions(req: Request, res: Response) {
    const latestTransactions = Object.entries(mempool.getMempool())
      .sort((a, b) => (b[1].firstSeen || 0) - (a[1].firstSeen || 0))
      .slice(0, 10).map((tx) => Common.stripTransaction(tx[1]));

    res.json(latestTransactions);
  }

  private async getMempool(req: Request, res: Response) {
    const info = mempool.getMempoolInfo();
    res.json({
      count: info.size,
      vsize: info.bytes,
      total_fee: Math.round(info.total_fee * 1e8),
      fee_histogram: []
    });
  }

  private async getMempoolTxIds(req: Request, res: Response) {
    try {
      const rawMempool = await mempool.$getDisplayedTxids();
      res.send(rawMempool);
    } catch (e) {
      handleError(req, res, 500, e instanceof Error ? e.message : e);
    }
  }

  private async getBlockDefinitionHashes(req: Request, res: Response): Promise<void> {
    try {
      const result = await blocks.$getBlockDefinitionHashes();
      if (!result) {
        handleError(req, res, 503, `Service Temporarily Unavailable`);
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.send(result);
    } catch (e) {
      handleError(req, res, 500, e instanceof Error ? e.message : e);
    }
  }

  private async getCurrentBlockDefinitionHash(req: Request, res: Response): Promise<void> {
    try {
      const currentSha = await poolsUpdater.getShaFromDb();
      if (!currentSha) {
        handleError(req, res, 503, `Service Temporarily Unavailable`);
        return;
      }
      res.setHeader('content-type', 'text/plain');
      res.send(currentSha);
    } catch (e) {
      handleError(req, res, 500, e instanceof Error ? e.message : e);
    }
  }

  private async getBlocksByDefinitionHash(req: Request, res: Response): Promise<void> {
    try {
      if (typeof(req.params.definitionHash) !== 'string') {
        res.status(400).send('Parameter "hash" must be a valid string');
        return;
      }
      const blocksHash = await blocks.$getBlocksByDefinitionHash(req.params.definitionHash as string);
      if (!blocksHash) {
        handleError(req, res, 503, `Service Temporarily Unavailable`);
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.send(blocksHash);
    } catch (e) {
      handleError(req, res, 500, e instanceof Error ? e.message : e);
    }
  }

  private getBlockTipHeight(req: Request, res: Response) {
    try {
      const result = blocks.getCurrentBlockHeight();
      if (!result) {
        handleError(req, res, 503, `Service Temporarily Unavailable`);
        return;
      }
      res.setHeader('content-type', 'text/plain');
      res.send(result.toString());
    } catch (e) {
      handleError(req, res, 500, 'Failed to get height at tip');
    }
  }

  private async getBlockTipHash(req: Request, res: Response) {
    try {
      const result = await bitcoinApi.$getBlockHashTip();
      res.setHeader('content-type', 'text/plain');
      res.send(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get hash at tip');
    }
  }

  private async getRawBlock(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const result = await bitcoinApi.$getRawBlock(req.params.hash);
      res.setHeader('content-type', 'application/octet-stream');
      res.send(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get raw block');
    }
  }

  private async getTxIdsForBlock(req: Request, res: Response) {
    if (!BLOCK_HASH_REGEX.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const result = await bitcoinApi.$getTxIdsForBlock(req.params.hash);
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get txids for block');
    }
  }

  private async validateAddress(req: Request, res: Response) {
    if (!ADDRESS_REGEX.test(req.params.address)) {
      handleError(req, res, 400, `Invalid address`);
      return;
    }
    try {
      const result = await bitcoinClient.validateAddress(req.params.address);
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to validate address');
    }
  }

  private async getRbfHistory(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const replacements = rbfCache.getRbfTree(req.params.txId) || null;
      const replaces = rbfCache.getReplaces(req.params.txId) || null;
      res.json({
        replacements,
        replaces
      });
    } catch (e) {
      handleError(req, res, 500, 'Failed to get rbf history');
    }
  }

  private async getRbfReplacements(req: Request, res: Response) {
    try {
      const result = rbfCache.getRbfTrees(false);
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get rbf trees');
    }
  }

  private async getFullRbfReplacements(req: Request, res: Response) {
    try {
      const result = rbfCache.getRbfTrees(true);
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get full rbf replacements');
    }
  }

  private async getCachedTx(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const result = rbfCache.getTx(req.params.txId);
      if (result) {
        res.json(result);
      } else {
        res.status(204).send();
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get cached tx');
    }
  }

  /** Esplora `GET /tx/:txid/raw`: la transacción en binario (no en hex como `/hex`). */
  private async getRawTransactionBinary(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const transaction: IEsploraApi.Transaction = await bitcoinApi.$getRawTransaction(req.params.txId, true);
      res.setHeader('content-type', 'application/octet-stream');
      res.send(Buffer.from(transaction.hex || '', 'hex'));
    } catch (e) {
      if (e instanceof Error && e.message && e.message.indexOf('No such mempool or blockchain transaction') > -1) {
        handleError(req, res, 404, 'No such mempool or blockchain transaction');
        return;
      }
      handleError(req, res, 500, 'Failed to get raw transaction');
    }
  }

  /** Esplora `GET /tx/:txid/outspend/:vout`: si UNA salida está gastada y por quién. */
  private async getTransactionOutspend(req: Request, res: Response) {
    const vout = Number(req.params.vout);
    if (!TXID_REGEX.test(req.params.txId) || !Number.isInteger(vout) || vout < 0) {
      handleError(req, res, 400, `Invalid transaction ID or output index`);
      return;
    }
    try {
      // Gastada por una transacción del mempool: el backend ya lleva ese índice.
      const mempoolSpender = mempool.getSpendMap().get(`${req.params.txId}:${vout}`);
      if (mempoolSpender) {
        const vin = mempoolSpender.vin.findIndex((i) => i.txid === req.params.txId && i.vout === vout);
        res.json({ spent: true, txid: mempoolSpender.txid, vin, status: { confirmed: false } });
        return;
      }
      if (bitcoinApi.$getOutspendDetailed) {
        const detailed = await bitcoinApi.$getOutspendDetailed(req.params.txId, vout);
        if (detailed === null) {
          handleError(req, res, 404, 'Output index out of range');
          return;
        }
        res.json(detailed);
        return;
      }
      const outspends = await bitcoinApi.$getOutspends(req.params.txId);
      if (vout >= outspends.length) {
        handleError(req, res, 404, 'Output index out of range');
        return;
      }
      res.json(outspends[vout]);
    } catch (e) {
      // Una transacción que el nodo no conoce es un 404 en Esplora, no un error del servidor:
      // los clientes lo leen como "no existe" y siguen. Con 500 el wallet Ark abortaba la sync.
      const msg = e instanceof Error ? e.message : (typeof e === 'object' && e ? JSON.stringify(e) : String(e));
      if (/No such mempool or blockchain transaction|not found|"code":-5/i.test(msg) || (e as any)?.code === -5) {
        handleError(req, res, 404, 'Transaction not found');
        return;
      }
      logger.warn(`outspend ${req.params.txId}:${vout} failed: ${msg}`);
      handleError(req, res, 500, 'Failed to get transaction outspend');
    }
  }

  /** Esplora `GET /scripthash/:hash/txs/chain/:last_seen`: siguiente página de confirmadas. */
  private async getScriptHashTransactionsChain(req: Request, res: Response): Promise<void> {
    if (!TXID_REGEX.test(req.params.lastSeen)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    req.query.after_txid = req.params.lastSeen;
    return this.getScriptHashTransactions(req, res);
  }

  /** Esplora `GET /block/:hash/status`: si el bloque está en la cadena buena, su altura y el siguiente. */
  private async getBlockStatus(req: Request, res: Response) {
    if (!/^[a-fA-F0-9]{64}$/.test(req.params.hash)) {
      handleError(req, res, 400, `Invalid block hash`);
      return;
    }
    try {
      const h: any = await bitcoinClient.getBlockHeader(req.params.hash, true);
      const inBest = typeof h?.confirmations === 'number' && h.confirmations > 0;
      res.json(inBest
        ? { in_best_chain: true, height: h.height, next_best: h.nextblockhash ?? null }
        : { in_best_chain: false });
    } catch (e) {
      handleError(req, res, 404, 'Block not found');
    }
  }

  /** Esplora `GET /block/:hash/txid/:index`: el txid en esa posición del bloque. */
  private async getBlockTxidAt(req: Request, res: Response) {
    const index = Number(req.params.index);
    if (!/^[a-fA-F0-9]{64}$/.test(req.params.hash) || !Number.isInteger(index) || index < 0) {
      handleError(req, res, 400, `Invalid block hash or index`);
      return;
    }
    try {
      const txids = await bitcoinApi.$getTxIdsForBlock(req.params.hash);
      if (index >= txids.length) {
        handleError(req, res, 404, 'Transaction index out of range');
        return;
      }
      res.setHeader('content-type', 'text/plain');
      res.send(txids[index]);
    } catch (e) {
      handleError(req, res, 404, 'Block not found');
    }
  }

  private async getTransactionOutspends(req: Request, res: Response) {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const result = await bitcoinApi.$getOutspends(req.params.txId);
      // Upstream (bitcoind/electrum backend) answers only {spent}. Esplora gives, for each
      // spent output, who spent it and whether that is confirmed, and Ark (bark) reads those
      // fields: without a status it takes every spend for unconfirmed, and an emergency exit
      // whose input was spent long ago kept saying "too recent to end the exit on" forever.
      // Fill them in as the single-output route does: the mempool spend map, then the history.
      if (bitcoinApi.$getOutspendDetailed) {
        for (let vout = 0; vout < result.length; vout++) {
          if (!result[vout].spent) {
            continue;
          }
          const mempoolSpender = mempool.getSpendMap().get(`${req.params.txId}:${vout}`);
          if (mempoolSpender) {
            const vin = mempoolSpender.vin.findIndex((i) => i.txid === req.params.txId && i.vout === vout);
            result[vout] = { spent: true, txid: mempoolSpender.txid, vin, status: { confirmed: false } };
            continue;
          }
          const detailed = await bitcoinApi.$getOutspendDetailed(req.params.txId, vout);
          if (detailed) {
            result[vout] = detailed;
          }
        }
      }
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, 'Failed to get transaction outspends');
    }
  }

  private async getTransactionMerkleProof(req: Request, res: Response): Promise<void> {
    if (!TXID_REGEX.test(req.params.txId)) {
      handleError(req, res, 400, `Invalid transaction ID`);
      return;
    }
    try {
      const result = await bitcoinApi.$getTransactionMerkleProof(req.params.txId);
      res.json(result);
    } catch (e) {
      handleError(req, res, 500, e instanceof Error ? e.message : 'Failed to get transaction merkle proof');
    }
  }

  private getDifficultyChange(req: Request, res: Response) {
    try {
      const da = difficultyAdjustment.getDifficultyAdjustment();
      if (da) {
        res.json(da);
      } else {
        handleError(req, res, 503, `Service Temporarily Unavailable`);
      }
    } catch (e) {
      handleError(req, res, 500, 'Failed to get difficulty change');
    }
  }

  /**
   * Cuerpo crudo de la petición cuando ningún parser de express lo recogió (sin cabecera
   * Content-Type, que es como mandan POST /tx y /txs/package los clientes Esplora:
   * esplora-client, bdk y el wallet Ark). null si ya lo consumió un parser.
   */
  private static readRawBody(req: Request): Promise<string | null> {
    if (!req.readable) {
      return Promise.resolve(null);
    }
    return new Promise<string>((resolve, reject) => {
      let data = '';
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 10 * 1024 * 1024) { reject(new Error('body too large')); }
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
  }

  private async $postTransaction(req: Request, res: Response) {
    res.setHeader('content-type', 'text/plain');
    try {
      // Esplora acepta el hex sin Content-Type; express solo lo parseaba con text/plain y
      // el resto llegaba vacío ("Non-string request body", código -1).
      if (typeof req.body !== 'string') {
        const raw = await BitcoinRoutes.readRawBody(req);
        if (raw !== null) { req.body = raw.trim(); }
      }
      const rawTx = Common.getTransactionFromRequest(req, false);
      const txIdResult = await bitcoinApi.$sendRawTransaction(rawTx);
      res.send(txIdResult);
    } catch (e: any) {
      logger.warn(`sendrawtransaction failed: code ${e?.code} ${e?.message}`);
      handleError(req, res, 400, (e.message && e.code) ? 'sendrawtransaction RPC error: ' + JSON.stringify({ code: e.code, message: e.message })
        : 'Failed to send raw transaction');
    }
  }

  private async $postTransactionForm(req: Request, res: Response) {
    res.setHeader('content-type', 'text/plain');
    try {
      const txHex = Common.getTransactionFromRequest(req, true);
      const txIdResult = await bitcoinClient.sendRawTransaction(txHex);
      res.send(txIdResult);
    } catch (e: any) {
      handleError(req, res, 400, (e.message && e.code) ? 'sendrawtransaction RPC error: ' + JSON.stringify({ code: e.code })
        : 'Failed to send raw transaction');
    }
  }

  private async $testTransactions(req: Request, res: Response) {
    try {
      const rawTxs = Common.getTransactionsFromRequest(req);
      const maxfeerate = parseFloat(req.query.maxfeerate as string);
      const result = await bitcoinApi.$testMempoolAccept(rawTxs, maxfeerate);
      res.send(result);
    } catch (e: any) {
      handleError(req, res, 400, (e.message && e.code) ? 'testmempoolaccept RPC error: ' + JSON.stringify({ code: e.code })
        : 'Failed to test transactions');
    }
  }

  private async $submitPackage(req: Request, res: Response) {
    try {
      // Los clientes Esplora (esplora-client, y con él el wallet Ark) mandan el array JSON SIN
      // cabecera Content-Type; ningún parser de express lo recoge y req.body llega vacío. En
      // ese caso se lee el cuerpo crudo y se interpreta como JSON, como hace Esplora.
      if (!Array.isArray(req.body)) {
        const raw = await BitcoinRoutes.readRawBody(req);
        if (raw !== null) {
          try { req.body = JSON.parse(raw); } catch { /* lo rechaza la validación de abajo */ }
        }
      }
      const rawTxs = Common.getTransactionsFromRequest(req);
      // parseFloat(undefined) es NaN, y `NaN ?? undefined` sigue siendo NaN: sin el
      // parámetro hay que no mandar nada, no un NaN.
      const num = (v: unknown): number | undefined => {
        const n = parseFloat(v as string);
        return isFinite(n) ? n : undefined;
      };
      const result = await bitcoinClient.submitPackage(rawTxs, num(req.query.maxfeerate), num(req.query.maxburnamount));
      res.send(result);
    } catch (e: any) {
      // El mensaje del nodo explica el rechazo; upstream solo devolvía el código (-1) y no
      // había forma de saber por qué. No es información sensible: es la regla incumplida.
      logger.warn(`submitpackage failed: code ${e?.code} ${e?.message}`);
      handleError(req, res, 400, (e.message && e.code) ? 'submitpackage RPC error: ' + JSON.stringify({ code: e.code, message: e.message })
        : 'Failed to submit package');
    }
  }

  private async $getPrevouts(req: Request, res: Response) {
    try {
      const outpoints = req.body;
      if (!Array.isArray(outpoints) || outpoints.some((item) => !/^[a-fA-F0-9]{64}$/.test(item.txid) || typeof item.vout !== 'number')) {
        handleError(req, res, 400, 'Invalid outpoints format');
        return;
      }

      if (outpoints.length > 100) {
        handleError(req, res, 400, 'Too many outpoints requested');
        return;
      }

      const result = Array(outpoints.length).fill(null);
      const memPool = mempool.getMempool();

      for (let i = 0; i < outpoints.length; i++) {
        const outpoint = outpoints[i];
        let prevout: IEsploraApi.Vout | null = null;
        let unconfirmed: boolean | null = null;

        const mempoolTx = memPool[outpoint.txid];
        if (mempoolTx) {
          if (outpoint.vout < mempoolTx.vout.length) {
            prevout = mempoolTx.vout[outpoint.vout];
            unconfirmed = true;
          }
        } else {
          try {
            const rawPrevout = await bitcoinClient.getTxOut(outpoint.txid, outpoint.vout, false);
            if (rawPrevout) {
              prevout = {
                value: Math.round(rawPrevout.value * 100000000),
                scriptpubkey: rawPrevout.scriptPubKey.hex,
                scriptpubkey_asm: rawPrevout.scriptPubKey.asm ? transactionUtils.convertScriptSigAsm(rawPrevout.scriptPubKey.hex) : '',
                scriptpubkey_type: transactionUtils.translateScriptPubKeyType(rawPrevout.scriptPubKey.type),
                scriptpubkey_address: rawPrevout.scriptPubKey && rawPrevout.scriptPubKey.address ? rawPrevout.scriptPubKey.address : '',
              };
              unconfirmed = false;
            }
          } catch (e) {
            // Ignore bitcoin client errors, just leave prevout as null
          }
        }

        if (prevout) {
          result[i] = { prevout, unconfirmed };
        }
      }

      res.json(result);

    } catch (e) {
      handleError(req, res, 500, 'Failed to get prevouts');
    }
  }

  private getCpfpLocalTxs(req: Request, res: Response) {
    try {
      const transactions = req.body;

      if (!Array.isArray(transactions) || transactions.some(tx =>
        !tx || typeof tx !== 'object' ||
        !/^[a-fA-F0-9]{64}$/.test(tx.txid) ||
        typeof tx.weight !== 'number' ||
        typeof tx.sigops !== 'number' ||
        typeof tx.fee !== 'number' ||
        !Array.isArray(tx.vin) ||
        !Array.isArray(tx.vout)
      )) {
        handleError(req, res, 400, 'Invalid transactions format');
        return;
      }

      if (transactions.length > 1) {
        handleError(req, res, 400, 'More than one transaction is not supported yet');
        return;
      }

      const cpfpInfo = calculateMempoolTxCpfp(transactions[0], mempool.getMempool(), true);
      res.json([cpfpInfo]);

    } catch (e) {
      handleError(req, res, 500, 'Failed to calculate CPFP info');
    }
  }
}

export default new BitcoinRoutes();
