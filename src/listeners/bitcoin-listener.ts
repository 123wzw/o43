import { BitcoinRpcClient } from '../clients/bitcoin-rpc';
import { ListenerCallback, ListenerEvent } from '../types';
import { EventEmitter } from 'events';

export class BitcoinListener extends EventEmitter {
  private client: BitcoinRpcClient;
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private lastCheckedHeight: number = 0;
  private processedTxIds: Set<string> = new Set();
  private callbacks: ListenerCallback[] = [];

  constructor(client: BitcoinRpcClient) {
    super();
    this.client = client;
  }

  onEvent(callback: ListenerCallback): void {
    this.callbacks.push(callback);
  }

  async start(pollIntervalMs: number = 2000): Promise<void> {
    this.lastCheckedHeight = await this.client.getBlockHeight();
    console.log(`[Bitcoin Listener] Started monitoring from block ${this.lastCheckedHeight}`);

    this.pollInterval = setInterval(async () => {
      await this.poll();
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    console.log('[Bitcoin Listener] Stopped');
  }

  private async poll(): Promise<void> {
    try {
      const currentHeight = await this.client.getBlockHeight();
      if (currentHeight <= this.lastCheckedHeight) return;

      for (let h = this.lastCheckedHeight + 1; h <= currentHeight; h++) {
        const block = await this.client.getBlock(h);
        if (!block) continue;

        for (const tx of block.transactions) {
          if (this.processedTxIds.has(tx.txid)) continue;
          this.processedTxIds.add(tx.txid);

          if (tx.isHtlc) {
            const event = this.txToEvent(tx, block.height);
            await this.emitEvent(event);
          }
        }
      }

      this.lastCheckedHeight = currentHeight;
    } catch (error) {
      console.error('[Bitcoin Listener] Poll error:', error);
    }
  }

  private txToEvent(tx: any, blockHeight: number): ListenerEvent {
    return {
      type: tx.type as 'lock' | 'claim' | 'refund',
      chain: 'bitcoin',
      swapId: '',
      txId: tx.txid,
      hashLock: tx.hashLock || '',
      secret: tx.secret || undefined,
      blockHeight,
      timestamp: Math.floor(Date.now() / 1000),
    };
  }

  private async emitEvent(event: ListenerEvent): Promise<void> {
    this.emit('event', event);
    for (const cb of this.callbacks) {
      try {
        await cb(event);
      } catch (err) {
        console.error('[Bitcoin Listener] Callback error:', err);
      }
    }
    console.log(`[Bitcoin Listener] Event emitted: type=${event.type}, hashLock=${event.hashLock}, txId=${event.txId}`);
  }
}
