import { BitcoinRpcClient } from '../clients/bitcoin-rpc';
import { ListenerCallback } from '../types';
import { EventEmitter } from 'events';
export declare class BitcoinListener extends EventEmitter {
    private client;
    private pollInterval;
    private lastCheckedHeight;
    private processedTxIds;
    private callbacks;
    constructor(client: BitcoinRpcClient);
    onEvent(callback: ListenerCallback): void;
    start(pollIntervalMs?: number): Promise<void>;
    stop(): void;
    private poll;
    private txToEvent;
    private emitEvent;
}
//# sourceMappingURL=bitcoin-listener.d.ts.map