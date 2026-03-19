import type { FastifyInstance } from 'fastify';
import { createChildLogger } from '../../core/logger.js';
import { config } from '../../core/config.js';
import { getTokenBySymbol, screenBySymbol } from '../../data/token-screener.js';
import {
  swapTokens,
  getWalletBalance,
  getOnChainBalances,
  getPublicKey,
  resolveTokenMint,
  addTokenMint,
  loadOrGenerateKeypair,
} from '../../data/jupiter-swap.js';
import { HyperliquidExecutor, US_STOCK_PERPS, HIP3_ASSETS } from '../../trader/hyperliquid-executor.js';
import { bridgeToHyperliquid, transferHypeToL1, getUsdcBalance, getNativeBalance } from '../../trader/bridge-executor.js';
import { getLocalWallet } from '../../wallet/evm-wallet.js';

const log = createChildLogger('trade-routes');
const hlExecutor = new HyperliquidExecutor();

interface TradeRequest {
  symbol: string;
  side: 'buy' | 'sell';
  amountUsd: number;
  chain?: string;
  slippagePct?: number;
}

interface TradeRecord {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  amountUsd: number;
  price: number;
  quantity: number;
  chain: string;
  status: 'executed' | 'dry_run';
  txHash: string | null;
  txUrl: string | null;
  timestamp: number;
}

const positions: Map<string, TradeRecord> = new Map();
let tradeCounter = 0;

export async function tradeRoutes(app: FastifyInstance) {

  // Initialize wallet on startup
  if (!config.dryRun) {
    try {
      const kp = loadOrGenerateKeypair();
      log.info({ publicKey: kp.publicKey.toBase58(), mode: 'LIVE' }, 'Wallet ready for on-chain trades');
    } catch (e) {
      log.warn('Could not load wallet — on-chain trades will fail until SOLANA_PRIVATE_KEY is set');
    }
  }

  // Wallet info endpoint
  app.get('/api/v1/trade/wallet', async () => {
    if (config.dryRun) {
      return { mode: 'dry_run', message: 'Set DRY_RUN=false to enable real trades' };
    }
    try {
      const balance = await getWalletBalance();
      return {
        mode: 'live',
        publicKey: balance.publicKey,
        solBalance: balance.sol,
        fundingUrl: `https://solscan.io/account/${balance.publicKey}`,
      };
    } catch (e: any) {
      return { mode: 'live', error: e.message };
    }
  });

  app.post<{ Body: { symbol: string; chain?: string } }>('/api/v1/trade/quote', async (request, reply) => {
    const { symbol, chain } = request.body ?? {};
    if (!symbol) {
      reply.code(400).send({ error: 'symbol is required' });
      return;
    }

    const metrics = await getTokenBySymbol(symbol);
    if (!metrics) {
      reply.code(404).send({ error: `Token "${symbol}" not found` });
      return;
    }

    const screening = await screenBySymbol(symbol);

    return {
      symbol: metrics.symbol,
      price: metrics.price,
      chain: metrics.chain,
      liquidity: metrics.liquidity,
      priceImpactEstimate: metrics.liquidity > 100_000 ? 'low' : metrics.liquidity > 10_000 ? 'medium' : 'high',
      screening: screening ? { grade: screening.grade, passed: screening.passed, rugProbability: screening.rugProbability } : null,
    };
  });

  app.post<{ Body: TradeRequest }>('/api/v1/trade/execute', async (request, reply) => {
    const { symbol, side, amountUsd, slippagePct } = request.body ?? {};

    if (!symbol || !side || !amountUsd) {
      reply.code(400).send({ error: 'symbol, side, and amountUsd are required' });
      return;
    }
    if (!['buy', 'sell'].includes(side)) {
      reply.code(400).send({ error: 'side must be "buy" or "sell"' });
      return;
    }
    if (amountUsd <= 0 || amountUsd > 10_000) {
      reply.code(400).send({ error: 'amountUsd must be between 0 and 10000' });
      return;
    }

    // ── DETECT VENUE ─────────────────────────────────────────────
    const upperSymbol = symbol.toUpperCase();
    const isHip3 = HIP3_ASSETS.includes(upperSymbol as any);
    const isPerp = isHip3 || (request.body as any).venue === 'hyperliquid';

    // ── HIP-3 (xyz dex) — US Stocks, Commodities, Forex ──────
    if (isHip3) {
      try {
        const evmWallet = getLocalWallet();
        if (!evmWallet) {
          reply.code(400).send({ error: 'No EVM wallet configured — set EVM_PRIVATE_KEY in .env to trade' });
          return;
        }

        // Check asset exists on HIP-3 xyz dex
        const hip3Prices = await hlExecutor.getHip3Prices();
        const midPrice = parseFloat(hip3Prices[upperSymbol] ?? '0');
        if (midPrice === 0) {
          const available = Object.keys(hip3Prices).join(', ');
          reply.code(404).send({ error: `Asset "${symbol}" not found on HIP-3 xyz dex. Available: ${available}` });
          return;
        }

        // Check xyz dex account equity
        let xyzState = await hlExecutor.getHip3AccountState(evmWallet.address);
        let xyzAvailable = parseFloat(xyzState.available || xyzState.equity);
        const meta = await hlExecutor.getHip3Meta();
        const assetMeta = meta.universe.find(u => u.name === upperSymbol);
        const maxLev = assetMeta?.maxLeverage ?? 10;
        const marginNeeded = amountUsd / maxLev;

        // Auto-transfer USDC from main perps dex → xyz dex if needed
        if (xyzAvailable < marginNeeded) {
          const mainState = await hlExecutor.getAccountState(evmWallet.address);
          const mainAvailable = parseFloat(mainState.available || mainState.equity);

          if (mainAvailable >= marginNeeded) {
            const transferAmt = Math.min(mainAvailable, amountUsd + 2); // transfer enough + buffer
            log.info({ amount: transferAmt }, 'Auto-transferring USDC from main dex → xyz dex');
            const xferResult = await hlExecutor.transferToHip3Dex(transferAmt, true);
            if (xferResult.success) {
              log.info('Main→xyz transfer done, refreshing state');
              await new Promise(r => setTimeout(r, 2000));
              xyzState = await hlExecutor.getHip3AccountState(evmWallet.address);
              xyzAvailable = parseFloat(xyzState.available || xyzState.equity);
            } else {
              log.warn({ error: xferResult.error }, 'Main→xyz transfer failed');
            }
          } else {
            // Try spot → perps → xyz chain
            const spotBalances = await hlExecutor.getSpotBalances(evmWallet.address);
            const spotUsdc = spotBalances.find(b => b.token === 'USDC');
            const spotAmount = spotUsdc ? parseFloat(spotUsdc.total) : 0;
            if (spotAmount >= marginNeeded) {
              log.info({ spotUsdc: spotAmount }, 'Auto-transferring spot USDC → perps → xyz');
              const toPerps = await hlExecutor.transferSpotToPerps(spotAmount, true);
              if (toPerps.success) {
                await new Promise(r => setTimeout(r, 2000));
                const toXyz = await hlExecutor.transferToHip3Dex(spotAmount, true);
                if (toXyz.success) {
                  await new Promise(r => setTimeout(r, 2000));
                  xyzState = await hlExecutor.getHip3AccountState(evmWallet.address);
                  xyzAvailable = parseFloat(xyzState.available || xyzState.equity);
                }
              }
            }
          }
        }

        if (xyzAvailable < marginNeeded) {
          reply.code(400).send({
            error: `Insufficient margin on xyz dex: $${xyzAvailable.toFixed(2)} available, need ~$${marginNeeded.toFixed(2)} for $${amountUsd} notional (${maxLev}x leverage). Transfer USDC to Hyperliquid first.`,
            xyzEquity: xyzState.equity, needed: marginNeeded,
          });
          return;
        }

        const slippageBps = slippagePct ? Math.floor(slippagePct * 100) : 100; // 1% default for stocks

        const intent: import('../../core/types.js').TradeIntent = {
          id: `hip3_${Date.now()}`,
          userId: 'local',
          chain: 'hyperliquid',
          venue: 'hyperliquid',
          side: side as 'buy' | 'sell',
          orderType: 'market',
          inputToken: 'USDC',
          outputToken: upperSymbol,
          amountIn: amountUsd.toString(),
          maxSlippageBps: slippageBps,
          strategyId: 'manual',
          idempotencyKey: `hip3_${symbol}_${Date.now()}`,
          createdAt: new Date(),
          metadata: { dex: 'xyz' },
        };

        const result = await hlExecutor.executeHip3(intent);

        if (!result.success) {
          reply.code(400).send({ error: result.error ?? 'HIP-3 order failed' });
          return;
        }

        const filledSize = parseFloat(result.amountOut ?? '0');
        tradeCounter++;
        const trade: TradeRecord = {
          id: `trade_${tradeCounter}_${Date.now()}`,
          symbol: upperSymbol,
          side,
          amountUsd,
          price: midPrice,
          quantity: filledSize || amountUsd / midPrice,
          chain: 'hyperliquid-xyz',
          status: 'executed',
          txHash: result.txHash ?? null,
          txUrl: null,
          timestamp: Date.now(),
        };
        positions.set(trade.id, trade);

        log.info({ tradeId: trade.id, symbol: upperSymbol, side, amountUsd, txHash: result.txHash }, 'HIP-3 trade executed');

        return {
          trade,
          slippage: slippageBps / 100,
          priceImpact: 0,
          venue: 'hyperliquid-xyz',
          message: `${side.toUpperCase()} $${amountUsd} of ${upperSymbol} perp @ $${midPrice.toFixed(2)} on Hyperliquid HIP-3 (xyz dex). Order: ${result.txHash}`,
        };
      } catch (err: any) {
        log.error({ symbol, side, amountUsd, error: err.message }, 'HIP-3 trade failed');
        reply.code(500).send({ error: err.message || 'HIP-3 trade failed' });
        return;
      }
    }

    // ── HYPERLIQUID CRYPTO PERPS ──────────────────────────────
    if (isPerp) {
      try {
        const evmWallet = getLocalWallet();
        if (!evmWallet) {
          reply.code(400).send({ error: 'No EVM wallet configured — set EVM_PRIVATE_KEY in .env to trade perps' });
          return;
        }

        // Check asset exists on Hyperliquid FIRST before checking equity
        const allPrices = await hlExecutor.getAllPrices();
        const midPrice = parseFloat(allPrices[upperSymbol] ?? '0');
        if (midPrice === 0) {
          const availableAssets = Object.keys(allPrices).filter(k => parseFloat(allPrices[k]) > 0).slice(0, 20).join(', ');
          reply.code(404).send({ error: `Asset "${symbol}" is not available on Hyperliquid main dex. Available: ${availableAssets}` });
          return;
        }

        // Check account equity — perps use leverage so margin needed = notional / leverage
        // Default leverage on Hyperliquid is ~20x, so we need much less equity than notional
        let accountState = await hlExecutor.getAccountState(evmWallet.address);
        let equity = parseFloat(accountState.equity);
        const available = parseFloat(accountState.available || accountState.equity);
        // Margin needed is roughly amountUsd/leverage; use available balance check instead of equity
        const marginNeeded = amountUsd / 20; // conservative: assume 20x leverage

        // Auto-transfer USDC from spot to perps if spot has funds
        if (available < marginNeeded) {
          const spotBalances = await hlExecutor.getSpotBalances(evmWallet.address);
          const spotUsdc = spotBalances.find(b => b.token === 'USDC');
          const spotAmount = spotUsdc ? parseFloat(spotUsdc.total) : 0;
          if (spotAmount > 0) {
            log.info({ spotUsdc: spotAmount }, 'Auto-transferring spot USDC to perps');
            const xferResult = await hlExecutor.transferSpotToPerps(spotAmount, true);
            if (xferResult.success) {
              log.info('Spot→Perps transfer done, refreshing equity');
              await new Promise(r => setTimeout(r, 2000));
              accountState = await hlExecutor.getAccountState(evmWallet.address);
              equity = parseFloat(accountState.equity);
            } else {
              log.warn({ error: xferResult.error }, 'Spot→Perps transfer failed');
            }
          }
        }

        if (available < marginNeeded) {
          // Check if USDC is available on Base/Arbitrum to auto-bridge
          let bridgeAvailable = 0;
          let bridgeChainId = 0;
          let bridgeChainName = '';
          try {
            const baseUsdc = parseFloat(await getUsdcBalance(8453));
            const arbUsdc = parseFloat(await getUsdcBalance(42161));
            // Prefer Arbitrum (direct bridge to HL), fall back to Base
            if (arbUsdc > 0 && arbUsdc >= marginNeeded) {
              bridgeAvailable = arbUsdc; bridgeChainId = 42161; bridgeChainName = 'Arbitrum';
            } else if (baseUsdc > 0 && baseUsdc >= marginNeeded) {
              bridgeAvailable = baseUsdc; bridgeChainId = 8453; bridgeChainName = 'Base';
            } else if (arbUsdc > 0) {
              bridgeAvailable = arbUsdc; bridgeChainId = 42161; bridgeChainName = 'Arbitrum';
            } else if (baseUsdc > 0) {
              bridgeAvailable = baseUsdc; bridgeChainId = 8453; bridgeChainName = 'Base';
            }
          } catch { /* skip */ }

          if (bridgeAvailable >= marginNeeded) {
            // Auto-bridge USDC to Hyperliquid
            log.info({ chain: bridgeChainName, amount: bridgeAvailable }, 'Auto-bridging USDC to Hyperliquid for perps trade');
            try {
              const bridgeResult = await bridgeToHyperliquid({
                fromChainId: bridgeChainId,
                toChain: 'hyperliquid',
                token: 'USDC',
                amount: Math.min(bridgeAvailable, amountUsd + 5).toFixed(2),
              });
              if (bridgeResult.success) {
                log.info('USDC bridged, waiting for deposit...');
                await new Promise(r => setTimeout(r, 5000));
              } else {
                reply.code(400).send({
                  error: `Insufficient equity ($${equity.toFixed(2)}). Auto-bridge from ${bridgeChainName} failed: ${(bridgeResult as any).error ?? 'unknown'}. Bridge USDC manually.`,
                  equity, bridgeAvailable,
                });
                return;
              }
            } catch (e: any) {
              reply.code(400).send({
                error: `Insufficient equity ($${equity.toFixed(2)}). Auto-bridge failed: ${e.message}`,
                equity, bridgeAvailable,
              });
              return;
            }
          } else {
            reply.code(400).send({
              error: `Insufficient margin: $${available.toFixed(2)} available, need ~$${marginNeeded.toFixed(2)} margin for $${amountUsd} notional (20x leverage). ${bridgeAvailable > 0 ? `$${bridgeAvailable.toFixed(2)} USDC on ${bridgeChainName} (not enough).` : 'Bridge USDC from Base or Arbitrum to Hyperliquid first.'}`,
              equity, needed: marginNeeded, bridgeAvailable,
            });
            return;
          }
        }

        const slippageBps = slippagePct ? Math.floor(slippagePct * 100) : 50; // tighter slippage for perps

        const intent: import('../../core/types.js').TradeIntent = {
          id: `perp_${Date.now()}`,
          userId: 'local',
          chain: 'hyperliquid',
          venue: 'hyperliquid',
          side: side as 'buy' | 'sell',
          orderType: 'market',
          inputToken: 'USDC',
          outputToken: upperSymbol,
          amountIn: amountUsd.toString(),
          maxSlippageBps: slippageBps,
          strategyId: 'manual',
          idempotencyKey: `perp_${symbol}_${Date.now()}`,
          createdAt: new Date(),
        };

        const result = await hlExecutor.execute(intent);

        if (!result.success) {
          reply.code(400).send({ error: result.error ?? 'Perps order failed' });
          return;
        }

        const filledSize = parseFloat(result.amountOut ?? '0');
        tradeCounter++;
        const trade: TradeRecord = {
          id: `trade_${tradeCounter}_${Date.now()}`,
          symbol: upperSymbol,
          side,
          amountUsd,
          price: midPrice,
          quantity: filledSize || amountUsd / midPrice,
          chain: 'hyperliquid',
          status: 'executed',
          txHash: result.txHash ?? null,
          txUrl: null,
          timestamp: Date.now(),
        };
        positions.set(trade.id, trade);

        log.info({ tradeId: trade.id, symbol, side, amountUsd, txHash: result.txHash }, 'PERPS trade executed');

        return {
          trade,
          slippage: slippageBps / 100,
          priceImpact: 0,
          venue: 'hyperliquid',
          message: `${side.toUpperCase()} $${amountUsd} of ${upperSymbol} perp @ $${midPrice.toFixed(2)} on Hyperliquid. Order: ${result.txHash}`,
        };
      } catch (err: any) {
        log.error({ symbol, side, amountUsd, error: err.message }, 'Perps trade failed');
        reply.code(500).send({ error: err.message || 'Hyperliquid perps trade failed' });
        return;
      }
    }

    const metrics = await getTokenBySymbol(symbol);

    // For sells: if token isn't indexed but mint is registered (e.g. on-chain token), still allow
    if (!metrics && side === 'buy') {
      reply.code(404).send({ error: `Token "${symbol}" not found` });
      return;
    }
    if (!metrics && side === 'sell' && !resolveTokenMint(symbol)) {
      // Last resort: check on-chain balances for a matching token
      try {
        const onChain = await getOnChainBalances();
        const match = onChain.tokens.find(t =>
          t.symbol.toUpperCase().startsWith(symbol.toUpperCase()) ||
          t.mint === symbol
        );
        if (match) {
          addTokenMint(symbol, match.mint);
          log.info({ symbol, mint: match.mint }, 'Registered on-chain token for sell');
        } else {
          reply.code(404).send({ error: `Token "${symbol}" not found on-chain or in any index` });
          return;
        }
      } catch {
        reply.code(404).send({ error: `Token "${symbol}" not found` });
        return;
      }
    }

    if (metrics) {
      const screening = await screenBySymbol(symbol);
      if (screening && !screening.passed) {
        log.warn({ symbol, grade: screening.grade }, 'Trade on risky token');
      }

      // Register the token mint address for Jupiter if not already known
      if (metrics.address && !resolveTokenMint(metrics.symbol)) {
        addTokenMint(metrics.symbol, metrics.address);
        log.info({ symbol: metrics.symbol, mint: metrics.address }, 'Registered token mint for Jupiter');
      }
    }

    const isMajor = metrics ? metrics.liquidity > 100_000 : false;
    const priceImpact = isMajor ? 0.1 : Math.min(amountUsd / (metrics?.liquidity || 1) * 100, 15);
    const slippageBps = slippagePct ? Math.floor(slippagePct * 100) : (isMajor ? 100 : 300);

    // ── LIVE ON-CHAIN TRADE ──────────────────────────────────────
    if (!config.dryRun) {
      try {
        const fromSymbol = side === 'buy' ? 'SOL' : symbol;
        const toSymbol = side === 'buy' ? symbol : 'SOL';
        const tokenPrice = metrics?.price ?? 0;

        // For buys, we need SOL price, not the target token price
        let solPrice = tokenPrice;
        if (side === 'buy') {
          const solMetrics = await getTokenBySymbol('SOL');
          solPrice = solMetrics?.price ?? 130;
        }

        // For sells without metrics, try Jupiter price API
        let fromPrice = side === 'buy' ? solPrice : tokenPrice;
        if (fromPrice === 0 && side === 'sell') {
          const mint = resolveTokenMint(symbol);
          if (mint) {
            try {
              const priceRes = await fetch(`https://lite-api.jup.ag/price/v2?ids=${mint}`);
              if (priceRes.ok) {
                const priceData = await priceRes.json() as any;
                fromPrice = parseFloat(priceData?.data?.[mint]?.price ?? '0');
              }
            } catch { /* fromPrice stays 0 */ }
          }
          if (fromPrice === 0) fromPrice = 0.000001; // fallback for unpriced tokens
        }

        const swapResult = await swapTokens(
          fromSymbol,
          toSymbol,
          amountUsd,
          fromPrice,
          slippageBps,
        );

        if (!swapResult.success) {
          reply.code(400).send({
            error: swapResult.error ?? 'Swap failed on-chain',
            txHash: swapResult.txHash,
            txUrl: swapResult.txUrl,
          });
          return;
        }

        tradeCounter++;
        const trade: TradeRecord = {
          id: `trade_${tradeCounter}_${Date.now()}`,
          symbol: metrics?.symbol ?? symbol,
          side,
          amountUsd,
          price: fromPrice,
          quantity: fromPrice > 0 ? amountUsd / fromPrice : 0,
          chain: 'solana',
          status: 'executed',
          txHash: swapResult.txHash,
          txUrl: swapResult.txUrl,
          timestamp: Date.now(),
        };

        positions.set(trade.id, trade);
        log.info({
          tradeId: trade.id, symbol, side, amountUsd,
          txHash: swapResult.txHash,
          priceImpact: swapResult.priceImpact,
        }, 'ON-CHAIN trade executed');

        return {
          trade,
          slippage: slippageBps / 100,
          priceImpact: swapResult.priceImpact,
          txUrl: swapResult.txUrl,
          message: `${side.toUpperCase()} $${amountUsd} of ${symbol} executed on-chain. View: ${swapResult.txUrl}`,
        };
      } catch (err: any) {
        log.error({ symbol, side, amountUsd, error: err.message }, 'On-chain trade failed');
        reply.code(500).send({
          error: err.message || 'On-chain swap failed',
        });
        return;
      }
    }

    // ── DRY RUN (simulated) ──────────────────────────────────────
    const tokenPriceDry = metrics?.price ?? 0.000001;
    const defaultSlippage = Math.max(priceImpact + 1, isMajor ? 1 : 10);
    const slippage = Math.min(slippagePct ?? defaultSlippage, 50);
    const executionPrice = side === 'buy'
      ? tokenPriceDry * (1 + priceImpact / 100)
      : tokenPriceDry * (1 - priceImpact / 100);

    if (priceImpact > slippage) {
      reply.code(400).send({
        error: `Price impact too high (${priceImpact.toFixed(1)}%) for this token's liquidity ($${(metrics?.liquidity ?? 0).toFixed(0)}). Try a smaller amount.`,
        priceImpact,
        slippage,
      });
      return;
    }

    tradeCounter++;
    const trade: TradeRecord = {
      id: `trade_${tradeCounter}_${Date.now()}`,
      symbol: metrics?.symbol ?? symbol,
      side,
      amountUsd,
      price: executionPrice,
      quantity: amountUsd / executionPrice,
      chain: (metrics?.chain as string) ?? 'solana',
      status: 'dry_run',
      txHash: null,
      txUrl: null,
      timestamp: Date.now(),
    };

    positions.set(trade.id, trade);
    log.info({ tradeId: trade.id, symbol, side, amountUsd, slippage, priceImpact: priceImpact.toFixed(2), dryRun: true }, 'DRY RUN trade');

    return {
      trade,
      slippage,
      priceImpact: parseFloat(priceImpact.toFixed(2)),
      message: `DRY RUN: Would ${side} $${amountUsd} of ${symbol} at ${executionPrice.toFixed(8)} (${priceImpact.toFixed(2)}% impact, ${slippage}% max slippage)`,
    };
  });

  app.get('/api/v1/trade/portfolio', async () => {
    const allTrades = Array.from(positions.values()).sort((a, b) => b.timestamp - a.timestamp);

    const totalInvested = allTrades.filter(t => t.side === 'buy').reduce((s, t) => s + t.amountUsd, 0);
    const totalSold = allTrades.filter(t => t.side === 'sell').reduce((s, t) => s + t.amountUsd, 0);

    const holdingsMap = new Map<string, {
      symbol: string;
      chain: string;
      totalQuantity: number;
      totalCostBasis: number;
      avgEntryPrice: number;
      tradeCount: number;
      firstBuyAt: number;
      lastBuyAt: number;
    }>();

    for (const t of allTrades) {
      const key = t.symbol.toUpperCase();
      const existing = holdingsMap.get(key);
      if (t.side === 'buy') {
        if (existing) {
          existing.totalQuantity += t.quantity;
          existing.totalCostBasis += t.amountUsd;
          existing.avgEntryPrice = existing.totalCostBasis / existing.totalQuantity;
          existing.tradeCount++;
          if (t.timestamp < existing.firstBuyAt) existing.firstBuyAt = t.timestamp;
          if (t.timestamp > existing.lastBuyAt) existing.lastBuyAt = t.timestamp;
        } else {
          holdingsMap.set(key, {
            symbol: t.symbol,
            chain: t.chain,
            totalQuantity: t.quantity,
            totalCostBasis: t.amountUsd,
            avgEntryPrice: t.price,
            tradeCount: 1,
            firstBuyAt: t.timestamp,
            lastBuyAt: t.timestamp,
          });
        }
      } else {
        if (existing) {
          existing.totalQuantity -= t.quantity;
          existing.totalCostBasis -= t.amountUsd;
          if (existing.totalQuantity > 0) {
            existing.avgEntryPrice = existing.totalCostBasis / existing.totalQuantity;
          }
          existing.tradeCount++;
        }
      }
    }

    const holdings = Array.from(holdingsMap.values())
      .filter(h => h.totalQuantity > 0.000001)
      .map(h => ({
        symbol: h.symbol,
        chain: h.chain,
        side: 'buy' as const,
        amount: h.totalQuantity,
        price: h.avgEntryPrice,
        costBasis: h.totalCostBasis,
        tradeCount: h.tradeCount,
        firstBuyAt: h.firstBuyAt,
        lastBuyAt: h.lastBuyAt,
        status: 'aggregated',
      }));

    const history = allTrades.map(t => ({
      id: t.id,
      symbol: t.symbol,
      side: t.side,
      amountUsd: t.amountUsd,
      price: t.price,
      quantity: t.quantity,
      chain: t.chain,
      status: t.status,
      txHash: t.txHash,
      txUrl: t.txUrl,
      timestamp: t.timestamp,
    }));

    // Fetch real on-chain balances if in live mode
    let wallet: any = null;
    if (!config.dryRun) {
      try {
        const onChain = await getOnChainBalances();
        wallet = {
          publicKey: onChain.publicKey,
          sol: onChain.sol,
          tokens: onChain.tokens,
          viewUrl: `https://solscan.io/account/${onChain.publicKey}`,
        };
      } catch (e) {
        log.warn('Could not fetch on-chain balances');
      }
    }

    // Fetch EVM wallet balances
    let evmWallet: any = null;
    if (!config.dryRun) {
      try {
        const evmW = getLocalWallet();
        if (evmW) {
          const [baseUsdc, baseEth, arbUsdc, arbEth, hypeNative] = await Promise.all([
            getUsdcBalance(8453),
            getNativeBalance(8453),
            getUsdcBalance(42161),
            getNativeBalance(42161),
            getNativeBalance(998),  // HyperEVM native = HYPE
          ]);
          evmWallet = {
            address: evmW.address,
            chains: {
              base: { eth: baseEth, usdc: baseUsdc },
              arbitrum: { eth: arbEth, usdc: arbUsdc },
              hyperevm: { hype: hypeNative },
            },
          };
        }
      } catch (e) {
        log.warn('Could not fetch EVM balances');
      }
    }

    // Fetch Hyperliquid perps account
    let hyperliquid: any = null;
    try {
      const evmW = getLocalWallet();
      if (evmW) {
        const state = await hlExecutor.getAccountState(evmW.address);
        hyperliquid = {
          address: evmW.address,
          mainnet: config.hyperliquid.mainnet,
          equity: state.equity,
          available: state.available,
          positions: state.positions,
        };
      }
    } catch (e) {
      log.warn('Could not fetch Hyperliquid account state');
    }

    // Fetch HIP-3 xyz dex account
    let hip3: any = null;
    try {
      const evmW = getLocalWallet();
      if (evmW) {
        const state = await hlExecutor.getHip3AccountState(evmW.address);
        if (parseFloat(state.equity) > 0 || state.positions.length > 0) {
          hip3 = {
            address: evmW.address,
            dex: 'xyz',
            equity: state.equity,
            available: state.available,
            positions: state.positions,
          };
        }
      }
    } catch (e) {
      log.warn('Could not fetch HIP-3 account state');
    }

    return {
      totalTrades: allTrades.length,
      totalInvested,
      totalSold,
      positions: holdings,
      history,
      wallet,
      evmWallet,
      hyperliquid,
      hip3,
    };
  });

  // ── EVM WALLET INFO ──────────────────────────────────────────
  app.get('/api/v1/trade/evm-wallet', async () => {
    const wallet = getLocalWallet();
    if (!wallet) {
      return { error: 'No EVM_PRIVATE_KEY configured' };
    }

    const [baseUsdc, baseEth, arbUsdc, arbEth, polyUsdc, hypeNative] = await Promise.all([
      getUsdcBalance(8453),
      getNativeBalance(8453),
      getUsdcBalance(42161),
      getNativeBalance(42161),
      getUsdcBalance(137),
      getNativeBalance(998),  // HyperEVM native = HYPE
    ]);

    return {
      address: wallet.address,
      chains: {
        base: { eth: baseEth, usdc: baseUsdc, chainId: 8453 },
        arbitrum: { eth: arbEth, usdc: arbUsdc, chainId: 42161 },
        polygon: { usdc: polyUsdc, chainId: 137 },
        hyperevm: { hype: hypeNative, chainId: 998 },
      },
    };
  });

  // ── HYPERLIQUID PERPS ────────────────────────────────────────
  app.get('/api/v1/trade/perps/account', async () => {
    const wallet = getLocalWallet();
    if (!wallet) {
      return { error: 'No EVM_PRIVATE_KEY configured' };
    }

    try {
      const state = await hlExecutor.getAccountState(wallet.address);
      return {
        address: wallet.address,
        mainnet: config.hyperliquid.mainnet,
        ...state,
      };
    } catch (err: any) {
      return { error: err.message };
    }
  });

  app.get('/api/v1/trade/perps/assets', async () => {
    try {
      const assets = await hlExecutor.listAssets();
      const prices = await hlExecutor.getAllPrices();

      // Also fetch HIP-3 assets
      let hip3Assets: any[] = [];
      let hip3Prices: Record<string, string> = {};
      try {
        const hip3Meta = await hlExecutor.getHip3Meta();
        hip3Prices = await hlExecutor.getHip3Prices();
        hip3Assets = hip3Meta.universe.map(a => ({
          name: a.name,
          szDecimals: a.szDecimals,
          maxLeverage: a.maxLeverage,
          price: hip3Prices[a.name] ?? null,
          dex: 'xyz',
        }));
      } catch { /* HIP-3 not available */ }

      return {
        total: assets.length + hip3Assets.length,
        hip3Assets,  // US stocks, commodities, forex on xyz dex
        cryptoPerps: assets.filter(a => !a.isStock).slice(0, 50).map(a => ({
          ...a,
          price: prices[a.name] ?? null,
        })),
      };
    } catch (err: any) {
      return { error: err.message };
    }
  });

  app.get('/api/v1/trade/perps/prices', async () => {
    try {
      const prices = await hlExecutor.getAllPrices();
      // Fetch HIP-3 prices (US stocks, commodities, forex)
      let hip3Prices: Record<string, string> = {};
      try {
        hip3Prices = await hlExecutor.getHip3Prices();
      } catch { /* skip */ }
      return {
        hip3: hip3Prices,
        cryptoCount: Object.keys(prices).length,
        hip3Count: Object.keys(hip3Prices).length,
      };
    } catch (err: any) {
      return { error: err.message };
    }
  });

  // ── BRIDGE ───────────────────────────────────────────────────
  app.post<{ Body: { fromChainId: number; amount: string } }>('/api/v1/trade/bridge/to-hyperliquid', async (request, reply) => {
    const { fromChainId, amount } = request.body ?? {};
    if (!fromChainId || !amount) {
      reply.code(400).send({ error: 'fromChainId and amount are required' });
      return;
    }

    const result = await bridgeToHyperliquid({
      fromChainId,
      toChain: 'hyperliquid',
      token: 'USDC',
      amount,
    });

    if (!result.success) {
      reply.code(400).send(result);
      return;
    }

    return result;
  });

  // Spot sell HYPE for USDC on Hyperliquid
  app.post<{ Body: { amount?: number } }>('/api/v1/trade/spot/sell-hype', async (request, reply) => {
    const wallet = getLocalWallet();
    if (!wallet) {
      reply.code(400).send({ error: 'No EVM_PRIVATE_KEY configured' });
      return;
    }

    // Get HYPE spot balance
    const spotBalances = await hlExecutor.getSpotBalances(wallet.address);
    const hypeBalance = spotBalances.find(b => b.token === 'HYPE');
    const hypeAmount = request.body?.amount || parseFloat(hypeBalance?.total ?? '0');

    if (!hypeAmount || hypeAmount <= 0) {
      reply.code(400).send({ error: `No HYPE on Hyperliquid L1. Spot balance: ${hypeBalance?.total ?? '0'}` });
      return;
    }

    const result = await hlExecutor.spotSellHype(hypeAmount);
    if (!result.success) {
      reply.code(400).send(result);
      return;
    }

    return { ...result, amountHype: hypeAmount, usdcReceived: result.amountOut };
  });

  // Transfer HYPE from HyperEVM to Hyperliquid L1
  app.post<{ Body: { amount?: string } }>('/api/v1/trade/bridge/hype-to-l1', async (request, reply) => {
    const { amount } = request.body ?? {};

    const result = await transferHypeToL1(amount);
    if (!result.success) {
      reply.code(400).send(result);
      return;
    }

    return result;
  });

  // Transfer USDC between spot and perps on Hyperliquid
  app.post<{ Body: { amount?: number; toPerp?: boolean } }>('/api/v1/trade/spot/transfer-to-perps', async (request, reply) => {
    const { amount, toPerp = true } = request.body ?? {};

    // If no amount specified, transfer all spot USDC
    let transferAmount = amount;
    if (!transferAmount) {
      const wallet = getLocalWallet();
      if (wallet) {
        const spotBalances = await hlExecutor.getSpotBalances(wallet.address);
        const usdcBalance = spotBalances.find(b => b.token === 'USDC');
        transferAmount = usdcBalance ? parseFloat(usdcBalance.total) : 0;
      }
    }

    if (!transferAmount || transferAmount <= 0) {
      reply.code(400).send({ success: false, error: 'No USDC to transfer' });
      return;
    }

    const result = await hlExecutor.transferSpotToPerps(transferAmount, toPerp);
    if (!result.success) {
      reply.code(400).send(result);
      return;
    }

    return { ...result, amount: transferAmount, direction: toPerp ? 'spot→perps' : 'perps→spot' };
  });

  app.get('/api/v1/trade/bridge/balances', async () => {
    const wallet = getLocalWallet();
    if (!wallet) {
      return { error: 'No EVM_PRIVATE_KEY configured' };
    }

    const [baseUsdc, baseEth, arbUsdc, arbEth] = await Promise.all([
      getUsdcBalance(8453),
      getNativeBalance(8453),
      getUsdcBalance(42161),
      getNativeBalance(42161),
    ]);

    let hlEquity = '0';
    try {
      const state = await hlExecutor.getAccountState(wallet.address);
      hlEquity = state.equity;
    } catch { /* HL not funded yet */ }

    return {
      address: wallet.address,
      base: { eth: baseEth, usdc: baseUsdc },
      arbitrum: { eth: arbEth, usdc: arbUsdc },
      hyperliquid: { equity: hlEquity },
    };
  });
}
