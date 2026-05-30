import { BitcoinRpcClient } from '../clients/bitcoin-rpc';
import { HtlcContract } from '../types';

export class HtlcBitcoinContract {
  private client: BitcoinRpcClient;

  constructor(client: BitcoinRpcClient) {
    this.client = client;
  }

  async lock(
    sender: string,
    recipient: string,
    amount: number,
    hashLock: string,
    lockDurationBlocks: number
  ): Promise<{ txid: string; timelock: number }> {
    const currentHeight = await this.client.getBlockHeight();
    const timelock = currentHeight + lockDurationBlocks;

    const txid = await this.client.createHtlcLock(
      sender,
      recipient,
      amount,
      hashLock,
      timelock
    );

    return { txid, timelock };
  }

  async claim(lockTxid: string, secret: string): Promise<string> {
    return this.client.claimHtlc(lockTxid, secret);
  }

  async refund(lockTxid: string): Promise<string> {
    return this.client.refundHtlc(lockTxid);
  }

  async isTimelockExpired(hashLock: string): Promise<boolean> {
    return this.client.checkTimelockExpired(hashLock);
  }

  getContract(hashLock: string): HtlcContract | undefined {
    return this.client.getHtlcContractByHashLock(hashLock);
  }

  async getBlockHeight(): Promise<number> {
    return this.client.getBlockHeight();
  }
}
