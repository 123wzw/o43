import { BitcoinRpcClient } from '../clients/bitcoin-rpc';
import { HtlcContract } from '../types';
export declare class HtlcBitcoinContract {
    private client;
    constructor(client: BitcoinRpcClient);
    lock(sender: string, recipient: string, amount: number, hashLock: string, lockDurationBlocks: number): Promise<{
        txid: string;
        timelock: number;
    }>;
    claim(lockTxid: string, secret: string): Promise<string>;
    refund(lockTxid: string): Promise<string>;
    isTimelockExpired(hashLock: string): Promise<boolean>;
    getContract(hashLock: string): HtlcContract | undefined;
    getBlockHeight(): Promise<number>;
}
//# sourceMappingURL=htlc-bitcoin.d.ts.map