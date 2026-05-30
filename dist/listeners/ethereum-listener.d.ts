import { EthereumRpcClient } from '../clients/ethereum-rpc';
import { ListenerCallback } from '../types';
import { EventEmitter } from 'events';
export declare class EthereumListener extends EventEmitter {
    private client;
    private pollInterval;
    private lastCheckedBlock;
    private processedTxHashes;
    private callbacks;
    constructor(client: EthereumRpcClient);
    onEvent(callback: ListenerCallback): void;
    start(pollIntervalMs?: number): Promise<void>;
    stop(): void;
    private poll;
    private txToEvent;
    private emitEvent;
}
//# sourceMappingURL=ethereum-listener.d.ts.map