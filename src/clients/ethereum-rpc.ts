import axios, { AxiosInstance } from 'axios';
import * as crypto from 'crypto';
import {
  EthereumTransaction,
  EthereumBlock,
  EthereumRpcConfig,
  HtlcContract,
  RpcTimeoutError,
  RpcHttpError,
} from '../types';

export class EthereumRpcClient {
  private config: EthereumRpcConfig;
  private client: AxiosInstance;
  private currentBlockNumber: number = 100;
  private blocks: Map<number, EthereumBlock> = new Map();
  private transactions: Map<string, EthereumTransaction> = new Map();
  private htlcContracts: Map<string, HtlcContract> = new Map();
  private balances: Map<string, bigint> = new Map();
  private pendingTransactions: EthereumTransaction[] = [];
  private blockInterval: ReturnType<typeof setInterval> | null = null;
  private rpcId: number = 0;
  private failureMode: 'none' | 'timeout' | 'http503' = 'none';
  private failureRate: number = 0;
  private methodFailureOverride: Map<string, 'none' | 'timeout' | 'http503'> = new Map();

  constructor(config: EthereumRpcConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: `http://${config.host}:${config.port}`,
      timeout: 30000,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  setFailureMode(mode: 'none' | 'timeout' | 'http503', rate: number = 1): void {
    this.failureMode = mode;
    this.failureRate = rate;
    console.log(`[Ethereum RPC] Failure mode set: ${mode}, rate: ${rate}`);
  }

  setMethodFailure(method: string, mode: 'none' | 'timeout' | 'http503'): void {
    this.methodFailureOverride.set(method, mode);
    console.log(`[Ethereum RPC] Method failure override: ${method} → ${mode}`);
  }

  clearAllFailures(): void {
    this.failureMode = 'none';
    this.failureRate = 0;
    this.methodFailureOverride.clear();
    console.log('[Ethereum RPC] All failures cleared');
  }

  private async simulateFailure(method: string): Promise<void> {
    const mode = this.methodFailureOverride.get(method) || this.failureMode;
    if (mode === 'none') return;

    const shouldFail = Math.random() < this.failureRate;
    if (!shouldFail) return;

    if (mode === 'timeout') {
      throw new RpcTimeoutError('ethereum', method, `Ethereum RPC method ${method} timed out`);
    } else if (mode === 'http503') {
      throw new RpcHttpError('ethereum', 503, `Ethereum RPC method ${method} returned 503 Service Unavailable`);
    }
  }

  async connect(): Promise<void> {
    console.log(`[Ethereum RPC] Connecting to ${this.config.host}:${this.config.port}...`);
    this.initGenesisState();
    console.log('[Ethereum RPC] Connected to simulated Ethereum private chain');
  }

  async disconnect(): Promise<void> {
    if (this.blockInterval) {
      clearInterval(this.blockInterval);
      this.blockInterval = null;
    }
    console.log('[Ethereum RPC] Disconnected');
  }

  private initGenesisState(): void {
    const oneEth = BigInt('10000000000000000000');
    this.balances.set('0xInitiator', oneEth);
    this.balances.set('0xResponder', oneEth);
    this.balances.set('0xMiner', BigInt('50000000000000000000'));

    const genesisBlock: EthereumBlock = {
      number: 100,
      hash: this.generateBlockHash(100),
      parentHash: '0'.repeat(64),
      timestamp: Math.floor(Date.now() / 1000),
      transactions: [],
    };
    this.blocks.set(100, genesisBlock);
  }

  startBlockProduction(intervalMs: number = 4000): void {
    if (this.blockInterval) return;
    this.blockInterval = setInterval(() => {
      this.produceBlock();
    }, intervalMs);
    console.log(`[Ethereum RPC] Block production started (interval: ${intervalMs}ms)`);
  }

  private produceBlock(): void {
    this.currentBlockNumber++;
    const previousBlock = this.blocks.get(this.currentBlockNumber - 1);
    const newBlock: EthereumBlock = {
      number: this.currentBlockNumber,
      hash: this.generateBlockHash(this.currentBlockNumber),
      parentHash: previousBlock ? previousBlock.hash : '0'.repeat(64),
      timestamp: Math.floor(Date.now() / 1000),
      transactions: [...this.pendingTransactions],
    };

    for (const tx of this.pendingTransactions) {
      tx.blockNumber = this.currentBlockNumber;
      tx.confirmations = 1;
    }
    this.pendingTransactions = [];
    this.blocks.set(this.currentBlockNumber, newBlock);
    console.log(`[Ethereum RPC] New block produced at number ${this.currentBlockNumber} with ${newBlock.transactions.length} tx(s)`);
  }

  async getBlockNumber(): Promise<number> {
    return this.currentBlockNumber;
  }

  async getBlock(number: number): Promise<EthereumBlock | null> {
    return this.blocks.get(number) || null;
  }

  async getTransactionByHash(txHash: string): Promise<EthereumTransaction | null> {
    const confirmed = this.transactions.get(txHash);
    if (confirmed) return confirmed;
    const pending = this.pendingTransactions.find(t => t.txHash === txHash);
    return pending || null;
  }

  async getBalance(address: string): Promise<string> {
    const balance = this.balances.get(address) || BigInt(0);
    return balance.toString();
  }

  async createHtlcLock(
    from: string,
    to: string,
    value: string,
    hashLock: string,
    timelock: number
  ): Promise<string> {
    await this.simulateFailure('createHtlcLock');
    const valueBigInt = BigInt(value);
    const senderBalance = this.balances.get(from) || BigInt(0);
    if (senderBalance < valueBigInt) {
      throw new Error(`Insufficient balance: ${from} has ${senderBalance}, needs ${value}`);
    }

    const contractId = this.generateContractAddress();
    const txHash = this.generateTxHash();

    this.balances.set(from, senderBalance - valueBigInt);

    const htlc: HtlcContract = {
      contractId,
      chain: 'ethereum',
      hashLock,
      timelock,
      sender: from,
      recipient: to,
      amount: value,
      isClaimed: false,
      isRefunded: false,
      secret: null,
      createdAt: Math.floor(Date.now() / 1000),
    };
    this.htlcContracts.set(contractId, htlc);

    const tx: EthereumTransaction = {
      txHash,
      from,
      to,
      value,
      blockNumber: null,
      confirmations: 0,
      contractAddress: contractId,
      isHtlc: true,
      hashLock,
      secret: null,
      timelock,
      type: 'lock',
    };
    this.transactions.set(txHash, tx);
    this.pendingTransactions.push(tx);

    console.log(`[Ethereum RPC] HTLC lock created: txHash=${txHash}, contractId=${contractId}, value=${value} wei, hashLock=${hashLock}, timelock=${timelock}`);
    return txHash;
  }

  async claimHtlc(txHash: string, secret: string): Promise<string> {
    await this.simulateFailure('claimHtlc');
    const tx = this.transactions.get(txHash);
    if (!tx || !tx.isHtlc || tx.type !== 'lock') {
      throw new Error(`HTLC lock transaction not found: ${txHash}`);
    }

    if (!tx.hashLock || tx.hashLock !== this.hashSecretInternal(secret)) {
      throw new Error('Invalid secret: hash does not match hashLock');
    }

    const contract = this.findContractByHashLock(tx.hashLock);
    if (!contract || contract.isClaimed) {
      throw new Error('Contract not found or already claimed');
    }

    contract.isClaimed = true;
    contract.secret = secret;

    const recipientBalance = this.balances.get(contract.recipient) || BigInt(0);
    this.balances.set(contract.recipient, recipientBalance + BigInt(contract.amount as string));

    const claimTxHash = this.generateTxHash();
    const claimTx: EthereumTransaction = {
      txHash: claimTxHash,
      from: contract.recipient,
      to: contract.sender,
      value: '0',
      blockNumber: null,
      confirmations: 0,
      contractAddress: contract.contractId,
      isHtlc: true,
      hashLock: tx.hashLock,
      secret,
      timelock: null,
      type: 'claim',
    };
    this.transactions.set(claimTxHash, claimTx);
    this.pendingTransactions.push(claimTx);

    console.log(`[Ethereum RPC] HTLC claimed: claimTxHash=${claimTxHash}, secret=${secret}`);
    return claimTxHash;
  }

  async refundHtlc(txHash: string): Promise<string> {
    await this.simulateFailure('refundHtlc');
    const tx = this.transactions.get(txHash);
    if (!tx || !tx.isHtlc || tx.type !== 'lock') {
      throw new Error(`HTLC lock transaction not found: ${txHash}`);
    }

    if (this.currentBlockNumber < tx.timelock!) {
      throw new Error(`Timelock not expired: current=${this.currentBlockNumber}, required=${tx.timelock}`);
    }

    const hashLock = tx.hashLock!;
    const contract = this.findContractByHashLock(hashLock);
    if (!contract || contract.isClaimed || contract.isRefunded) {
      throw new Error('Contract not found, already claimed, or already refunded');
    }

    contract.isRefunded = true;

    const senderBalance = this.balances.get(contract.sender) || BigInt(0);
    this.balances.set(contract.sender, senderBalance + BigInt(contract.amount as string));

    const refundTxHash = this.generateTxHash();
    const refundTx: EthereumTransaction = {
      txHash: refundTxHash,
      from: contract.sender,
      to: contract.recipient,
      value: '0',
      blockNumber: null,
      confirmations: 0,
      contractAddress: contract.contractId,
      isHtlc: true,
      hashLock,
      secret: null,
      timelock: tx.timelock,
      type: 'refund',
    };
    this.transactions.set(refundTxHash, refundTx);
    this.pendingTransactions.push(refundTx);

    console.log(`[Ethereum RPC] HTLC refunded: refundTxHash=${refundTxHash}`);
    return refundTxHash;
  }

  async checkTimelockExpired(hashLock: string): Promise<boolean> {
    for (const [, contract] of this.htlcContracts) {
      if (contract.hashLock === hashLock && contract.chain === 'ethereum') {
        return this.currentBlockNumber >= contract.timelock;
      }
    }
    return false;
  }

  getHtlcContract(contractId: string): HtlcContract | undefined {
    return this.htlcContracts.get(contractId);
  }

  getHtlcContractByHashLock(hashLock: string): HtlcContract | undefined {
    return this.findContractByHashLock(hashLock);
  }

  getAllHtlcContracts(): HtlcContract[] {
    return Array.from(this.htlcContracts.values());
  }

  getAllTransactions(): EthereumTransaction[] {
    return Array.from(this.transactions.values());
  }

  getPendingTransactions(): EthereumTransaction[] {
    return [...this.pendingTransactions];
  }

  async call(method: string, params: unknown[]): Promise<unknown> {
    this.rpcId++;
    const payload = {
      jsonrpc: '2.0',
      id: this.rpcId,
      method,
      params,
    };

    try {
      const response = await this.client.post('/', payload);
      if (response.data.error) {
        throw new Error(`Ethereum RPC error: ${response.data.error.message}`);
      }
      return response.data.result;
    } catch (error) {
      if (axios.isAxiosError(error)) {
        throw new Error(`Ethereum RPC connection error: ${error.message}`);
      }
      throw error;
    }
  }

  private findContractByHashLock(hashLock: string): HtlcContract | undefined {
    for (const [, contract] of this.htlcContracts) {
      if (contract.hashLock === hashLock && contract.chain === 'ethereum') {
        return contract;
      }
    }
    return undefined;
  }

  private generateTxHash(): string {
    return '0xeth_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
  }

  private generateContractAddress(): string {
    return '0xcontract_' + Math.random().toString(36).substring(2, 15);
  }

  private generateBlockHash(number: number): string {
    const hash = crypto.createHash('sha256');
    hash.update(`eth_block_${number}_${Date.now()}`);
    return '0x' + hash.digest('hex');
  }

  private hashSecretInternal(secret: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(Buffer.from(secret, 'hex'));
    return hash.digest('hex');
  }
}
