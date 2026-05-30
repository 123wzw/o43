"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AtomicSwapOrchestrator = void 0;
const bitcoin_listener_1 = require("../listeners/bitcoin-listener");
const ethereum_listener_1 = require("../listeners/ethereum-listener");
const htlc_bitcoin_1 = require("../contracts/htlc-bitcoin");
const htlc_ethereum_1 = require("../contracts/htlc-ethereum");
const crypto_1 = require("../crypto");
const BITCOIN_LOCK_DURATION = 24;
const ETHEREUM_LOCK_DURATION = 12;
const REFUND_POLL_INTERVAL = 3000;
const REFUND_GRACE_PERIOD_BLOCKS = 6;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_INITIAL_DELAY_MS = 2000;
const RETRY_MAX_DELAY_MS = 30000;
class AtomicSwapOrchestrator {
    constructor(bitcoinClient, ethereumClient) {
        this.swaps = new Map();
        this.secretToSwap = new Map();
        this.hashLockToSwap = new Map();
        this.refundTimers = new Map();
        this.isRunning = false;
        this.bitcoinClient = bitcoinClient;
        this.ethereumClient = ethereumClient;
        this.bitcoinListener = new bitcoin_listener_1.BitcoinListener(bitcoinClient);
        this.ethereumListener = new ethereum_listener_1.EthereumListener(ethereumClient);
        this.bitcoinHtlc = new htlc_bitcoin_1.HtlcBitcoinContract(bitcoinClient);
        this.ethereumHtlc = new htlc_ethereum_1.HtlcEthereumContract(ethereumClient);
    }
    async start() {
        if (this.isRunning)
            return;
        this.isRunning = true;
        await this.bitcoinListener.start();
        await this.ethereumListener.start();
        this.bitcoinListener.onEvent((event) => this.handleBitcoinEvent(event));
        this.ethereumListener.onEvent((event) => this.handleEthereumEvent(event));
        console.log('[Orchestrator] Started and listening for chain events');
    }
    async stop() {
        this.isRunning = false;
        this.bitcoinListener.stop();
        this.ethereumListener.stop();
        for (const [swapId, timer] of this.refundTimers) {
            clearInterval(timer);
            this.refundTimers.delete(swapId);
        }
        console.log('[Orchestrator] Stopped');
    }
    async initiateSwap(request, maxRetries = DEFAULT_MAX_RETRIES) {
        const swapId = (0, crypto_1.generateSwapId)();
        const secret = (0, crypto_1.generateSecret)();
        const hashLock = (0, crypto_1.hashSecret)(secret);
        const agreement = {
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
            createdAt: (0, crypto_1.currentTimestamp)(),
            updatedAt: (0, crypto_1.currentTimestamp)(),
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
        }
        catch (error) {
            console.log(`[Orchestrator] Error during Bitcoin lock, attempting rollback...`);
            await this.rollbackSwap(swapId, error);
            return this.retrySwap(agreement, request);
        }
        this.startRefundMonitor(swapId);
        return agreement;
    }
    async executeBitcoinLock(agreement) {
        try {
            const { txid, timelock } = await this.bitcoinHtlc.lock(agreement.initiatorBitcoinAddress, agreement.responderBitcoinAddress, agreement.bitcoinAmount, agreement.hashLock, BITCOIN_LOCK_DURATION);
            agreement.bitcoinLockTxId = txid;
            agreement.bitcoinTimelock = timelock;
            agreement.state = 'LOCKED_ON_BITCOIN';
            agreement.updatedAt = (0, crypto_1.currentTimestamp)();
            console.log(`[Orchestrator] Bitcoin HTLC locked: swapId=${agreement.swapId}, txid=${txid}, timelock=${timelock}`);
        }
        catch (error) {
            agreement.state = 'FAILED';
            agreement.updatedAt = (0, crypto_1.currentTimestamp)();
            console.error(`[Orchestrator] Bitcoin lock failed: swapId=${agreement.swapId}`, error);
        }
    }
    async handleBitcoinEvent(event) {
        const swapId = this.hashLockToSwap.get(event.hashLock);
        if (!swapId)
            return;
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            return;
        console.log(`[Orchestrator] Bitcoin event: type=${event.type}, swapId=${swapId}`);
        switch (event.type) {
            case 'lock':
                if (agreement.state === 'INITIATED') {
                    agreement.state = 'LOCKED_ON_BITCOIN';
                    agreement.bitcoinLockTxId = event.txId;
                    agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                }
                break;
            case 'claim':
                if (event.secret) {
                    agreement.bitcoinClaimTxId = event.txId;
                    agreement.state = 'CLAIMED_ON_BITCOIN';
                    agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                    console.log(`[Orchestrator] Bitcoin claimed with secret: ${event.secret}`);
                    this.cancelRefundMonitor(swapId);
                }
                break;
            case 'refund':
                agreement.bitcoinRefundTxId = event.txId;
                agreement.state = 'REFUNDED_BITCOIN';
                agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                this.cancelRefundMonitor(swapId);
                console.log(`[Orchestrator] Bitcoin refunded: swapId=${swapId}`);
                break;
        }
    }
    async handleEthereumEvent(event) {
        const swapId = this.hashLockToSwap.get(event.hashLock);
        if (!swapId)
            return;
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            return;
        console.log(`[Orchestrator] Ethereum event: type=${event.type}, swapId=${swapId}`);
        switch (event.type) {
            case 'lock':
                if (agreement.state === 'LOCKED_ON_BITCOIN') {
                    agreement.state = 'LOCKED_ON_ETHEREUM';
                    agreement.ethereumLockTxHash = event.txId;
                    agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                }
                break;
            case 'claim':
                if (event.secret) {
                    agreement.ethereumClaimTxHash = event.txId;
                    agreement.state = 'SECRET_REVEALED';
                    agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                    console.log(`[Orchestrator] Ethereum claimed with secret revealed: ${event.secret}`);
                    await this.claimBitcoinWithSecret(swapId, event.secret);
                }
                break;
            case 'refund':
                agreement.ethereumRefundTxHash = event.txId;
                agreement.state = 'REFUNDED_ETHEREUM';
                agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                console.log(`[Orchestrator] Ethereum refunded: swapId=${swapId}`);
                break;
        }
    }
    async claimEthereumWithSecret(swapId, secret) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            throw new Error(`Swap not found: ${swapId}`);
        if (!agreement.ethereumLockTxHash)
            throw new Error('Ethereum HTLC not locked yet');
        if (!(0, crypto_1.verifySecret)(secret, agreement.hashLock)) {
            throw new Error('Secret does not match hashLock');
        }
        const claimTxHash = await this.ethereumHtlc.claim(agreement.ethereumLockTxHash, secret);
        agreement.ethereumClaimTxHash = claimTxHash;
        agreement.state = 'SECRET_REVEALED';
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        console.log(`[Orchestrator] Initiator claimed Ethereum HTLC: swapId=${swapId}, secret=${secret}`);
        return claimTxHash;
    }
    async claimBitcoinWithSecret(swapId, secret) {
        const agreement = this.swaps.get(swapId);
        if (!agreement || !agreement.bitcoinLockTxId)
            return;
        try {
            const claimTxId = await this.bitcoinHtlc.claim(agreement.bitcoinLockTxId, secret);
            agreement.bitcoinClaimTxId = claimTxId;
            agreement.state = 'COMPLETED';
            agreement.updatedAt = (0, crypto_1.currentTimestamp)();
            this.cancelRefundMonitor(swapId);
            console.log(`[Orchestrator] Responder claimed Bitcoin HTLC: swapId=${swapId}, secret=${secret}`);
        }
        catch (error) {
            console.error(`[Orchestrator] Bitcoin claim failed: swapId=${swapId}`, error);
        }
    }
    async responderClaimBitcoin(swapId, secret) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            throw new Error(`Swap not found: ${swapId}`);
        if (!agreement.bitcoinLockTxId)
            throw new Error('Bitcoin HTLC not locked yet');
        if (!(0, crypto_1.verifySecret)(secret, agreement.hashLock)) {
            throw new Error('Secret does not match hashLock');
        }
        const claimTxId = await this.bitcoinHtlc.claim(agreement.bitcoinLockTxId, secret);
        agreement.bitcoinClaimTxId = claimTxId;
        agreement.state = 'COMPLETED';
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        this.cancelRefundMonitor(swapId);
        console.log(`[Orchestrator] Responder claimed Bitcoin HTLC: swapId=${swapId}`);
        return claimTxId;
    }
    startRefundMonitor(swapId) {
        if (this.refundTimers.has(swapId))
            return;
        const timer = setInterval(async () => {
            await this.checkAndRefund(swapId);
        }, REFUND_POLL_INTERVAL);
        this.refundTimers.set(swapId, timer);
        console.log(`[Orchestrator] Refund monitor started for swap: ${swapId}`);
    }
    cancelRefundMonitor(swapId) {
        const timer = this.refundTimers.get(swapId);
        if (timer) {
            clearInterval(timer);
            this.refundTimers.delete(swapId);
            console.log(`[Orchestrator] Refund monitor cancelled for swap: ${swapId}`);
        }
    }
    async checkAndRefund(swapId) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            return;
        const terminalStates = ['COMPLETED', 'REFUNDED_BITCOIN', 'REFUNDED_ETHEREUM', 'FAILED'];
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
                const safeToRefund = await this.validateRefundSafety(swapId, 'bitcoin', bitcoinBlockHeight, ethereumBlockNumber);
                if (safeToRefund) {
                    try {
                        const refundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
                        agreement.bitcoinRefundTxId = refundTxId;
                        agreement.state = 'REFUNDED_BITCOIN';
                        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                        console.log(`[Orchestrator] Bitcoin auto-refund executed: swapId=${swapId}, refundTxId=${refundTxId}`);
                    }
                    catch (err) {
                        console.error(`[Orchestrator] Bitcoin refund failed: swapId=${swapId}`, err);
                    }
                }
                else {
                    console.log(`[Orchestrator] Bitcoin refund deferred for ${swapId}: cross-chain activity detected or within grace period`);
                }
            }
        }
        if (agreement.ethereumLockTxHash && !agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
            const ethereumExpired = await this.ethereumHtlc.isTimelockExpired(agreement.hashLock);
            if (ethereumExpired) {
                const safeToRefund = await this.validateRefundSafety(swapId, 'ethereum', bitcoinBlockHeight, ethereumBlockNumber);
                if (safeToRefund) {
                    try {
                        const refundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
                        agreement.ethereumRefundTxHash = refundTxHash;
                        agreement.state = 'REFUNDED_ETHEREUM';
                        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
                        console.log(`[Orchestrator] Ethereum auto-refund executed: swapId=${swapId}, refundTxHash=${refundTxHash}`);
                    }
                    catch (err) {
                        console.error(`[Orchestrator] Ethereum refund failed: swapId=${swapId}`, err);
                    }
                }
                else {
                    console.log(`[Orchestrator] Ethereum refund deferred for ${swapId}: cross-chain activity detected or within grace period`);
                }
            }
        }
    }
    async validateRefundSafety(swapId, refundChain, bitcoinBlockHeight, ethereumBlockNumber) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            return false;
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
        }
        else {
            const gracePeriodEnd = agreement.ethereumTimelock + REFUND_GRACE_PERIOD_BLOCKS;
            if (ethereumBlockNumber < gracePeriodEnd) {
                console.log(`[Orchestrator] Safety check: Ethereum within grace period (${ethereumBlockNumber}/${gracePeriodEnd}), waiting...`);
                return false;
            }
        }
        console.log(`[Orchestrator] Safety check passed for ${swapId} on ${refundChain}`);
        return true;
    }
    async manualRefundBitcoin(swapId) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            throw new Error(`Swap not found: ${swapId}`);
        if (!agreement.bitcoinLockTxId)
            throw new Error('No Bitcoin lock transaction');
        const refundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
        agreement.bitcoinRefundTxId = refundTxId;
        if (!agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
            agreement.state = 'REFUNDED_BITCOIN';
        }
        else {
            agreement.state = 'FAILED';
        }
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        this.cancelRefundMonitor(swapId);
        console.log(`[Orchestrator] Manual Bitcoin refund: swapId=${swapId}`);
        return refundTxId;
    }
    async manualRefundEthereum(swapId) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            throw new Error(`Swap not found: ${swapId}`);
        if (!agreement.ethereumLockTxHash)
            throw new Error('No Ethereum lock transaction');
        const refundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
        agreement.ethereumRefundTxHash = refundTxHash;
        if (!agreement.bitcoinRefundTxId && !agreement.bitcoinClaimTxId) {
            agreement.state = 'REFUNDED_ETHEREUM';
        }
        else {
            agreement.state = 'FAILED';
        }
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        console.log(`[Orchestrator] Manual Ethereum refund: swapId=${swapId}`);
        return refundTxHash;
    }
    async rollbackSwap(swapId, error) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            return;
        const errorMsg = error instanceof Error ? error.message : String(error);
        agreement.state = 'ROLLING_BACK';
        agreement.lastError = errorMsg;
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        console.log(`[Orchestrator] Starting rollback for swap ${swapId}. Reason: ${errorMsg}`);
        if (agreement.ethereumLockTxHash && !agreement.ethereumRefundTxHash && !agreement.ethereumClaimTxHash) {
            try {
                console.log(`[Orchestrator] Rolling back Ethereum HTLC for swap ${swapId}...`);
                agreement.ethereumRefundTxHash = await this.ethereumHtlc.refund(agreement.ethereumLockTxHash);
                console.log(`[Orchestrator] Ethereum HTLC rolled back for swap ${swapId}`);
            }
            catch (rollbackError) {
                console.error(`[Orchestrator] Failed to rollback Ethereum HTLC for swap ${swapId}:`, rollbackError);
            }
        }
        if (agreement.bitcoinLockTxId && !agreement.bitcoinRefundTxId && !agreement.bitcoinClaimTxId) {
            try {
                console.log(`[Orchestrator] Rolling back Bitcoin HTLC for swap ${swapId}...`);
                agreement.bitcoinRefundTxId = await this.bitcoinHtlc.refund(agreement.bitcoinLockTxId);
                console.log(`[Orchestrator] Bitcoin HTLC rolled back for swap ${swapId}`);
            }
            catch (rollbackError) {
                console.error(`[Orchestrator] Failed to rollback Bitcoin HTLC for swap ${swapId}:`, rollbackError);
            }
        }
        this.cancelRefundMonitor(swapId);
        agreement.state = 'FAILED';
        agreement.updatedAt = (0, crypto_1.currentTimestamp)();
        console.log(`[Orchestrator] Rollback completed for swap ${swapId}`);
    }
    async retrySwap(failedAgreement, originalRequest) {
        if (failedAgreement.retryCount >= failedAgreement.maxRetries) {
            console.log(`[Orchestrator] Max retries exceeded for original swap ${failedAgreement.originalSwapId || failedAgreement.swapId}`);
            throw new Error(`Max retries (${failedAgreement.maxRetries}) exceeded: ${failedAgreement.lastError}`);
        }
        const delay = this.calculateRetryDelay(failedAgreement.retryCount);
        console.log(`[Orchestrator] Scheduling retry ${failedAgreement.retryCount + 1}/${failedAgreement.maxRetries} in ${delay}ms...`);
        await this.sleep(delay);
        const newSwapId = (0, crypto_1.generateSwapId)();
        const newSecret = (0, crypto_1.generateSecret)();
        const newHashLock = (0, crypto_1.hashSecret)(newSecret);
        const newAgreement = {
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
            createdAt: (0, crypto_1.currentTimestamp)(),
            updatedAt: (0, crypto_1.currentTimestamp)(),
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
        }
        catch (retryError) {
            console.log(`[Orchestrator] Error during retry Bitcoin lock, attempting rollback...`);
            await this.rollbackSwap(newSwapId, retryError);
            return this.retrySwap(newAgreement, originalRequest);
        }
        this.startRefundMonitor(newSwapId);
        return newAgreement;
    }
    calculateRetryDelay(retryCount) {
        const delay = RETRY_INITIAL_DELAY_MS * Math.pow(2, retryCount);
        return Math.min(delay, RETRY_MAX_DELAY_MS);
    }
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
    async executeEthereumLock(swapId) {
        const agreement = this.swaps.get(swapId);
        if (!agreement)
            throw new Error(`Swap not found: ${swapId}`);
        if (agreement.state !== 'LOCKED_ON_BITCOIN') {
            throw new Error(`Invalid swap state for Ethereum lock: ${agreement.state}`);
        }
        try {
            const { txHash, timelock } = await this.ethereumHtlc.lock(agreement.responderEthereumAddress, agreement.initiatorEthereumAddress, agreement.ethereumAmount, agreement.hashLock, ETHEREUM_LOCK_DURATION);
            agreement.ethereumLockTxHash = txHash;
            agreement.ethereumTimelock = timelock;
            agreement.state = 'LOCKED_ON_ETHEREUM';
            agreement.updatedAt = (0, crypto_1.currentTimestamp)();
            console.log(`[Orchestrator] Ethereum HTLC locked: swapId=${swapId}, txHash=${txHash}, timelock=${timelock}`);
        }
        catch (error) {
            console.error(`[Orchestrator] Ethereum lock failed: swapId=${swapId}`, error);
            await this.rollbackSwap(swapId, error);
            throw error;
        }
    }
    getSwap(swapId) {
        return this.swaps.get(swapId);
    }
    getSwapByHashLock(hashLock) {
        const swapId = this.hashLockToSwap.get(hashLock);
        return swapId ? this.swaps.get(swapId) : undefined;
    }
    getAllSwaps() {
        return Array.from(this.swaps.values());
    }
    getSwapSecret(swapId) {
        const agreement = this.swaps.get(swapId);
        return agreement?.secret;
    }
}
exports.AtomicSwapOrchestrator = AtomicSwapOrchestrator;
AtomicSwapOrchestrator.BITCOIN_LOCK_DURATION = BITCOIN_LOCK_DURATION;
AtomicSwapOrchestrator.ETHEREUM_LOCK_DURATION = ETHEREUM_LOCK_DURATION;
AtomicSwapOrchestrator.REFUND_GRACE_PERIOD_BLOCKS = REFUND_GRACE_PERIOD_BLOCKS;
AtomicSwapOrchestrator.DEFAULT_MAX_RETRIES = DEFAULT_MAX_RETRIES;
//# sourceMappingURL=atomic-swap.js.map