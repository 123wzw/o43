import { EthereumRpcClient } from '../clients/ethereum-rpc';
import { HtlcContract } from '../types';

export class HtlcEthereumContract {
  private client: EthereumRpcClient;

  constructor(client: EthereumRpcClient) {
    this.client = client;
  }

  async lock(
    from: string,
    to: string,
    value: string,
    hashLock: string,
    lockDurationBlocks: number
  ): Promise<{ txHash: string; timelock: number }> {
    const currentBlock = await this.client.getBlockNumber();
    const timelock = currentBlock + lockDurationBlocks;

    const txHash = await this.client.createHtlcLock(
      from,
      to,
      value,
      hashLock,
      timelock
    );

    return { txHash, timelock };
  }

  async claim(lockTxHash: string, secret: string): Promise<string> {
    return this.client.claimHtlc(lockTxHash, secret);
  }

  async refund(lockTxHash: string): Promise<string> {
    return this.client.refundHtlc(lockTxHash);
  }

  async isTimelockExpired(hashLock: string): Promise<boolean> {
    return this.client.checkTimelockExpired(hashLock);
  }

  getContract(hashLock: string): HtlcContract | undefined {
    return this.client.getHtlcContractByHashLock(hashLock);
  }

  async getBlockNumber(): Promise<number> {
    return this.client.getBlockNumber();
  }
}
