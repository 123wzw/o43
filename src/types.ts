export type ChainType = 'bitcoin' | 'ethereum';

export type SwapState =
  | 'INITIATED'
  | 'LOCKED_ON_BITCOIN'
  | 'LOCKED_ON_ETHEREUM'
  | 'SECRET_REVEALED'
  | 'CLAIMED_ON_ETHEREUM'
  | 'CLAIMED_ON_BITCOIN'
  | 'COMPLETED'
  | 'REFUNDED_BITCOIN'
  | 'REFUNDED_ETHEREUM'
  | 'FAILED'
  | 'ROLLING_BACK'
  | 'RETRYING';

export class RpcTimeoutError extends Error {
  public chain: ChainType;
  public method: string;

  constructor(chain: ChainType, method: string, message: string = 'RPC request timed out') {
    super(message);
    this.name = 'RpcTimeoutError';
    this.chain = chain;
    this.method = method;
  }
}

export class RpcHttpError extends Error {
  public chain: ChainType;
  public statusCode: number;

  constructor(chain: ChainType, statusCode: number, message: string) {
    super(message);
    this.name = 'RpcHttpError';
    this.chain = chain;
    this.statusCode = statusCode;
  }
}

export interface SwapRequest {
  initiatorBitcoinAddress: string;
  responderBitcoinAddress: string;
  initiatorEthereumAddress: string;
  responderEthereumAddress: string;
  bitcoinAmount: number;
  ethereumAmount: string;
}

export interface SwapAgreement {
  swapId: string;
  secret: string;
  hashLock: string;
  bitcoinAmount: number;
  ethereumAmount: string;
  initiatorBitcoinAddress: string;
  responderBitcoinAddress: string;
  initiatorEthereumAddress: string;
  responderEthereumAddress: string;
  bitcoinLockTxId: string | null;
  ethereumLockTxHash: string | null;
  bitcoinClaimTxId: string | null;
  ethereumClaimTxHash: string | null;
  bitcoinRefundTxId: string | null;
  ethereumRefundTxHash: string | null;
  state: SwapState;
  bitcoinTimelock: number;
  ethereumTimelock: number;
  createdAt: number;
  updatedAt: number;
  lastActiveBlockBitcoin: number;
  lastActiveBlockEthereum: number;
  retryCount: number;
  maxRetries: number;
  lastError: string | null;
  originalSwapId: string | null;
}

export interface BitcoinTransaction {
  txid: string;
  sender: string;
  receiver: string;
  amount: number;
  confirmations: number;
  blockHeight: number | null;
  scriptPubKey: string;
  isHtlc: boolean;
  hashLock: string | null;
  secret: string | null;
  timelock: number | null;
  type: 'lock' | 'claim' | 'refund' | 'normal';
}

export interface EthereumTransaction {
  txHash: string;
  from: string;
  to: string;
  value: string;
  blockNumber: number | null;
  confirmations: number;
  contractAddress: string | null;
  isHtlc: boolean;
  hashLock: string | null;
  secret: string | null;
  timelock: number | null;
  type: 'lock' | 'claim' | 'refund' | 'normal';
}

export interface BitcoinBlock {
  height: number;
  hash: string;
  previousHash: string;
  timestamp: number;
  transactions: BitcoinTransaction[];
}

export interface EthereumBlock {
  number: number;
  hash: string;
  parentHash: string;
  timestamp: number;
  transactions: EthereumTransaction[];
}

export interface HtlcContract {
  contractId: string;
  chain: ChainType;
  hashLock: string;
  timelock: number;
  sender: string;
  recipient: string;
  amount: number | string;
  isClaimed: boolean;
  isRefunded: boolean;
  secret: string | null;
  createdAt: number;
}

export interface RpcConfig {
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface EthereumRpcConfig {
  host: string;
  port: number;
}

export interface ListenerEvent {
  type: 'lock' | 'claim' | 'refund' | 'timeout';
  chain: ChainType;
  swapId: string;
  txId: string;
  hashLock: string;
  secret?: string;
  blockHeight: number;
  timestamp: number;
}

export type ListenerCallback = (event: ListenerEvent) => void | Promise<void>;
