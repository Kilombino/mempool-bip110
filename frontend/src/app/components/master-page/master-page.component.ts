import { Component, OnInit, OnDestroy, Input, ViewChild, Inject, LOCALE_ID } from '@angular/core';
import { Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { Env, StateService } from '@app/services/state.service';
import { Observable, merge, of, Subscription, timer } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { LanguageService } from '@app/services/language.service';
import { EnterpriseService } from '@app/services/enterprise.service';
import { NavigationService } from '@app/services/navigation.service';
import { MenuComponent } from '@components/menu/menu.component';
import { StorageService } from '@app/services/storage.service';

@Component({
  selector: 'app-master-page',
  templateUrl: './master-page.component.html',
  styleUrls: ['./master-page.component.scss'],
  standalone: false,
})
export class MasterPageComponent implements OnInit, OnDestroy {
  @Input() headerVisible = true;
  @Input() footerVisibleOverride: boolean | null = null;

  env: Env;
  network$: Observable<string>;
  connectionState$: Observable<number>;
  navCollapsed = false;
  isMobile = window.innerWidth <= 767.98;
  officialMempoolSpace = this.stateService.env.OFFICIAL_MEMPOOL_SPACE;
  officialMempoolSpaceBuild = this.stateService.isMempoolSpaceBuild;
  urlLanguage: string;
  subdomain = '';
  networkPaths: { [network: string]: string };
  networkPaths$: Observable<Record<string, string>>;
  footerVisible = true;
  user: any = undefined;
  servicesEnabled = false;
  menuOpen = false;
  isDropdownVisible: boolean;

  enterpriseInfo: any;
  enterpriseInfo$: Subscription;

  // Precio de Bitcoin-Blake2b desde NonKYC (Neoxa solo de reserva), en el header (par USDT y par BTC).
  btcb2Price: number | null = null;
  btcb2PriceUrl = 'https://nonkyc.io/market/BTCB2_USDT';
  btcb2BtcUrl = 'https://nonkyc.io/market/BTCB2_BTC';
  btcb2ChangePercent: number | null = null;
  btcb2BtcSats: number | null = null;
  btcb2BtcChangePercent: number | null = null;
  priceSub: Subscription;
  // Rendimiento por TH/s (como pool.awokenlazarus.xyz): 1 TH/s ≈ X Poolcoins/Day · $Y
  networkDifficulty: number | null = null;
  blockSubsidyBtc: number | null = null;
  thsBtcDay: number | null = null;
  thsUsdDay: number | null = null;
  // Coste de alquiler más barato de 1 TH/s en MiningRigRentals (BTC real) + su equivalente en $.
  mrrBtcPerThDay: number | null = null;
  mrrUsdPerThDay: number | null = null;
  private realBtcUsd: number | null = null;
  // Lo que pesa la cadena Bitcoin-Blake2b en disco (GB), como learnmeabitcoin.com/technical/blockchain/.
  chainSizeGB: number | null = null;
  // YSH (Your Security Hashrate): hashrate de red repartido entre las monedas en circulación,
  // o sea el que respalda cada BTC. Es el punto de equilibrio entre lo que minas y lo que
  // tienes; la página /tools/ysh lo calcula para una cantidad concreta.
  yshValue: number | null = null;
  yshUnit = 'GH/s';
  private networkHashrate: number | null = null;  // H/s
  private circulatingSupply: number | null = null; // BTC emitidos hasta la punta
  // New PoW Scarcity: BTC in UTXOs created since the fork (moved or mined on this chain),
  // measured daily on a pruned node; served by /api/v1/blake2b/scarcity.
  activeSupply: number | null = null;
  activeShare: number | null = null;
  // Monedas de la separación de cadenas (salidas hasta 961631) movidas solo en Bitcoin / en Spamcoin y
  // Bitcoin; viene en splitCoins de /api/v1/blake2b/scarcity (indexador split-coins, a cada bloque).
  splitCoins: any = null;
  // Grupos del cabecero. Escritorio: acordeón Precio/Hashrate/Replays (solo uno abierto o ninguno);
  // móvil: un solo plegable "Stats". Se leen al construir (sin salto de maquetación) y se guardan por navegador.
  groups: { open: 'price' | 'hashrate' | 'replays' | null; mobile: boolean } = MasterPageComponent.loadGroups();
  private static readonly GROUPS_KEY = 'kb-header-groups';
  private static loadGroups(): { open: 'price' | 'hashrate' | 'replays' | null; mobile: boolean } {
    const def: { open: 'price' | 'hashrate' | 'replays' | null; mobile: boolean } = { open: 'price', mobile: false };
    try {
      const raw = window.localStorage.getItem(MasterPageComponent.GROUPS_KEY);
      if (raw) {
        const g = JSON.parse(raw);
        if (g.open === null || ['price', 'hashrate', 'replays'].includes(g.open)) {
          def.open = g.open;
        } else if (typeof g.price === 'boolean') {  // formato anterior {price, hashrate, replays}
          def.open = g.price ? 'price' : g.hashrate ? 'hashrate' : g.replays ? 'replays' : null;
        }
        if (typeof g.mobile === 'boolean') { def.mobile = g.mobile; }
      }
    } catch (e) { /* sin almacenamiento: valores por defecto */ }
    return def;
  }
  toggleGroup(name: 'price' | 'hashrate' | 'replays' | 'mobile'): void {
    if (name === 'mobile') {
      this.groups = { ...this.groups, mobile: !this.groups.mobile };
    } else {
      this.groups = { ...this.groups, open: this.groups.open === name ? null : name };
    }
    try { window.localStorage.setItem(MasterPageComponent.GROUPS_KEY, JSON.stringify(this.groups)); } catch (e) { }
  }
  splitUpdated = '';   // fecha del último cálculo diario, en hora de Madrid y en el idioma del visitante
  // Energía equivalente a 1 BTC (Bitcoin-Blake2b) minándolo con el ASIC de referencia.
  kwhPerBtc: number | null = null;

  /**
   * Minero de referencia para la equivalencia en kWh: Goldshell SC5 Pro II,
   * 14 TH/s a 3300 W (≈235,7 J/TH), el ASIC BLAKE2b más habitual en esta red.
   * Para cambiar de modelo basta con tocar estas tres constantes.
   */
  readonly minerName = 'Goldshell SC5 Pro II';
  private readonly minerThs = 14;
  private readonly minerWatts = 3300;

  @ViewChild(MenuComponent)
  public menuComponent!: MenuComponent;

  constructor(
    public stateService: StateService,
    private languageService: LanguageService,
    private enterpriseService: EnterpriseService,
    private navigationService: NavigationService,
    private storageService: StorageService,
    private router: Router,
    private http: HttpClient,
    @Inject(LOCALE_ID) private locale: string,
  ) { }

  // Ticker de NonKYC (last_price/change_percent en texto); el de Neoxa solo si NonKYC no contesta.
  private xbtTicker(nonkycPath: string, neoxaPath: string, nonkycPair: string, neoxaPair: string):
    Observable<{ last: number, change: number | null, url: string } | null> {
    const num = (v: any): number | null => {
      const n = typeof v === 'string' ? parseFloat(v) : v;
      return typeof n === 'number' && isFinite(n) ? n : null;
    };
    const neoxa = this.http.get<any>(neoxaPath).pipe(
      map((res) => {
        const t = res && res.ticker ? res.ticker : null;
        const last = t ? num(t.lastPrice) : null;
        return last !== null && last > 0
          ? { last, change: num(t.changePercent), url: `https://neoxa.exchange/trade/${neoxaPair}` } : null;
      }),
      catchError(() => of(null)),
    );
    return this.http.get<any>(nonkycPath).pipe(
      map((res) => {
        const last = res ? num(res.last_price) : null;
        return last !== null && last > 0
          ? { last, change: num(res.change_percent), url: `https://nonkyc.io/market/${nonkycPair}` } : null;
      }),
      catchError(() => of(null)),
      switchMap((t) => t ? of(t) : neoxa),
    );
  }

  private startBtcb2PricePolling(): void {
    this.priceSub = timer(0, 60000).subscribe(() => {
      this.xbtTicker('/nonkyc-ticker', '/neoxa-ticker', 'BTCB2_USDT', 'BTCB2_USDC').subscribe((t) => {
        if (t) {
          this.btcb2Price = t.last;
          this.btcb2ChangePercent = t.change;
          this.btcb2PriceUrl = t.url;
          this.recomputeYields();
        }
      });
      this.xbtTicker('/nonkyc-ticker-btc', '/neoxa-ticker-btc', 'BTCB2_BTC', 'BTCB2_BTC').subscribe((t) => {
        if (t) {
          this.btcb2BtcSats = Math.round(t.last * 100000000);
          this.btcb2BtcChangePercent = t.change;
          this.btcb2BtcUrl = t.url;
        }
      });
      // Dificultad de red (para el rendimiento por TH/s), igual que la web de Lazarus.
      this.http.get<any>('/api/v1/mining/hashrate/3d').pipe(catchError(() => of(null))).subscribe((res) => {
        if (res && typeof res.currentDifficulty === 'number' && res.currentDifficulty > 0) {
          this.networkDifficulty = res.currentDifficulty;
          this.recomputeYields();
        }
        if (res && typeof res.currentHashrate === 'number' && res.currentHashrate > 0) {
          this.networkHashrate = res.currentHashrate;
          this.recomputeYsh();
        }
      });
      this.http.get<any>('/api/v1/blake2b/scarcity').pipe(catchError(() => of(null))).subscribe((r) => {
        if (r && typeof r.activeSupplyBtc === 'number' && r.activeSupplyBtc > 0) {
          this.activeSupply = r.activeSupplyBtc;
          this.activeShare = typeof r.activeShare === 'number' ? r.activeShare : null;
          this.recomputeYsh();
        }
        if (r && r.splitCoins && r.splitCoins.onlyBtc && r.splitCoins.both) {
          this.splitCoins = r.splitCoins;
          try {
            this.splitUpdated = new Intl.DateTimeFormat(this.locale, { timeZone: 'Europe/Madrid', dateStyle: 'medium', timeStyle: 'short' })
              .format(new Date(r.splitCoins.updatedAt * 1000));
          } catch (e) {
            this.splitUpdated = new Date(r.splitCoins.updatedAt * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
          }
        }
      });
      this.http.get<any>('/api/blocks/tip/height').pipe(catchError(() => of(null))).subscribe((h) => {
        const height = typeof h === 'number' ? h : parseInt(h, 10);
        if (!isNaN(height)) {
          this.blockSubsidyBtc = 50 / Math.pow(2, Math.floor(height / 210000));
          this.circulatingSupply = this.supplyAtHeight(height);
          this.recomputeYields();
          this.recomputeYsh();
        }
      });
      // Coste de alquiler más barato de 1 TH/s en MiningRigRentals (BTC real) + precio BTC real para el $.
      this.http.get<any>('/mrr-cheapest').pipe(catchError(() => of(null))).subscribe((res) => {
        const rec = res && res.data && res.data.records && res.data.records[0];
        const p = rec && rec.price && rec.price.BTC ? parseFloat(rec.price.BTC.price) : NaN;
        if (!isNaN(p) && p > 0) { this.mrrBtcPerThDay = p; this.recomputeRentCost(); }
      });
      // Lo que pesa la cadena en disco, según getblockchaininfo del propio nodo BIP110.
      this.http.get<any>('/api/v1/blake2b/chain-size').pipe(catchError(() => of(null))).subscribe((res) => {
        if (res && typeof res.sizeGB === 'number' && res.sizeGB > 0) {
          this.chainSizeGB = res.sizeGB;
        }
      });
      this.http.get<any>('/btc-usd').pipe(catchError(() => of(null))).subscribe((res) => {
        const r = res && res.result ? res.result : null;
        const key = r ? Object.keys(r)[0] : null;
        const px = key && r[key] && r[key].c ? parseFloat(r[key].c[0]) : NaN;
        if (!isNaN(px) && px > 0) { this.realBtcUsd = px; this.recomputeRentCost(); }
      });
    });
  }

  /**
   * El alquiler en Poolsats (sats de BTC REAL) en vez de en Poolcoins. A los precios de
   * hoy son ~0,00004 Poolcoins/día por TH/s, una cifra que con cinco decimales no se lee;
   * los mismos datos en sats son ~3.700 y se entienden de un vistazo.
   */
  get mrrPoolsatsPerThDay(): number | null {
    return this.mrrBtcPerThDay === null ? null : this.mrrBtcPerThDay * 100000000;
  }

  /** The estimated earnings of 1 TH/s in sats of BTC (BLAKE2b) per day. */
  get thsSatsDay(): number | null {
    return this.thsBtcDay === null ? null : this.thsBtcDay * 100000000;
  }

  /** The estimated earnings of 1 TH/s converted to Poolsats (sats of the SHA-256 coin) per day. */
  get thsPoolsatsDay(): number | null {
    return this.thsUsdDay && this.realBtcUsd ? this.thsUsdDay / this.realBtcUsd * 100000000 : null;
  }

  /** The cheapest rent of 1 TH/s converted to sats of BTC (BLAKE2b), to compare with what it earns. */
  get mrrSatsPerThDay(): number | null {
    return this.mrrUsdPerThDay && this.btcb2Price ? this.mrrUsdPerThDay / this.btcb2Price * 100000000 : null;
  }

  private recomputeRentCost(): void {
    if (this.mrrBtcPerThDay && this.realBtcUsd) {
      this.mrrUsdPerThDay = this.mrrBtcPerThDay * this.realBtcUsd;
    }
  }

  /**
   * 1 TH/s ≈ X Poolcoins/Day · $Y. Se mide como en pool.awokenlazarus.xyz, a partir de
   * la DIFICULTAD (no del hashrate medio): coins/día por TH/s = subsidio × 86400 × 1e12 /
   * (dificultad × 2^32), que es la relación work↔dificultad de siempre: una cabecera válida
   * cuesta `dificultad × 2^32` hashes, y el PoW BLAKE2b no cambia esa convención.
   *
   * ⚠️ Aquí ponía 2^34 desde el 6 sep 2026 y daba CUATRO VECES MENOS de lo real. Comprobado
   * por dos caminos el 23 sep 2026: (1) con 2^34 saldría un bloque de red cada 38 min y los
   * últimos 100 bloques van a 9,9 min, que es lo que predice 2^32; (2) la API del propio pool
   * donde minamos, pool.awokenlazarus.xyz/api/pool, publica `ths_btc_day = 0.0135920`, idéntico
   * a lo que da esta fórmula con 2^32 (con 2^34 daba 0.0034). NO volver a subirlo a 2^34.
   */
  private recomputeYields(): void {
    if (!this.networkDifficulty || !this.blockSubsidyBtc) { return; }
    this.thsBtcDay = this.blockSubsidyBtc * 86400 * 1e12 / (this.networkDifficulty * Math.pow(2, 32));
    this.thsUsdDay = this.btcb2Price ? this.thsBtcDay * this.btcb2Price : null;
    this.recomputeEnergy();
  }

  /**
   * Cuánta energía cuesta 1 BTC (Bitcoin-Blake2b) recién emitido, con el minero de referencia.
   * Se apoya en el rendimiento ya calculado: si 1 TH/s produce `thsBtcDay` BTC al día, para
   * sacar 1 BTC hacen falta 1/thsBtcDay TH·día, y cada TH·día consume (W/TH × 24 / 1000) kWh.
   * Cuenta solo el subsidio del bloque, igual que el "earns" de al lado (las comisiones no entran).
   */
  /**
   * BTC emitidos hasta una altura: suma de los subsidios de cada época de halving.
   * Es el suministro teórico; el real es algo menor (monedas quemadas, coinbases no
   * reclamados), pero la diferencia es de unas decenas de BTC sobre 20 millones.
   */
  private supplyAtHeight(height: number): number {
    let supply = 0;
    let subsidy = 50;
    let start = 0;
    while (start <= height && subsidy > 0) {
      supply += Math.min(height - start + 1, 210000) * subsidy;
      subsidy /= 2;
      start += 210000;
    }
    return supply;
  }

  /**
   * YSH: hashrate de red ÷ monedas en circulación = el hashrate que respalda cada BTC.
   * La unidad se ajusta sola al orden de magnitud (hoy sale ~1,7 GH/s por BTC; en TH/s serían
   * 0,0017 y no se leería). Si algún día la red crece lo bastante, pasará a TH/s por sí solo.
   */
  private recomputeYsh(): void {
    // Over the coins that live on this chain when the daily measurement is there: coins nobody
    // has touched since the PoW change pay for none of its security.
    const supply = this.activeSupply ?? this.circulatingSupply;
    if (!this.networkHashrate || !supply) { return; }
    const hsPerBtc = this.networkHashrate / supply;
    const units: [number, string][] = [[1e18, 'EH/s'], [1e15, 'PH/s'], [1e12, 'TH/s'], [1e9, 'GH/s'], [1e6, 'MH/s'], [1e3, 'kH/s']];
    for (const [factor, label] of units) {
      if (hsPerBtc >= factor) {
        this.yshValue = hsPerBtc / factor;
        this.yshUnit = label;
        return;
      }
    }
    this.yshValue = hsPerBtc;
    this.yshUnit = 'H/s';
  }

  private recomputeEnergy(): void {
    if (!this.thsBtcDay || this.thsBtcDay <= 0) { this.kwhPerBtc = null; return; }
    const kwhPerThDay = (this.minerWatts / this.minerThs) * 24 / 1000;
    this.kwhPerBtc = kwhPerThDay / this.thsBtcDay;
  }

  ngOnInit(): void {
    this.env = this.stateService.env;
    this.startBtcb2PricePolling();
    this.connectionState$ = this.stateService.connectionState$;
    this.network$ = merge(of(''), this.stateService.networkChanged$);
    this.urlLanguage = this.languageService.getLanguageForUrl();
    this.subdomain = this.enterpriseService.getSubdomain();
    this.navigationService.subnetPaths.subscribe((paths) => {
      this.networkPaths = paths;
      if (this.footerVisibleOverride === null) {
        if (paths.mainnet.indexOf('docs') > -1) {
          this.footerVisible = false;
        } else {
          this.footerVisible = true;
        }
      } else {
        this.footerVisible = this.footerVisibleOverride;
      }
    });
    this.enterpriseInfo$ = this.enterpriseService.info$.subscribe(info => {
      this.enterpriseInfo = info;
    });

    this.servicesEnabled = this.officialMempoolSpace && this.stateService.env.ACCELERATOR === true && this.stateService.network === '';
    this.refreshAuth();

    const isServicesPage = this.router.url.includes('/services/');
    this.menuOpen = isServicesPage && !this.isSmallScreen();
    this.setDropdownVisibility();
  }

  get networkDisplayName(): string {
    return this.stateService.networkDisplayName;
  }

  setDropdownVisibility(): void {
    const networks = [
      this.env.TESTNET_ENABLED,
      this.env.TESTNET4_ENABLED,
      this.env.SIGNET_ENABLED,
      this.env.REGTEST_ENABLED,
      this.env.LIQUID_ENABLED,
      this.env.LIQUID_TESTNET_ENABLED,
      this.env.MAINNET_ENABLED,
    ];
    const enabledNetworksCount = networks.filter((networkEnabled) => networkEnabled).length;
    this.isDropdownVisible = enabledNetworksCount > 1;
  }

  collapse(): void {
    this.navCollapsed = !this.navCollapsed;
  }

  isSmallScreen(): boolean {
    return window.innerWidth <= 767.98;
  }

  onResize(): void {
    this.isMobile = this.isSmallScreen();
  }

  brandClick(e): void {
    this.stateService.resetScroll$.next(true);
  }

  onLoggedOut(): void {
    this.refreshAuth();
  }

  refreshAuth(): void {
    this.user = this.storageService.getAuth()?.user ?? null;
  }

  hamburgerClick(event): void {
    if (this.menuComponent) {
      this.menuComponent.hamburgerClick();
      this.menuOpen = this.menuComponent.navOpen;
      event.stopPropagation();
    }
  }

  menuToggled(isOpen: boolean): void {
    this.menuOpen = isOpen;
  }

  ngOnDestroy(): void {
    if (this.enterpriseInfo$) {
      this.enterpriseInfo$.unsubscribe();
    }
    if (this.priceSub) {
      this.priceSub.unsubscribe();
    }
  }

}
