import axios, { AxiosInstance } from 'axios';
import * as crypto from 'crypto';
import {
  BitcoinTransaction,
  BitcoinBlock,
  RpcConfig,
  HtlcContract,
  RpcTimeoutError,
  RpcHttpError,
} from '../types';

export class BitcoinRpcClient {
  private config: RpcConfig;
  private client: AxiosInstance;
  private currentBlockHeight: number = 100;
  private blocks: Map<number, BitcoinBlock> = new Map();
  private transactions: Map<string, BitcoinTransaction> = new Map();
  private htlcContracts: Map<string, HtlcContract> = new Map();
  private balances: Map<string, number> = new Map();
  private mempool: BitcoinTransaction[] = [];
  private blockInterval: ReturnType<typeof setInterval> | null = null;
  private failureMode: 'none' | 'timeout' | 'http503' = 'none';
  private failureRate: number = 0;
  private methodFailureOverride: Map<string, 'none' | 'timeout' | 'http503'> = new Map();

  constructor(config: RpcConfig) {
    this.config = config;
    this.client = axios.create({
      baseURL: `http://${config.host}:${config.port}`,
      auth: {
        username: config.username,
        password: config.password,
      },
      timeout: 30000,
    });
  }

  setFailureMode(mode: 'none' | 'timeout' | 'http503', rate: number = 1): void {
    this.failureMode = mode;
    this.failureRate = rate;
    console.log(`[Bitcoin RPC] Failure mode set: ${mode}, rate: ${rate}`);
  }

  setMethodFailure(method: string, mode: 'none' | 'timeout' | 'http503'): void {
    this.methodFailureOverride.set(method, mode);
    console.log(`[Bitcoin RPC] Method failure override: ${method} → ${mode}`);
  }

  clearAllFailures(): void {
    this.failureMode = 'none';
    this.failureRate = 0;
    this.methodFailureOverride.clear();
    console.log('[Bitcoin RPC] All failures cleared');
  }

  private async simulateFailure(method: string): Promise<void> {
    const mode = this.methodFailureOverride.get(method) || this.failureMode;
    if (mode === 'none') return;

    const shouldFail = Math.random() < this.failureRate;
    if (!shouldFail) return;

    if (mode === 'timeout') {
      throw new RpcTimeoutError('bitcoin', method, `Bitcoin RPC method ${method} timed out`);
    } else if (mode === 'http503') {
      throw new RpcHttpError('bitcoin', 503, `Bitcoin RPC method ${method} returned 503 Service Unavailable`);
    }
  }

  async connect(): Promise<void> {
    console.log(`[Bitcoin RPC] Connecting to ${this.config.host}:${this.config.port}...`);
    this.initGenesisState();
    console.log('[Bitcoin RPC] Connected to simulated Bitcoin private chain');
  }

  async disconnect(): Promise<void> {
    if (this.blockInterval) {
      clearInterval(this.blockInterval);
      this.blockInterval = null;
    }
    console.log('[Bitcoin RPC] Disconnected');
  }

  private initGenesisState(): void {
    this.balances.set('bc1qinitiator', 10.0);
    this.balances.set('bc1qresponder', 10.0);
    this.balances.set('bc1qminer', 50.0);

    const genesisBlock: BitcoinBlock = {
      height: 100,
      hash: this.generateBlockHash(100),
      previousHash: '0'.repeat(64),
      timestamp: Math.floor(Date.now() / 1000),
      transactions: [],
    };
    this.blocks.set(100, genesisBlock);
  }

  startBlockProduction(intervalMs: number = 5000): void {
    if (this.blockInterval) return;
    this.blockInterval = setInterval(() => {
      this.produceBlock();
    }, intervalMs);
    console.log(`[Bitcoin RPC] Block production started (interval: ${intervalMs}ms)`);
  }

  private produceBlock(): void {
    this.currentBlockHeight++;
    const previousBlock = this.blocks.get(this.currentBlockHeight - 1);
    const newBlock: BitcoinBlock = {
      height: this.currentBlockHeight,
      hash: this.generateBlockHash(this.currentBlockHeight),
      previousHash: previousBlock ? previousBlock.hash : '0'.repeat(64),
      timestamp: Math.floor(Date.now() / 1000),
      transactions: [...this.mempool],
    };

    for (const tx of this.mempool) {
      tx.blockHeight = this.currentBlockHeight;
      tx.confirmations = 1;
    }
    this.mempool = [];
    this.blocks.set(this.currentBlockHeight, newBlock);
    console.log(`[Bitcoin RPC] New block produced at height ${this.currentBlockHeight} with ${newBlock.transactions.length} tx(s)`);
  }

  async getBlockHeight(): Promise<number> {
    return this.currentBlockHeight;
  }

  async getBlock(height: number): Promise<BitcoinBlock | null> {
    return this.blocks.get(height) || null;
  }

  async getTransaction(txid: string): Promise<BitcoinTransaction | null> {
    const confirmed = this.transactions.get(txid);
    if (confirmed) return confirmed;
    const mempoolTx = this.mempool.find(t => t.txid === txid);
    return mempoolTx || null;
  }

  async getBalance(address: string): Promise<number> {
    return this.balances.get(address) || 0;
  }

  async createHtlcLock(
    sender: string,
    recipient: string,
    amount: number,
    hashLock: string,
    timelock: number
  ): Promise<string> {
    await this.simulateFailure('createHtlcLock');
    const senderBalance = this.balances.get(sender) || 0;
    if (senderBalance < amount) {
      throw new Error(`Insufficient balance: ${sender} has ${senderBalance}, needs ${amount}`);
    }

    const contractId = this.generateTxId();
    const txid = this.generateTxId();

    this.balances.set(sender, senderBalance - amount);

    const htlc: HtlcContract = {
      contractId,
      chain: 'bitcoin',
      hashLock,
      timelock,
      sender,
      recipient,
      amount,
      isClaimed: false,
      isRefunded: false,
      secret: null,
      createdAt: Math.floor(Date.now() / 1000),
    };
    this.htlcContracts.set(contractId, htlc);

    const tx: BitcoinTransaction = {
      txid,
      sender,
      receiver: recipient,
      amount,
      confirmations: 0,
      blockHeight: null,
      scriptPubKey: `OP_IF OP_SHA256 ${hashLock} OP_EQUALVERIFY OP_ELSE ${timelock} OP_CHECKLOCKTIMEVERIFY OP_DROP OP_ENDIF OP_CHECKSIG`,
      isHtlc: true,
      hashLock,
      secret: null,
      timelock,
      type: 'lock',
    };
    this.transactions.set(txid, tx);
    this.mempool.push(tx);

    console.log(`[Bitcoin RPC] HTLC lock created: txid=${txid}, contractId=${contractId}, amount=${amount} BTC, hashLock=${hashLock}, timelock=${timelock}`);
    return txid;
  }

  async claimHtlc(txid: string, secret: string): Promise<string> {
    await this.simulateFailure('claimHtlc');
    const tx = this.transactions.get(txid);
    if (!tx || !tx.isHtlc || tx.type !== 'lock') {
      throw new Error(`HTLC lock transaction not found: ${txid}`);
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

    const recipientBalance = this.balances.get(contract.recipient) || 0;
    this.balances.set(contract.recipient, recipientBalance + (contract.amount as number));

    const claimTxid = this.generateTxId();
    const claimTx: BitcoinTransaction = {
      txid: claimTxid,
      sender: tx.receiver,
      receiver: contract.recipient,
      amount: contract.amount as number,
      confirmations: 0,
      blockHeight: null,
      scriptPubKey: `OP_SHA256 ${tx.hashLock} OP_EQUALVERIFY`,
      isHtlc: true,
      hashLock: tx.hashLock,
      secret,
      timelock: null,
      type: 'claim',
    };
    this.transactions.set(claimTxid, claimTx);
    this.mempool.push(claimTx);

    console.log(`[Bitcoin RPC] HTLC claimed: claimTxid=${claimTxid}, secret=${secret}`);
    return claimTxid;
  }

  async refundHtlc(txid: string): Promise<string> {
    await this.simulateFailure('refundHtlc');
    const tx = this.transactions.get(txid);
    if (!tx || !tx.isHtlc || tx.type !== 'lock') {
      throw new Error(`HTLC lock transaction not found: ${txid}`);
    }

    if (this.currentBlockHeight < tx.timelock!) {
      throw new Error(`Timelock not expired: current=${this.currentBlockHeight}, required=${tx.timelock}`);
    }

    const hashLock = tx.hashLock!;
    const contract = this.findContractByHashLock(hashLock);
    if (!contract || contract.isClaimed || contract.isRefunded) {
      throw new Error('Contract not found, already claimed, or already refunded');
    }

    contract.isRefunded = true;

    const senderBalance = this.balances.get(contract.sender) || 0;
    this.balances.set(contract.sender, senderBalance + (contract.amount as number));

    const refundTxid = this.generateTxId();
    const refundTx: BitcoinTransaction = {
      txid: refundTxid,
      sender: contract.recipient,
      receiver: contract.sender,
      amount: contract.amount as number,
      confirmations: 0,
      blockHeight: null,
      scriptPubKey: `OP_CHECKLOCKTIMEVERIFY OP_DROP`,
      isHtlc: true,
      hashLock,
      secret: null,
      timelock: tx.timelock,
      type: 'refund',
    };
    this.transactions.set(refundTxid, refundTx);
    this.mempool.push(refundTx);

    console.log(`[Bitcoin RPC] HTLC refunded: refundTxid=${refundTxid}`);
    return refundTxid;
  }

  async checkTimelockExpired(hashLock: string): Promise<boolean> {
    for (const [, contract] of this.htlcContracts) {
      if (contract.hashLock === hashLock && contract.chain === 'bitcoin') {
        return this.currentBlockHeight >= contract.timelock;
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

  getAllTransactions(): BitcoinTransaction[] {
    return Array.from(this.transactions.values());
  }

  getMempool(): BitcoinTransaction[] {
    return [...this.mempool];
  }

  private findContractByHashLock(hashLock: string): HtlcContract | undefined {
    for (const [, contract] of this.htlcContracts) {
      if (contract.hashLock === hashLock && contract.chain === 'bitcoin') {
        return contract;
      }
    }
    return undefined;
  }

  private generateTxId(): string {
    return 'btc_tx_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
  }

  private generateBlockHash(height: number): string {
    const hash = crypto.createHash('sha256');
    hash.update(`block_${height}_${Date.now()}`);
    return hash.digest('hex');
  }

  private hashSecretInternal(secret: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(Buffer.from(secret, 'hex'));
    return hash.digest('hex');
  }
}
