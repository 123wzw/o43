"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BitcoinListener = void 0;
const events_1 = require("events");
class BitcoinListener extends events_1.EventEmitter {
    constructor(client) {
        super();
        this.pollInterval = null;
        this.lastCheckedHeight = 0;
        this.processedTxIds = new Set();
        this.callbacks = [];
        this.client = client;
    }
    onEvent(callback) {
        this.callbacks.push(callback);
    }
    async start(pollIntervalMs = 2000) {
        this.lastCheckedHeight = await this.client.getBlockHeight();
        console.log(`[Bitcoin Listener] Started monitoring from block ${this.lastCheckedHeight}`);
        this.pollInterval = setInterval(async () => {
            await this.poll();
        }, pollIntervalMs);
    }
    stop() {
        if (this.pollInterval) {
            clearInterval(this.pollInterval);
            this.pollInterval = null;
        }
        console.log('[Bitcoin Listener] Stopped');
    }
    async poll() {
        try {
            const currentHeight = await this.client.getBlockHeight();
            if (currentHeight <= this.lastCheckedHeight)
                return;
            for (let h = this.lastCheckedHeight + 1; h <= currentHeight; h++) {
                const block = await this.client.getBlock(h);
                if (!block)
                    continue;
                for (const tx of block.transactions) {
                    if (this.processedTxIds.has(tx.txid))
                        continue;
                    this.processedTxIds.add(tx.txid);
                    if (tx.isHtlc) {
                        const event = this.txToEvent(tx, block.height);
                        await this.emitEvent(event);
                    }
                }
            }
            this.lastCheckedHeight = currentHeight;
        }
        catch (error) {
            console.error('[Bitcoin Listener] Poll error:', error);
        }
    }
    txToEvent(tx, blockHeight) {
        return {
            type: tx.type,
            chain: 'bitcoin',
            swapId: '',
            txId: tx.txid,
            hashLock: tx.hashLock || '',
            secret: tx.secret || undefined,
            blockHeight,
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
                console.error('[Bitcoin Listener] Callback error:', err);
            }
        }
        console.log(`[Bitcoin Listener] Event emitted: type=${event.type}, hashLock=${event.hashLock}, txId=${event.txId}`);
    }
}
exports.BitcoinListener = BitcoinListener;
//# sourceMappingURL=bitcoin-listener.js.map