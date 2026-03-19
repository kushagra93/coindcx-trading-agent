import { config } from '../core/config.js';
import { createChildLogger } from '../core/logger.js';
import type { TradeIntent, TradeResult, Quote, QuoteParams } from '../core/types.js';
import type { OrderExecutor } from './types.js';
import type { EncryptedKey } from '../wallet/types.js';
import { decryptKey } from '../wallet/key-manager.js';
import { recordBuilderFee } from './fee-manager.js';
import { signL1Action, signUserSignedAction, orderToWire, orderWireToAction, floatToWire } from 'hyperliquid';

const log = createChildLogger('hyperliquid-executor');

// Hyperliquid API endpoints
const HL_INFO_API = 'https://api.hyperliquid.xyz/info';
const HL_EXCHANGE_API = 'https://api.hyperliquid.xyz/exchange';
const HL_TESTNET_INFO_API = 'https://api.hyperliquid-testnet.xyz/info';
const HL_TESTNET_EXCHANGE_API = 'https://api.hyperliquid-testnet.xyz/exchange';

function getInfoUrl(): string {
  return config.hyperliquid.mainnet ? HL_INFO_API : HL_TESTNET_INFO_API;
}

function getExchangeUrl(): string {
  return config.hyperliquid.mainnet ? HL_EXCHANGE_API : HL_TESTNET_EXCHANGE_API;
}

interface HLMeta {
  universe: Array<{
    name: string;
    szDecimals: number;
    maxLeverage: number;
  }>;
}

// HIP-3 (xyz dex) assets — US stocks, commodities, forex
// These trade on the separate xyz dex with its own clearinghouse
export const HIP3_ASSETS = [
  // US Stocks
  'TSLA', 'AAPL', 'NVDA', 'MSFT', 'GOOGL', 'AMZN', 'META',
  'NFLX', 'AMD', 'COIN', 'MSTR', 'SPY', 'QQQ', 'IWM',
  'PLTR', 'INTC', 'SMCI', 'SNOW', 'BA', 'DIS',
  'UBER', 'SHOP', 'ABNB', 'RIVN', 'NIO', 'SOFI',
  // Commodities & Forex
  'GOLD', 'SILVER', 'OIL', 'JPY', 'EUR', 'GBP',
] as const;

// Keep backward compat alias
export const US_STOCK_PERPS = HIP3_ASSETS;

interface Hip3Meta {
  universe: Array<{
    name: string;
    szDecimals: number;
    maxLeverage: number;
  }>;
}

interface Hip3AssetCtx {
  dayNtlVlm: string;
  funding: string;
  impactPxs: [string, string];
  markPx: string;
  midPx: string;
  openInterest: string;
  oraclePx: string;
  premium: string;
  prevDayPx: string;
}

interface HLOrderResult {
  status: string;
  response: {
    type: string;
    data?: {
      statuses: Array<{
        resting?: { oid: number };
        filled?: { totalSz: string; avgPx: string; oid: number };
        error?: string;
      }>;
    };
  };
}

export class HyperliquidExecutor implements OrderExecutor {
  readonly venue = 'hyperliquid';

  /**
   * List all available perp assets (crypto + US stocks).
   */
  async listAssets(): Promise<Array<{ name: string; szDecimals: number; maxLeverage: number; isStock: boolean }>> {
    const meta = await this.infoFetch<HLMeta>({ type: 'meta' });
    return meta.universe.map(a => ({
      ...a,
      isStock: US_STOCK_PERPS.includes(a.name as any),
    }));
  }

  /**
   * Get account state (equity, positions, available balance).
   */
  async getAccountState(walletAddress: string): Promise<{
    equity: string;
    available: string;
    positions: Array<{ coin: string; size: string; entryPx: string; unrealizedPnl: string; leverage: string }>;
  }> {
    const state = await this.infoFetch<{
      marginSummary: { accountValue: string; totalRawUsd: string; totalMarginUsed: string };
      withdrawable: string;
      assetPositions: Array<{
        position: { coin: string; szi: string; entryPx: string; unrealizedPnl: string; leverage: { value: string } };
      }>;
    }>({ type: 'clearinghouseState', user: walletAddress });

    return {
      equity: state.marginSummary?.accountValue ?? '0',
      available: state.withdrawable ?? state.marginSummary?.accountValue ?? '0',
      positions: (state.assetPositions ?? []).map(p => ({
        coin: p.position.coin,
        size: p.position.szi,
        entryPx: p.position.entryPx,
        unrealizedPnl: p.position.unrealizedPnl,
        leverage: p.position.leverage?.value ?? '1',
      })),
    };
  }

  /**
   * Get mid prices for all assets (crypto + stocks).
   */
  async getAllPrices(): Promise<Record<string, string>> {
    return this.infoFetch<Record<string, string>>({ type: 'allMids' });
  }

  private async infoFetch<T>(body: unknown): Promise<T> {
    const res = await fetch(getInfoUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`Hyperliquid info API error: ${res.status}`);
    }

    return res.json() as Promise<T>;
  }

  async getQuote(params: QuoteParams): Promise<Quote> {
    // Get mid price from Hyperliquid
    const meta = await this.infoFetch<HLMeta>({ type: 'meta' });
    const asset = meta.universe.find(u => u.name === params.outputToken);

    if (!asset) {
      throw new Error(`Asset ${params.outputToken} not found on Hyperliquid`);
    }

    // Get current price
    const allMids = await this.infoFetch<Record<string, string>>({ type: 'allMids' });
    const midPrice = allMids[params.outputToken];

    if (!midPrice) {
      throw new Error(`No mid price for ${params.outputToken}`);
    }

    const amountInFloat = parseFloat(params.amountIn);
    const price = parseFloat(midPrice);
    const amountOut = (amountInFloat / price).toFixed(asset.szDecimals);

    return {
      venue: 'hyperliquid',
      inputToken: params.inputToken,
      outputToken: params.outputToken,
      amountIn: params.amountIn,
      amountOut,
      priceImpactBps: 0,
      expiresAt: new Date(Date.now() + 10_000),
    };
  }

  async execute(intent: TradeIntent, encryptedKey?: EncryptedKey): Promise<TradeResult> {
    if (config.dryRun) {
      log.info({ intentId: intent.id, token: intent.outputToken }, 'DRY_RUN: Would execute Hyperliquid order');
      return { success: true, txHash: 'dry-run-hl-' + Date.now(), amountOut: '0' };
    }

    if (!encryptedKey && !config.evm.privateKey) {
      return { success: false, error: 'No private key available — set EVM_PRIVATE_KEY or provide encrypted key' };
    }

    try {
      const { ethers } = await import('ethers');
      const { Hyperliquid } = await import('hyperliquid');
      let privateKey: string;

      if (config.evm.privateKey) {
        privateKey = config.evm.privateKey.startsWith('0x')
          ? config.evm.privateKey
          : `0x${config.evm.privateKey}`;
        log.info({ intentId: intent.id }, 'Using EVM_PRIVATE_KEY from env');
      } else {
        const privateKeyBytes = await decryptKey(encryptedKey!);
        privateKey = ethers.hexlify(privateKeyBytes);
      }

      // Get asset info for size decimals
      const meta = await this.infoFetch<HLMeta>({ type: 'meta' });
      const asset = meta.universe.find(u => u.name === intent.outputToken);
      if (!asset) {
        throw new Error(`Asset ${intent.outputToken} not found on Hyperliquid`);
      }

      const isBuy = intent.side === 'buy';

      // Get current price for limit order
      const allMids = await this.infoFetch<Record<string, string>>({ type: 'allMids' });
      const midPrice = parseFloat(allMids[intent.outputToken] ?? '0');

      // Apply slippage
      const slippageMultiplier = isBuy
        ? 1 + intent.maxSlippageBps / 10000
        : 1 - intent.maxSlippageBps / 10000;
      // Round price to 5 significant figures (Hyperliquid's requirement)
      const rawLimitPrice = midPrice * slippageMultiplier;
      const priceDecimals = midPrice >= 1000 ? 1 : midPrice >= 100 ? 2 : midPrice >= 10 ? 3 : midPrice >= 1 ? 4 : 5;
      const limitPrice = parseFloat(rawLimitPrice.toFixed(priceDecimals));

      // Calculate size — round UP for buys to meet $10 minimum order value
      const amountIn = parseFloat(intent.amountIn);
      const size = isBuy ? amountIn / midPrice : amountIn;
      const factor = Math.pow(10, asset.szDecimals);
      const roundedSize = isBuy
        ? Math.ceil(size * factor) / factor   // round up for buys to meet min notional
        : parseFloat(size.toFixed(asset.szDecimals));

      log.info({
        intentId: intent.id,
        asset: intent.outputToken,
        side: intent.side,
        size: roundedSize,
        price: limitPrice,
        midPrice,
      }, 'Placing Hyperliquid order via SDK');

      // Use SDK for proper EIP-712 signing
      const sdk = new Hyperliquid({
        privateKey,
        testnet: !config.hyperliquid.mainnet,
        enableWs: false,
      });
      await sdk.connect();

      const result = await sdk.exchange.placeOrder({
        coin: `${intent.outputToken}-PERP`,
        is_buy: isBuy,
        sz: roundedSize,
        limit_px: limitPrice,
        order_type: { limit: { tif: 'Ioc' } },
        reduce_only: false,
      });

      log.info({ result: JSON.stringify(result) }, 'Hyperliquid order result');

      const status = (result as any)?.response?.data?.statuses?.[0];
      if (status?.error) {
        throw new Error(status.error);
      }

      const filled = status?.filled;
      if (filled) {
        log.info({
          intentId: intent.id,
          oid: filled.oid,
          avgPx: filled.avgPx,
          totalSz: filled.totalSz,
        }, 'Hyperliquid order filled');

        const filledVolumeUsd = parseFloat(filled.totalSz) * parseFloat(filled.avgPx);
        const builderCode = config.hyperliquid.builderCode;
        if (builderCode) {
          recordBuilderFee(intent.id, filledVolumeUsd, config.hyperliquid.builderFeeBps, builderCode);
        }

        return {
          success: true,
          txHash: `hl-${filled.oid}`,
          amountOut: filled.totalSz,
        };
      }

      const resting = status?.resting;
      if (resting) {
        log.info({ intentId: intent.id, oid: resting.oid }, 'Hyperliquid order resting');
        return {
          success: true,
          txHash: `hl-${resting.oid}`,
          amountOut: '0',
        };
      }

      return { success: false, error: 'Unknown order status' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ error, intentId: intent.id }, 'Hyperliquid order failed');
      return { success: false, error };
    }
  }

  /**
   * Sell HYPE for USDC on Hyperliquid spot market.
   * Uses SDK's getOrderPayload for proper EIP-712 signing, with manual asset index.
   */
  async spotSellHype(amountHype: number): Promise<TradeResult> {
    if (config.dryRun) {
      log.info({ amountHype }, 'DRY_RUN: Would spot sell HYPE for USDC');
      return { success: true, txHash: 'dry-run-spot-' + Date.now(), amountOut: '0' };
    }

    if (!config.evm.privateKey) {
      return { success: false, error: 'No EVM_PRIVATE_KEY set' };
    }

    try {
      const { Hyperliquid } = await import('hyperliquid');

      const privateKey = config.evm.privateKey.startsWith('0x')
        ? config.evm.privateKey
        : `0x${config.evm.privateKey}`;

      const sdk = new Hyperliquid({
        privateKey,
        testnet: !config.hyperliquid.mainnet,
        enableWs: false,
      });

      await sdk.connect();

      // Get HYPE price for limit order
      const allMids = await this.infoFetch<Record<string, string>>({ type: 'allMids' });
      const hypePrice = parseFloat(allMids['HYPE'] ?? '0');
      if (hypePrice === 0) {
        return { success: false, error: 'Could not get HYPE price' };
      }

      // Set limit price 1% below mid for IOC sell
      const limitPrice = parseFloat((hypePrice * 0.99).toFixed(2));

      // Get spot metadata for szDecimals
      const spotMeta = await this.infoFetch<{
        tokens: Array<{ name: string; index: number; szDecimals: number }>;
      }>({ type: 'spotMeta' });
      const hypeToken = spotMeta.tokens.find(t => t.name === 'HYPE');
      const szDecimals = hypeToken?.szDecimals ?? 2;
      const roundedSize = parseFloat(amountHype.toFixed(szDecimals));

      log.info({
        asset: 'HYPE-SPOT',
        side: 'sell',
        size: roundedSize,
        price: limitPrice,
        midPrice: hypePrice,
      }, 'Placing Hyperliquid spot sell order via SDK');

      // Use SDK's placeOrder with '-SPOT' suffix — SDK handles asset index mapping
      const result = await sdk.exchange.placeOrder({
        coin: 'HYPE-SPOT',
        is_buy: false,
        sz: roundedSize,
        limit_px: limitPrice,
        order_type: { limit: { tif: 'Ioc' } },
        reduce_only: false,
      });

      log.info({ result: JSON.stringify(result) }, 'Spot sell result');

      const status = (result as any)?.response?.data?.statuses?.[0];
      if (status?.error) {
        throw new Error(status.error);
      }

      const filled = status?.filled;
      if (filled) {
        const usdcReceived = (parseFloat(filled.totalSz) * parseFloat(filled.avgPx)).toFixed(2);
        log.info({
          oid: filled.oid,
          avgPx: filled.avgPx,
          totalSz: filled.totalSz,
          usdcReceived,
        }, 'HYPE spot sell filled');

        return {
          success: true,
          txHash: `hl-spot-${filled.oid}`,
          amountOut: usdcReceived,
        };
      }

      return { success: false, error: 'Spot order not filled — check HYPE L1 balance and spot collateral' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ error }, 'HYPE spot sell failed');
      return { success: false, error };
    }
  }

  /**
   * Transfer USDC between spot and perps wallets on Hyperliquid.
   */
  async transferSpotToPerps(amount: number, toPerp: boolean = true): Promise<TradeResult> {
    if (config.dryRun) {
      log.info({ amount, toPerp }, 'DRY_RUN: Would transfer USDC between spot and perps');
      return { success: true, txHash: 'dry-run-transfer-' + Date.now() };
    }

    if (!config.evm.privateKey) {
      return { success: false, error: 'No EVM_PRIVATE_KEY set' };
    }

    try {
      const { Hyperliquid } = await import('hyperliquid');
      const privateKey = config.evm.privateKey.startsWith('0x')
        ? config.evm.privateKey
        : `0x${config.evm.privateKey}`;

      const sdk = new Hyperliquid({
        privateKey,
        testnet: !config.hyperliquid.mainnet,
        enableWs: false,
      });
      await sdk.connect();

      log.info({ amount, toPerp }, 'Transferring USDC between spot and perps');
      const result = await sdk.exchange.transferBetweenSpotAndPerp(amount, toPerp);
      log.info({ result: JSON.stringify(result) }, 'Spot↔Perps transfer result');

      const status = (result as any)?.status;
      if (status === 'err') {
        return { success: false, error: (result as any)?.response ?? 'Transfer failed' };
      }

      return { success: true, txHash: `hl-transfer-${Date.now()}` };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ error }, 'Spot↔Perps transfer failed');
      return { success: false, error };
    }
  }

  /**
   * Get user's spot balances on Hyperliquid L1.
   */
  async getSpotBalances(walletAddress: string): Promise<Array<{ token: string; hold: string; total: string }>> {
    try {
      const state = await this.infoFetch<{
        balances: Array<{ coin: string; hold: string; total: string }>;
      }>({ type: 'spotClearinghouseState', user: walletAddress });

      return (state.balances ?? []).map(b => ({
        token: b.coin,
        hold: b.hold,
        total: b.total,
      }));
    } catch {
      return [];
    }
  }

  // ═══════════════════════════════════════════════════════════
  // HIP-3 (xyz dex) — US Stocks, Commodities, Forex
  // ═══════════════════════════════════════════════════════════

  private hip3MetaCache: Hip3Meta | null = null;
  private hip3MetaCacheTime = 0;

  /**
   * Get HIP-3 xyz dex metadata (asset universe with szDecimals, maxLeverage).
   */
  async getHip3Meta(): Promise<Hip3Meta> {
    // Cache for 60 seconds
    if (this.hip3MetaCache && Date.now() - this.hip3MetaCacheTime < 60_000) {
      return this.hip3MetaCache;
    }
    const resp = await this.infoFetch<[Hip3Meta, Hip3AssetCtx[]]>({ type: 'metaAndAssetCtxs', dex: 'xyz' });
    // metaAndAssetCtxs returns [meta, assetCtxs] tuple
    const meta = Array.isArray(resp) ? resp[0] : resp;
    this.hip3MetaCache = meta;
    this.hip3MetaCacheTime = Date.now();
    return meta;
  }

  /**
   * Get all mid prices on the HIP-3 xyz dex.
   * Returns prices keyed by bare name (e.g., 'TSLA' not 'xyz:TSLA').
   */
  async getHip3Prices(): Promise<Record<string, string>> {
    const resp = await this.infoFetch<[Hip3Meta, Hip3AssetCtx[]]>({ type: 'metaAndAssetCtxs', dex: 'xyz' });
    const [meta, ctxs] = Array.isArray(resp) ? resp : [resp, []];
    const prices: Record<string, string> = {};
    for (let i = 0; i < meta.universe.length; i++) {
      const rawName = meta.universe[i].name;
      // Strip 'xyz:' prefix for user-facing lookups
      const bareName = rawName.startsWith('xyz:') ? rawName.slice(4) : rawName;
      const ctx = ctxs[i];
      if (ctx?.midPx) prices[bareName] = ctx.midPx;
    }
    return prices;
  }

  /**
   * Get xyz dex account state (equity, positions).
   */
  async getHip3AccountState(walletAddress: string): Promise<{
    equity: string;
    available: string;
    positions: Array<{ coin: string; size: string; entryPx: string; unrealizedPnl: string; leverage: string }>;
  }> {
    const state = await this.infoFetch<{
      marginSummary: { accountValue: string; totalRawUsd: string; totalMarginUsed: string };
      withdrawable: string;
      assetPositions: Array<{
        position: { coin: string; szi: string; entryPx: string; unrealizedPnl: string; leverage: { value: string } };
      }>;
    }>({ type: 'clearinghouseState', user: walletAddress, dex: 'xyz' });

    return {
      equity: state.marginSummary?.accountValue ?? '0',
      available: state.withdrawable ?? state.marginSummary?.accountValue ?? '0',
      positions: (state.assetPositions ?? []).map(p => {
        // Strip 'xyz:' prefix from coin names for display
        const rawCoin = p.position.coin;
        const coin = rawCoin.startsWith('xyz:') ? rawCoin.slice(4) : rawCoin;
        return {
          coin,
          size: p.position.szi,
          entryPx: p.position.entryPx,
          unrealizedPnl: p.position.unrealizedPnl,
          leverage: p.position.leverage?.value ?? '1',
        };
      }),
    };
  }

  /**
   * Transfer USDC from main perps dex to xyz dex (or vice versa).
   * Uses the `sendAsset` action with EIP-712 user-signed action.
   */
  async transferToHip3Dex(amount: number, toXyz: boolean = true): Promise<TradeResult> {
    if (config.dryRun) {
      log.info({ amount, toXyz }, 'DRY_RUN: Would transfer USDC to/from xyz dex');
      return { success: true, txHash: 'dry-run-xyz-transfer-' + Date.now() };
    }

    if (!config.evm.privateKey) {
      return { success: false, error: 'No EVM_PRIVATE_KEY set' };
    }

    try {
      const { ethers } = await import('ethers');
      const privateKey = config.evm.privateKey.startsWith('0x')
        ? config.evm.privateKey
        : `0x${config.evm.privateKey}`;
      const wallet = new ethers.Wallet(privateKey);
      const isMainnet = config.hyperliquid.mainnet;
      const nonce = Date.now();

      const action: any = {
        type: 'sendAsset',
        hyperliquidChain: isMainnet ? 'Mainnet' : 'Testnet',
        signatureChainId: isMainnet ? '0xa4b1' : '0x66eee',
        destination: wallet.address,
        sourceDex: toXyz ? '' : 'xyz',
        destinationDex: toXyz ? 'xyz' : '',
        token: 'USDC:0xaf88d065e77c8cc2239327c5edb3a432268e5831',
        amount: amount.toFixed(2),
        fromSubAccount: '',
        nonce,
      };

      log.info({ action: JSON.stringify(action) }, 'Sending sendAsset action');

      // EIP-712 signing with all 8 sendAsset fields
      const signature = await signUserSignedAction(
        wallet as any,
        action,
        [
          { name: 'hyperliquidChain', type: 'string' },
          { name: 'destination', type: 'string' },
          { name: 'sourceDex', type: 'string' },
          { name: 'destinationDex', type: 'string' },
          { name: 'token', type: 'string' },
          { name: 'amount', type: 'string' },
          { name: 'fromSubAccount', type: 'string' },
          { name: 'nonce', type: 'uint64' },
        ],
        'HyperliquidTransaction:SendAsset',
        isMainnet
      );

      const payload = { action, nonce, signature };
      const res = await fetch(getExchangeUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const text = await res.text();
      log.info({ responseText: text, status: res.status }, `sendAsset response`);

      let result: any;
      try {
        result = JSON.parse(text);
      } catch {
        return { success: false, error: `Non-JSON response: ${text.slice(0, 200)}` };
      }

      if (result?.status === 'err') {
        return { success: false, error: result?.response ?? 'Transfer failed' };
      }

      return { success: true, txHash: `hl-xyz-transfer-${Date.now()}` };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ error }, 'xyz dex transfer failed');
      return { success: false, error };
    }
  }

  /**
   * Execute a trade on the HIP-3 xyz dex (US stocks, commodities, forex).
   * Uses raw EIP-712 signing since the SDK doesn't support the dex parameter.
   */
  async executeHip3(intent: TradeIntent): Promise<TradeResult> {
    if (config.dryRun) {
      log.info({ intentId: intent.id, token: intent.outputToken }, 'DRY_RUN: Would execute HIP-3 order');
      return { success: true, txHash: 'dry-run-hip3-' + Date.now(), amountOut: '0' };
    }

    if (!config.evm.privateKey) {
      return { success: false, error: 'No EVM_PRIVATE_KEY set' };
    }

    try {
      const { ethers } = await import('ethers');
      const privateKey = config.evm.privateKey.startsWith('0x')
        ? config.evm.privateKey
        : `0x${config.evm.privateKey}`;
      const wallet = new ethers.Wallet(privateKey);

      // Get HIP-3 asset metadata — names have 'xyz:' prefix
      const meta = await this.getHip3Meta();
      const xyzName = `xyz:${intent.outputToken}`;
      const assetIdx = meta.universe.findIndex(u => u.name === xyzName || u.name === intent.outputToken);
      if (assetIdx === -1) {
        throw new Error(`Asset ${intent.outputToken} not found on HIP-3 xyz dex`);
      }
      const asset = meta.universe[assetIdx];

      const isBuy = intent.side === 'buy';

      // Get current price from xyz dex
      const prices = await this.getHip3Prices();
      const midPrice = parseFloat(prices[intent.outputToken] ?? '0');
      if (midPrice === 0) {
        throw new Error(`No price for ${intent.outputToken} on HIP-3`);
      }

      // Apply slippage
      const slippageMultiplier = isBuy
        ? 1 + intent.maxSlippageBps / 10000
        : 1 - intent.maxSlippageBps / 10000;
      const rawLimitPrice = midPrice * slippageMultiplier;
      const priceDecimals = midPrice >= 1000 ? 1 : midPrice >= 100 ? 2 : midPrice >= 10 ? 3 : midPrice >= 1 ? 4 : 5;
      const limitPrice = parseFloat(rawLimitPrice.toFixed(priceDecimals));

      // Calculate size
      const amountIn = parseFloat(intent.amountIn);
      const size = isBuy ? amountIn / midPrice : amountIn;
      const factor = Math.pow(10, asset.szDecimals);
      const roundedSize = isBuy
        ? Math.ceil(size * factor) / factor
        : parseFloat(size.toFixed(asset.szDecimals));

      log.info({
        intentId: intent.id,
        asset: intent.outputToken,
        side: intent.side,
        size: roundedSize,
        price: limitPrice,
        midPrice,
        dex: 'xyz',
        assetIndex: assetIdx,
      }, 'Placing HIP-3 order via raw signing');

      // Build order wire format
      const orderWire = orderToWire({
        coin: intent.outputToken,
        is_buy: isBuy,
        sz: roundedSize,
        limit_px: limitPrice,
        order_type: { limit: { tif: 'Ioc' } },
        reduce_only: false,
      }, assetIdx);

      // Build action with dex parameter
      const action = {
        ...orderWireToAction([orderWire], 'na'),
        dex: 'xyz',
      };

      const nonce = Date.now();
      const isMainnet = config.hyperliquid.mainnet;
      const signature = await signL1Action(wallet, action, null, nonce, isMainnet);

      const payload = { action, nonce, signature };
      const res = await fetch(getExchangeUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const result = await res.json() as any;
      log.info({ result: JSON.stringify(result) }, 'HIP-3 order result');

      const status = result?.response?.data?.statuses?.[0];
      if (status?.error) {
        throw new Error(status.error);
      }

      const filled = status?.filled;
      if (filled) {
        log.info({
          intentId: intent.id,
          oid: filled.oid,
          avgPx: filled.avgPx,
          totalSz: filled.totalSz,
        }, 'HIP-3 order filled');

        return {
          success: true,
          txHash: `hip3-${filled.oid}`,
          amountOut: filled.totalSz,
        };
      }

      const resting = status?.resting;
      if (resting) {
        log.info({ intentId: intent.id, oid: resting.oid }, 'HIP-3 order resting');
        return {
          success: true,
          txHash: `hip3-${resting.oid}`,
          amountOut: '0',
        };
      }

      return { success: false, error: 'Unknown HIP-3 order status' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      log.error({ error, intentId: intent.id }, 'HIP-3 order failed');
      return { success: false, error };
    }
  }

  /**
   * Check if a symbol is a HIP-3 (xyz dex) asset.
   */
  async isHip3Asset(symbol: string): Promise<boolean> {
    // Quick check against known list first
    if (HIP3_ASSETS.includes(symbol.toUpperCase() as any)) return true;
    // Dynamic check against live metadata
    try {
      const meta = await this.getHip3Meta();
      const xyzName = `xyz:${symbol.toUpperCase()}`;
      return meta.universe.some(u => u.name === xyzName || u.name === symbol.toUpperCase());
    } catch {
      return false;
    }
  }
}
