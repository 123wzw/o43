import { BitcoinRpcClient } from '../clients/bitcoin-rpc';
import { EthereumRpcClient } from '../clients/ethereum-rpc';
import { BitcoinListener } from '../listeners/bitcoin-listener';
import { EthereumListener } from '../listeners/ethereum-listener';
import { HtlcBitcoinContract } from '../contracts/htlc-bitcoin';
import { HtlcEthereumContract } from '../contracts/htlc-ethereum';
import { SwapAgreement, SwapRequest, SwapState, ListenerEvent } from '../types';
import { generateSecret, hashSecret, verifySecret, generateSwapId, currentTimestamp } from '../crypto';

const BITCOIN_LOCK_DURATION = 24;
const ETHEREUM_LOCK_DURATION = 12;
const REFUND_POLL_INTERVAL = 3000;
const REFUND_GRACE_PERIOD_BLOCKS = 6;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_INITIAL_DELAY_MS = 2000;
const RETRY_MAX_DELAY_MS = 30000;

export class AtomicSwapOrchestrator {
  public static BITCOIN_LOCK_DURATION = BITCOIN_LOCK_DURATION;
  public static ETHEREUM_LOCK_DURATION = ETHEREUM_LOCK_DURATION;
  public static REFUND_GRACE_PERIOD_BLOCKS = REFUND_GRACE_PERIOD_BLOCKS;
  public static DEFAULT_MAX_RETRIES = DEFAULT_MAX_RETRIES;
  private bitcoinClient: BitcoinRpcClient;
  private ethereumClient: EthereumRpcClient;
  private bitcoinListener: BitcoinListener;
  private ethereumListener: EthereumListener;
  private bitcoinHtlc: HtlcBitcoinContract;
  private ethereumHtlc: HtlcEthereumContract;
  private swaps: Map<string, SwapAgreement> = new Map();
  private secretToSwap: Map<string, string> = new Map();
  private hashLockToSwap: Map<string, string> = new Map();
  private refundTimers: Map<string, ReturnType<typeof setInterval>> = new Map();
  private isRunning: boolean = false;

  constructor(
    bitcoinClient: BitcoinRpcClient,
    ethereumClient: EthereumRpcClient
  ) {
    this.bitcoinClient = bitcoinClient;
    this.ethereumClient = ethereumClient;
    this.bitcoinListener = new BitcoinListener(bitcoinClient);
    this.ethereumListener = new EthereumListener(ethereumClient);
    this.bitcoinHtlc = new HtlcBitcoinContract(bitcoinClient);
    this.ethereumHtlc = new HtlcEthereumContract(ethereumClient);
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    await this.bitcoinListener.start();
    await this.ethereumListener.start();

    this.bitcoinListener.onEvent((event) => this.handleBitcoinEvent(event));
    this.ethereumListener.onEvent((event) => this.handleEthereumEvent(event));

    console.log('[Orchestrator] Started and listening for chain events');
  }

  async stop(): Promise<void> {
    this.isRunning = false;
    this.bitcoinListener.stop();
    this.ethereumListener.stop();

    for (const [swapId, timer] of this.refundTimers) {
      clearInterval(timer);
      this.refundTimers.delete(swapId);
    }

    console.log('[Orchestrator] Stopped');
  }

  async initiateSwap(request: SwapRequest, maxRetries: number = DEFAULT_MAX_RETRIES): Promise<SwapAgreement> {
    const swapId = generateSwapId();
    const secret = generateSecret();
    const hashLock = hashSecret(secret);

    const agreement: SwapAgreement = {
      swapId,
      secret,
      hashLock,
      bitcoinAmount: request.bitcoinAmount,
      ethereumAmount: request.ethereumAmount,
      initiatorBitcoinAddress: request.initiatorBitcoinAddress,
      responderBitcoinAddress: request.responderBitcoinAddress,
      initiatorEthereumAddress: request.initiatorEthereumAddress,
      responderEthereumAddress: request.responderEthereumAddress,
      bitcoinLockTxId: null,
      ethereumLockTxHash: null,
      bitcoinClaimTxId: null,
      ethereumClaimTxHash: null,
      bitcoinRefundTxId: null,
      ethereumRefundTxHash: null,
      state: 'INITIATED',
      bitcoinTimelock: 0,
      ethereumTimelock: 0,
      createdAt: currentTimestamp(),
      updatedAt: currentTimestamp(),
      lastActiveBlockBitcoin: 0,
      lastActiveBlockEthereum: 0,
      retryCount: 0,
      maxRetries,
      lastError: null,
      originalSwapId: null,
    };

    this.swaps.set(swapId, agreement);
    this.secretToSwap.set(secret, swapId);
    this.hashLockToSwap.set(hashLock, swapId);

    console.log(`[Orchestrator] Swap initiated: swapId=${swapId}, hashLock=${hashLock}`);

    try {
      await this.executeBitcoinLock(agreement);
    } catch (error) {
      console.log(`[Orchestrator] Error during Bitcoin lock, attempting rollback...`);
      await this.rollbackSwap(swapId, error);
      return this.retrySwap(agreement, request);
    }

    this.startRefundMonitor(swapId);

    return agreement;
  }

  private async executeBitcoinLock(agreement: SwapAgreement): Promise<void> {
    try {
      const { txid, timelock } = await this.bitcoinHtlc.lock(
        agreement.initiatorBitcoinAddress,
        agreement.responderBitcoinAddress,
        agreement.bitcoinAmount,
        agreement.hashLock,
        BITCOIN_LOCK_DURATION
      );

      agreement.bitcoinLockTxId = txid;
      agreement.bitcoinTimelock = timelock;
      agreement.state = 'LOCKED_ON_BITCOIN';
      agreement.updatedAt = currentTimestamp();

      console.log(`[Orchestrator] Bitcoin HTLC locked: swapId=${agreement.swapId}, txid=${txid}, timelock=${timelock}`);
    } catch (error) {
      agreement.state = 'FAILED';
      agreement.updatedAt = currentTimestamp();
      console.error(`[Orchestrator] Bitcoin lock failed: swapId=${agreement.swapId}`, error);
    }
  }

  private async handleBitcoinEvent(event: ListenerEvent): Promise<void> {
    const swapId = this.hashLockToSwap.get(event.hashLock);
    if (!swapId) return;

    const agreement = this.swaps.get(swapId);
    if (!agreement) return;

    console.log(`[Orchestrator] Bitcoin event: type=${event.type}, swapId=${swapId}`);

    switch (event.type) {
      case 'lock':
        if (agreement.state === 'INITIATED') {
          agreement.state = 'LOCKED_ON_BITCOIN';
          agreement.bitcoinLockTxId = event.txId;
          agreement.updatedAt = currentTimestamp();
        }
        break;

      case 'claim':
        if (event.secret) {
          agreement.bitcoinClaimTxId = event.txId;
          agreement.state = 'CLAIMED_ON_BITCOIN';
          agreement.updatedAt = currentTimestamp();
          console.log(`[Orchestrator] Bitcoin claimed with secret: ${event.secret}`);
          this.cancelRefundMonitor(swapId);
        }
        break;

      case 'refund':
        agreement.bitcoinRefundTxId = event.txId;
        agreement.state = 'REFUNDED_BITCOIN';
        agreement.updatedAt = currentTimestamp();
        this.cancelRefundMonitor(swapId);
        console.log(`[Orchestrator] Bitcoin refunded: swapId=${swapId}`);
        break;
    }
  }

  private async handleEthereumEvent(event: ListenerEvent): Promise<void> {
    const swapId = this.hashLockToSwap.get(event.hashLock);
    if (!swapId) return;

    const agreement = this.swaps.get(swapId);
    if (!agreement) return;

    console.log(`[Orchestrator] Ethereum event: type=${event.type}, swapId=${swapId}`);

    switch (event.type) {
      case 'lock':
        if (agreement.state === 'LOCKED_ON_BITCOIN') {
          agreement.state = 'LOCKED_ON_ETHEREUM';
          agreement.ethereumLockTxHash = event.txId;
          agreement.updatedAt = currentTimestamp();
        }
        break;

      case 'claim':
        if (event.secret) {
          agreement.ethereumClaimTxHash = event.txId;
          agreement.state = 'SECRET_REVEALED';
          agreement.updatedAt = currentTimestamp();
          console.log(`[Orchestrator] Ethereum claimed with secret revealed: ${event.secret}`);

          await this.claimBitcoinWithSecret(swapId, event.secret);
        }
        break;

      case 'refund':
        agreement.ethereumRefundTxHash = event.txId;
        agreement.state = 'REFUNDED_ETHEREUM';
        agreement.updatedAt = currentTimestamp();
        console.log(`[Orchestrator] Ethereum refunded: swapId=${swapId}`);
        break;
    }
  }

  async claimEthereumWithSecret(swapId: string, secret: string): Promise<string> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) throw new Error(`Swap not found: ${swapId}`);
    if (!agreement.ethereumLockTxHash) throw new Error('Ethereum HTLC not locked yet');
    if (!verifySecret(secret, agreement.hashLock)) {
      throw new Error('Secret does not match hashLock');
    }

    const claimTxHash = await this.ethereumHtlc.claim(
      agreement.ethereumLockTxHash,
      secret
    );

    agreement.ethereumClaimTxHash = claimTxHash;
    agreement.state = 'SECRET_REVEALED';
    agreement.updatedAt = currentTimestamp();

    console.log(`[Orchestrator] Initiator claimed Ethereum HTLC: swapId=${swapId}, secret=${secret}`);

    return claimTxHash;
  }

  private async claimBitcoinWithSecret(swapId: string, secret: string): Promise<void> {
    const agreement = this.swaps.get(swapId);
    if (!agreement || !agreement.bitcoinLockTxId) return;

    try {
      const claimTxId = await this.bitcoinHtlc.claim(
        agreement.bitcoinLockTxId,
        secret
      );

      agreement.bitcoinClaimTxId = claimTxId;
      agreement.state = 'COMPLETED';
      agreement.updatedAt = currentTimestamp();

      this.cancelRefundMonitor(swapId);

      console.log(`[Orchestrator] Responder claimed Bitcoin HTLC: swapId=${swapId}, secret=${secret}`);
    } catch (error) {
      console.error(`[Orchestrator] Bitcoin claim failed: swapId=${swapId}`, error);
    }
  }

  async responderClaimBitcoin(swapId: string, secret: string): Promise<string> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) throw new Error(`Swap not found: ${swapId}`);
    if (!agreement.bitcoinLockTxId) throw new Error('Bitcoin HTLC not locked yet');

    if (!verifySecret(secret, agreement.hashLock)) {
      throw new Error('Secret does not match hashLock');
    }

    const claimTxId = await this.bitcoinHtlc.claim(
      agreement.bitcoinLockTxId,
      secret
    );

    agreement.bitcoinClaimTxId = claimTxId;
    agreement.state = 'COMPLETED';
    agreement.updatedAt = currentTimestamp();

    this.cancelRefundMonitor(swapId);

    console.log(`[Orchestrator] Responder claimed Bitcoin HTLC: swapId=${swapId}`);
    return claimTxId;
  }

  private startRefundMonitor(swapId: string): void {
    if (this.refundTimers.has(swapId)) return;

    const timer = setInterval(async () => {
      await this.checkAndRefund(swapId);
    }, REFUND_POLL_INTERVAL);

    this.refundTimers.set(swapId, timer);
    console.log(`[Orchestrator] Refund monitor started for swap: ${swapId}`);
  }

  private cancelRefundMonitor(swapId: string): void {
    const timer = this.refundTimers.get(swapId);
    if (timer) {
      clearInterval(timer);
      this.refundTimers.delete(swapId);
      console.log(`[Orchestrator] Refund monitor cancelled for swap: ${swapId}`);
    }
  }

  private async checkAndRefund(swapId: string): Promise<void> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) return;

    const terminalStates: SwapState[] = ['COMPLETED', 'REFUNDED_BITCOIN', 'REFUNDED_ETHEREUM', 'FAILED'];
    if (terminalStates.includes(agreement.state)) {
      this.cancelRefundMonitor(swapId);
      return;
    }

    if (agreement.state === 'SECRET_REVEALED' || agreement.state === 'CLAIMED_ON_BITCOIN' || agreement.state === 'CLAIMED_ON_ETHEREUM') {
      console.log(`[Orchestrator] Refund skipped for ${swapId}: secret revealed or partially claimed, waiting for completion`);
      return;
    }

    const bitcoinBlockHeight = await this.bitcoinHtlc.getBlockHeight();
    const ethereumBlockNumber = await this.ethereumHtlc.getBlockNumber();

    if (agreement.bitcoinLockTxId && !agreement.bitcoinRefundTxId && !agreement.bitcoinClaimTxId) {
      const bitcoinExpired = await this.bitcoinHtlc.isTimelockExpired(agreement.hashLock);
      if (bitcoinExpired) {
        const safeToRefund = await this.validateRefundSafety(
          swapId,
          'bitcoin',
          bitcoinBlockHeight,
          ethereumBlockNumber
        );

        if (safeToRefund) {
          try {
            const refundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
            agreement.bitcoinRefundTxId = refundTxId;
            agreement.state = 'REFUNDED_BITCOIN';
            agreement.updatedAt = currentTimestamp();
            console.log(`[Orchestrator] Bitcoin auto-refund executed: swapId=${swapId}, refundTxId=${refundTxId}`);
          } catch (err) {
            console.error(`[Orchestrator] Bitcoin refund failed: swapId=${swapId}`, err);
          }
        } else {
          console.log(`[Orchestrator] Bitcoin refund deferred for ${swapId}: cross-chain activity detected or within grace period`);
        }
      }
    }

    if (agreement.ethereumLockTxHash && !agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
      const ethereumExpired = await this.ethereumHtlc.isTimelockExpired(agreement.hashLock);
      if (ethereumExpired) {
        const safeToRefund = await this.validateRefundSafety(
          swapId,
          'ethereum',
          bitcoinBlockHeight,
          ethereumBlockNumber
        );

        if (safeToRefund) {
          try {
            const refundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
            agreement.ethereumRefundTxHash = refundTxHash;
            agreement.state = 'REFUNDED_ETHEREUM';
            agreement.updatedAt = currentTimestamp();
            console.log(`[Orchestrator] Ethereum auto-refund executed: swapId=${swapId}, refundTxHash=${refundTxHash}`);
          } catch (err) {
            console.error(`[Orchestrator] Ethereum refund failed: swapId=${swapId}`, err);
          }
        } else {
          console.log(`[Orchestrator] Ethereum refund deferred for ${swapId}: cross-chain activity detected or within grace period`);
        }
      }
    }
  }

  private async validateRefundSafety(
    swapId: string,
    refundChain: 'bitcoin' | 'ethereum',
    bitcoinBlockHeight: number,
    ethereumBlockNumber: number
  ): Promise<boolean> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) return false;

    if (agreement.state === 'SECRET_REVEALED' || agreement.state === 'CLAIMED_ON_ETHEREUM' || agreement.state === 'CLAIMED_ON_BITCOIN') {
      console.log(`[Orchestrator] Safety check failed for ${swapId}: swap state indicates secret revealed`);
      return false;
    }

    const ethereumContract = this.ethereumHtlc.getContract(agreement.hashLock);
    if (ethereumContract && (ethereumContract.isClaimed || ethereumContract.secret)) {
      console.log(`[Orchestrator] Safety check failed for ${swapId}: Ethereum HTLC already claimed or secret revealed on-chain`);
      return false;
    }

    const bitcoinContract = this.bitcoinHtlc.getContract(agreement.hashLock);
    if (bitcoinContract && (bitcoinContract.isClaimed || bitcoinContract.secret)) {
      console.log(`[Orchestrator] Safety check failed for ${swapId}: Bitcoin HTLC already claimed or secret revealed on-chain`);
      return false;
    }

    if (refundChain === 'bitcoin') {
      const gracePeriodEnd = agreement.bitcoinTimelock + REFUND_GRACE_PERIOD_BLOCKS;
      if (bitcoinBlockHeight < gracePeriodEnd) {
        console.log(`[Orchestrator] Safety check: Bitcoin within grace period (${bitcoinBlockHeight}/${gracePeriodEnd}), waiting...`);
        return false;
      }
    } else {
      const gracePeriodEnd = agreement.ethereumTimelock + REFUND_GRACE_PERIOD_BLOCKS;
      if (ethereumBlockNumber < gracePeriodEnd) {
        console.log(`[Orchestrator] Safety check: Ethereum within grace period (${ethereumBlockNumber}/${gracePeriodEnd}), waiting...`);
        return false;
      }
    }

    console.log(`[Orchestrator] Safety check passed for ${swapId} on ${refundChain}`);
    return true;
  }

  async manualRefundBitcoin(swapId: string): Promise<string> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) throw new Error(`Swap not found: ${swapId}`);
    if (!agreement.bitcoinLockTxId) throw new Error('No Bitcoin lock transaction');

    const refundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
    agreement.bitcoinRefundTxId = refundTxId;

    if (!agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
      agreement.state = 'REFUNDED_BITCOIN';
    } else {
      agreement.state = 'FAILED';
    }
    agreement.updatedAt = currentTimestamp();

    this.cancelRefundMonitor(swapId);
    console.log(`[Orchestrator] Manual Bitcoin refund: swapId=${swapId}`);
    return refundTxId;
  }

  async manualRefundEthereum(swapId: string): Promise<string> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) throw new Error(`Swap not found: ${swapId}`);
    if (!agreement.ethereumLockTxHash) throw new Error('No Ethereum lock transaction');

    const refundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
    agreement.ethereumRefundTxHash = refundTxHash;

    if (!agreement.bitcoinRefundTxId && !agreement.bitcoinClaimTxId) {
      agreement.state = 'REFUNDED_ETHEREUM';
    } else {
      agreement.state = 'FAILED';
    }
    agreement.updatedAt = currentTimestamp();

    console.log(`[Orchestrator] Manual Ethereum refund: swapId=${swapId}`);
    return refundTxHash;
  }

  async rollbackSwap(swapId: string, error: unknown): Promise<void> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) return;

    const errorMsg = error instanceof Error ? error.message : String(error);
    agreement.state = 'ROLLING_BACK';
    agreement.lastError = errorMsg;
    agreement.updatedAt = currentTimestamp();

    console.log(`[Orchestrator] Starting rollback for swap ${swapId}. Reason: ${errorMsg}`);

    if (agreement.ethereumLockTxHash && !agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
      try {
        console.log(`[Orchestrator] Rolling back Ethereum HTLC for swap ${swapId}...`);
        agreement.ethereumRefundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
        console.log(`[Orchestrator] Ethereum HTLC rolled back for swap ${swapId}`);
      } catch (rollbackError) {
        console.error(`[Orchestrator] Failed to rollback Ethereum HTLC for swap ${swapId}:`, rollbackError);
      }
    }

    if (agreement.bitcoinLockTxId && !agreement.bitcoinRefundTxId && !agreement.bitcoinClaimTxId) {
      try {
        console.log(`[Orchestrator] Rolling back Bitcoin HTLC for swap ${swapId}...`);
        agreement.bitcoinRefundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
        console.log(`[Orchestrator] Bitcoin HTLC rolled back for swap ${swapId}`);
      } catch (rollbackError) {
        console.error(`[Orchestrator] Failed to rollback Bitcoin HTLC for swap ${swapId}:`, rollbackError);
      }
    }

    this.cancelRefundMonitor(swapId);

    agreement.state = 'FAILED';
    agreement.updatedAt = currentTimestamp();
    console.log(`[Orchestrator] Rollback completed for swap ${swapId}`);
  }

  private async retrySwap(failedAgreement: SwapAgreement, originalRequest: SwapRequest): Promise<SwapAgreement> {
    if (failedAgreement.retryCount >= failedAgreement.maxRetries) {
      console.log(`[Orchestrator] Max retries exceeded for original swap ${failedAgreement.originalSwapId || failedAgreement.swapId}`);
      throw new Error(`Max retries (${failedAgreement.maxRetries}) exceeded: ${failedAgreement.lastError}`);
    }

    const delay = this.calculateRetryDelay(failedAgreement.retryCount);
    console.log(`[Orchestrator] Scheduling retry ${failedAgreement.retryCount + 1}/${failedAgreement.maxRetries} in ${delay}ms...`);

    await this.sleep(delay);

    const newSwapId = generateSwapId();
    const newSecret = generateSecret();
    const newHashLock = hashSecret(newSecret);

    const newAgreement: SwapAgreement = {
      ...failedAgreement,
      swapId: newSwapId,
      secret: newSecret,
      hashLock: newHashLock,
      bitcoinLockTxId: null,
      ethereumLockTxHash: null,
      bitcoinClaimTxId: null,
      ethereumClaimTxHash: null,
      bitcoinRefundTxId: null,
      ethereumRefundTxHash: null,
      state: 'RETRYING',
      bitcoinTimelock: 0,
      ethereumTimelock: 0,
      createdAt: currentTimestamp(),
      updatedAt: currentTimestamp(),
      lastActiveBlockBitcoin: 0,
      lastActiveBlockEthereum: 0,
      retryCount: failedAgreement.retryCount + 1,
      originalSwapId: failedAgreement.originalSwapId || failedAgreement.swapId,
      lastError: null,
    };

    this.swaps.set(newSwapId, newAgreement);
    this.secretToSwap.set(newSecret, newSwapId);
    this.hashLockToSwap.set(newHashLock, newSwapId);

    console.log(`[Orchestrator] Retry swap created: ${newSwapId} (retry ${newAgreement.retryCount}/${newAgreement.maxRetries})`);

    try {
      await this.executeBitcoinLock(newAgreement);
    } catch (retryError) {
      console.log(`[Orchestrator] Error during retry Bitcoin lock, attempting rollback...`);
      await this.rollbackSwap(newSwapId, retryError);
      return this.retrySwap(newAgreement, originalRequest);
    }

    this.startRefundMonitor(newSwapId);

    return newAgreement;
  }

  private calculateRetryDelay(retryCount: number): number {
    const delay = RETRY_INITIAL_DELAY_MS * Math.pow(2, retryCount);
    return Math.min(delay, RETRY_MAX_DELAY_MS);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async executeEthereumLock(swapId: string): Promise<void> {
    const agreement = this.swaps.get(swapId);
    if (!agreement) throw new Error(`Swap not found: ${swapId}`);
    if (agreement.state !== 'LOCKED_ON_BITCOIN') {
      throw new Error(`Invalid swap state for Ethereum lock: ${agreement.state}`);
    }

    try {
      const { txHash, timelock } = await this.ethereumHtlc.lock(
        agreement.responderEthereumAddress,
        agreement.initiatorEthereumAddress,
        agreement.ethereumAmount,
        agreement.hashLock,
        ETHEREUM_LOCK_DURATION
      );

      agreement.ethereumLockTxHash = txHash;
      agreement.ethereumTimelock = timelock;
      agreement.state = 'LOCKED_ON_ETHEREUM';
      agreement.updatedAt = currentTimestamp();

      console.log(`[Orchestrator] Ethereum HTLC locked: swapId=${swapId}, txHash=${txHash}, timelock=${timelock}`);
    } catch (error) {
      console.error(`[Orchestrator] Ethereum lock failed: swapId=${swapId}`, error);
      await this.rollbackSwap(swapId, error);
      throw error;
    }
  }

  getSwap(swapId: string): SwapAgreement | undefined {
    return this.swaps.get(swapId);
  }

  getSwapByHashLock(hashLock: string): SwapAgreement | undefined {
    const swapId = this.hashLockToSwap.get(hashLock);
    return swapId ? this.swaps.get(swapId) : undefined;
  }

  getAllSwaps(): SwapAgreement[] {
    return Array.from(this.swaps.values());
  }

  getSwapSecret(swapId: string): string | undefined {
    const agreement = this.swaps.get(swapId);
    return agreement?.secret;
  }
}
