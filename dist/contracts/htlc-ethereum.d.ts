import { EthereumRpcClient } from '../clients/ethereum-rpc';
import { HtlcContract } from '../types';
export declare class HtlcEthereumContract {
    private client;
    constructor(client: EthereumRpcClient);
    lock(from: string, to: string, value: string, hashLock: string, lockDurationBlocks: number): Promise<{
        txHash: string;
        timelock: number;
    }>;
    claim(lockTxHash: string, secret: string): Promise<string>;
    refund(lockTxHash: string): Promise<string>;
    isTimelockExpired(hashLock: string): Promise<boolean>;
    getContract(hashLock: string): HtlcContract | undefined;
    getBlockNumber(): Promise<number>;
}
//# sourceMappingURL=htlc-ethereum.d.ts.map