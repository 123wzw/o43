import { EthereumRpcClient } from '../clients/ethereum-rpc';
import { ListenerCallback, ListenerEvent } from '../types';
import { EventEmitter } from 'events';

export class EthereumListener extends EventEmitter {
  private client: EthereumRpcClient;
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private lastCheckedBlock: number = 0;
  private processedTxHashes: Set<string> = new Set();
  private callbacks: ListenerCallback[] = [];

  constructor(client: EthereumRpcClient) {
    super();
    this.client = client;
  }

  onEvent(callback: ListenerCallback): void {
    this.callbacks.push(callback);
  }

  async start(pollIntervalMs: number = 2000): Promise<void> {
    this.lastCheckedBlock = await this.client.getBlockNumber();
    console.log(`[Ethereum Listener] Started monitoring from block ${this.lastCheckedBlock}`);

    this.pollInterval = setInterval(async () => {
      await this.poll();
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    console.log('[Ethereum Listener] Stopped');
  }

  private async poll(): Promise<void> {
    try {
      const currentBlock = await this.client.getBlockNumber();
      if (currentBlock <= this.lastCheckedBlock) return;

      for (let b = this.lastCheckedBlock + 1; b <= currentBlock; b++) {
        const block = await this.client.getBlock(b);
        if (!block) continue;

        for (const tx of block.transactions) {
          if (this.processedTxHashes.has(tx.txHash)) continue;
          this.processedTxHashes.add(tx.txHash);

          if (tx.isHtlc) {
            const event = this.txToEvent(tx, block.number);
            await this.emitEvent(event);
          }
        }
      }

      this.lastCheckedBlock = currentBlock;
    } catch (error) {
      console.error('[Ethereum Listener] Poll error:', error);
    }
  }

  private txToEvent(tx: any, blockNumber: number): ListenerEvent {
    return {
      type: tx.type as 'lock' | 'claim' | 'refund',
      chain: 'ethereum',
      swapId: '',
      txId: tx.txHash,
      hashLock: tx.hashLock || '',
      secret: tx.secret || undefined,
      blockHeight: blockNumber,
      timestamp: Math.floor(Date.now() / 1000),
    };
  }

  private async emitEvent(event: ListenerEvent): Promise<void> {
    this.emit('event', event);
    for (const cb of this.callbacks) {
      try {
        await cb(event);
      } catch (err) {
        console.error('[Ethereum Listener] Callback error:', err);
      }
    }
    console.log(`[Ethereum Listener] Event emitted: type=${event.type}, hashLock=${event.hashLock}, txId=${event.txId}`);
  }
}
