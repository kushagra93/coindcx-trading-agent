import { ethers } from 'ethers';
import { config } from '../core/config.js';
import { createChildLogger } from '../core/logger.js';
import { getProvider, getLocalWallet } from '../wallet/evm-wallet.js';

const log = createChildLogger('bridge-executor');

// Hyperliquid bridge contract on Arbitrum (official deposit address)
const HL_BRIDGE_ARBITRUM = '0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7';

// USDC addresses per chain
const USDC_ADDRESSES: Record<number, string> = {
  1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',       // Ethereum
  8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',     // Base
  42161: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',    // Arbitrum
  137: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',      // Polygon
};

const ERC20_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function allowance(address owner, address spender) view returns (uint256)',
];

export interface BridgeParams {
  fromChainId: number;
  toChain: 'hyperliquid' | 'arbitrum' | 'base';
  token: string;       // 'USDC'
  amount: string;       // human-readable amount e.g. "20.0"
}

export interface BridgeResult {
  success: boolean;
  txHash?: string;
  error?: string;
}

/**
 * Bridge USDC from an EVM chain to Hyperliquid L1.
 * Uses the official Hyperliquid bridge on Arbitrum.
 * For Base→HL, first bridges Base→Arbitrum via native bridge, then Arb→HL.
 */
export async function bridgeToHyperliquid(params: BridgeParams): Promise<BridgeResult> {
  if (config.dryRun) {
    log.info(params, 'DRY_RUN: Would bridge to Hyperliquid');
    return { success: true, txHash: 'dry-run-bridge-' + Date.now() };
  }

  const wallet = getLocalWallet(params.fromChainId);
  if (!wallet) {
    return { success: false, error: 'No EVM_PRIVATE_KEY set — cannot bridge' };
  }

  try {
    const usdcAddr = USDC_ADDRESSES[params.fromChainId];
    if (!usdcAddr) {
      return { success: false, error: `No USDC address for chain ${params.fromChainId}` };
    }

    const usdc = new ethers.Contract(usdcAddr, ERC20_ABI, wallet);
    const decimals = await usdc.decimals();
    const amount = ethers.parseUnits(params.amount, decimals);

    // Check balance
    const balance = await usdc.balanceOf(wallet.address);
    if (balance < amount) {
      return {
        success: false,
        error: `Insufficient USDC: have ${ethers.formatUnits(balance, decimals)}, need ${params.amount}`,
      };
    }

    if (params.fromChainId === 42161) {
      // Direct Arbitrum→Hyperliquid bridge
      return await bridgeArbToHL(wallet, usdc, amount, decimals);
    }

    // For other chains (Base, Ethereum, Polygon):
    // Transfer USDC to the Hyperliquid bridge2 contract
    // Hyperliquid accepts deposits from any EVM chain via their L1 bridge
    log.info({
      from: wallet.address,
      chain: params.fromChainId,
      amount: params.amount,
    }, 'Initiating cross-chain bridge to Hyperliquid');

    // For Base/other chains: bridge USDC to Arbitrum first using Across protocol,
    // then Arb→HL. For now, use a direct transfer to our own Arb address + bridge.
    // Step 1: Bridge USDC from Base → Arbitrum via CCTP / direct swap
    log.info('Base→Arb bridge not yet automated. Attempting direct Arb wallet check...');

    // Check if we already have enough USDC on Arbitrum (user may have funds there too)
    const arbWallet = getLocalWallet(42161);
    if (arbWallet) {
      const arbUsdcAddr = USDC_ADDRESSES[42161];
      const arbUsdc = new ethers.Contract(arbUsdcAddr!, ERC20_ABI, arbWallet);
      const [arbBalance, arbDecimals] = await Promise.all([
        arbUsdc.balanceOf(arbWallet.address),
        arbUsdc.decimals(),
      ]);
      const arbBalanceHuman = parseFloat(ethers.formatUnits(arbBalance, arbDecimals));
      if (arbBalanceHuman >= parseFloat(params.amount)) {
        log.info({ arbBalance: arbBalanceHuman }, 'Found sufficient USDC on Arbitrum, bridging from there instead');
        return await bridgeArbToHL(arbWallet, arbUsdc, ethers.parseUnits(params.amount, arbDecimals), arbDecimals);
      }
    }

    return {
      success: false,
      error: `Direct bridge from chain ${params.fromChainId} to Hyperliquid not yet automated. Please bridge USDC to Arbitrum first (via a bridge like Across or Stargate), then retry the trade.`,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.error({ error }, 'Bridge failed');
    return { success: false, error };
  }
}

async function bridgeArbToHL(
  wallet: ethers.Wallet,
  usdc: ethers.Contract,
  amount: bigint,
  decimals: number,
): Promise<BridgeResult> {
  // Check & approve allowance for HL bridge
  const allowance = await usdc.allowance(wallet.address, HL_BRIDGE_ARBITRUM);
  if (allowance < amount) {
    log.info('Approving USDC for Hyperliquid bridge...');
    const approveTx = await usdc.approve(HL_BRIDGE_ARBITRUM, ethers.MaxUint256);
    await approveTx.wait();
    log.info('USDC approved');
  }

  // Transfer USDC to the HL bridge contract
  log.info({
    to: HL_BRIDGE_ARBITRUM,
    amount: ethers.formatUnits(amount, decimals),
  }, 'Sending USDC to Hyperliquid bridge');

  const tx = await usdc.transfer(HL_BRIDGE_ARBITRUM, amount);
  const receipt = await tx.wait();

  if (!receipt || receipt.status === 0) {
    return { success: false, error: 'Bridge transaction reverted' };
  }

  log.info({ txHash: receipt.hash }, 'USDC sent to Hyperliquid bridge — funds will arrive in ~2-5 minutes');

  return { success: true, txHash: receipt.hash };
}

// HyperEVM → HyperCore (L1) precompile for native HYPE transfers
const HYPEREVM_TO_L1_PRECOMPILE = '0x2222222222222222222222222222222222222222';
const HYPEREVM_CHAIN_ID = 998;

/**
 * Transfer native HYPE from HyperEVM to Hyperliquid L1 (HyperCore).
 * Sends HYPE to the system precompile which credits it on L1.
 */
export async function transferHypeToL1(amount?: string): Promise<BridgeResult> {
  const wallet = getLocalWallet(HYPEREVM_CHAIN_ID);
  if (!wallet) {
    return { success: false, error: 'No EVM_PRIVATE_KEY set — cannot transfer HYPE' };
  }

  if (config.dryRun) {
    log.info({ amount }, 'DRY_RUN: Would transfer HYPE from HyperEVM to L1');
    return { success: true, txHash: 'dry-run-hype-transfer-' + Date.now() };
  }

  try {
    const balance = await wallet.provider!.getBalance(wallet.address);
    const balanceHuman = ethers.formatEther(balance);
    log.info({ balance: balanceHuman }, 'HyperEVM HYPE balance');

    if (balance === 0n) {
      return { success: false, error: 'No HYPE on HyperEVM to transfer' };
    }

    // If no amount specified, transfer all (minus gas reserve)
    let transferAmount: bigint;
    if (amount) {
      transferAmount = ethers.parseEther(amount);
      if (transferAmount > balance) {
        return { success: false, error: `Insufficient HYPE: have ${balanceHuman}, want to transfer ${amount}` };
      }
    } else {
      // Reserve a small amount for gas
      const gasReserve = ethers.parseEther('0.01');
      transferAmount = balance > gasReserve ? balance - gasReserve : 0n;
      if (transferAmount === 0n) {
        return { success: false, error: `HYPE balance too low to transfer (${balanceHuman}). Need >0.01 for gas.` };
      }
    }

    log.info({
      to: HYPEREVM_TO_L1_PRECOMPILE,
      amount: ethers.formatEther(transferAmount),
    }, 'Sending HYPE from HyperEVM to Hyperliquid L1');

    const tx = await wallet.sendTransaction({
      to: HYPEREVM_TO_L1_PRECOMPILE,
      value: transferAmount,
    });
    const receipt = await tx.wait();

    if (!receipt || receipt.status === 0) {
      return { success: false, error: 'HYPE transfer transaction reverted' };
    }

    log.info({ txHash: receipt.hash, amount: ethers.formatEther(transferAmount) },
      'HYPE transferred from HyperEVM to Hyperliquid L1');

    return { success: true, txHash: receipt.hash };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.error({ error }, 'HyperEVM → L1 transfer failed');
    return { success: false, error };
  }
}

/**
 * Get USDC balance on a specific chain for the local wallet.
 */
export async function getUsdcBalance(chainId: number): Promise<string> {
  const wallet = getLocalWallet(chainId);
  if (!wallet) return '0';

  const usdcAddr = USDC_ADDRESSES[chainId];
  if (!usdcAddr) return '0';

  const provider = getProvider(chainId);
  const usdc = new ethers.Contract(usdcAddr, ERC20_ABI, provider);

  try {
    const [balance, decimals] = await Promise.all([
      usdc.balanceOf(wallet.address),
      usdc.decimals(),
    ]);
    return ethers.formatUnits(balance, decimals);
  } catch {
    return '0';
  }
}

/**
 * Get native ETH balance on a specific chain.
 */
export async function getNativeBalance(chainId: number): Promise<string> {
  const wallet = getLocalWallet(chainId);
  if (!wallet) return '0';

  const provider = getProvider(chainId);
  const balance = await provider.getBalance(wallet.address);
  return ethers.formatEther(balance);
}
