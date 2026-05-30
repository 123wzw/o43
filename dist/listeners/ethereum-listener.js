"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EthereumListener = void 0;
const events_1 = require("events");
class EthereumListener extends events_1.EventEmitter {
    constructor(client) {
        super();
        this.pollInterval = null;
        this.lastCheckedBlock = 0;
        this.processedTxHashes = new Set();
        this.callbacks = [];
        this.client = client;
    }
    onEvent(callback) {
        this.callbacks.push(callback);
    }
    async start(pollIntervalMs = 2000) {
        this.lastCheckedBlock = await this.client.getBlockNumber();
        console.log(`[Ethereum Listener] Started monitoring from block ${this.lastCheckedBlock}`);
        this.pollInterval = setInterval(async () => {
            await this.poll();
        }, pollIntervalMs);
    }
    stop() {
        if (this.pollInterval) {
            clearInterval(this.pollInterval);
            this.pollInterval = null;
        }
        console.log('[Ethereum Listener] Stopped');
    }
    async poll() {
        try {
            const currentBlock = await this.client.getBlockNumber();
            if (currentBlock <= this.lastCheckedBlock)
                return;
            for (let b = this.lastCheckedBlock + 1; b <= currentBlock; b++) {
                const block = await this.client.getBlock(b);
                if (!block)
                    continue;
                for (const tx of block.transactions) {
                    if (this.processedTxHashes.has(tx.txHash))
                        continue;
                    this.processedTxHashes.add(tx.txHash);
                    if (tx.isHtlc) {
                        const event = this.txToEvent(tx, block.number);
                        await this.emitEvent(event);
                    }
                }
            }
            this.lastCheckedBlock = currentBlock;
        }
        catch (error) {
            console.error('[Ethereum Listener] Poll error:', error);
        }
    }
    txToEvent(tx, blockNumber) {
        return {
            type: tx.type,
            chain: 'ethereum',
            swapId: '',
            txId: tx.txHash,
            hashLock: tx.hashLock || '',
            secret: tx.secret || undefined,
            blockHeight: blockNumber,
            timestamp: Math.floor(Date.now() / 1000),
        };
    }
    async emitEvent(event) {
        this.emit('event', event);
        for (const cb of this.callbacks) {
            try {
                await cb(event);
            }
            catch (err) {
                console.error('[Ethereum Listener] Callback error:', err);
            }
        }
        console.log(`[Ethereum Listener] Event emitted: type=${event.type}, hashLock=${event.hashLock}, txId=${event.txId}`);
    }
}
exports.EthereumListener = EthereumListener;
//# sourceMappingURL=ethereum-listener.js.map