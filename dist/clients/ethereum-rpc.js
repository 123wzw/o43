"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.EthereumRpcClient = void 0;
const axios_1 = __importDefault(require("axios"));
const crypto = __importStar(require("crypto"));
const types_1 = require("../types");
class EthereumRpcClient {
    constructor(config) {
        this.currentBlockNumber = 100;
        this.blocks = new Map();
        this.transactions = new Map();
        this.htlcContracts = new Map();
        this.balances = new Map();
        this.pendingTransactions = [];
        this.blockInterval = null;
        this.rpcId = 0;
        this.failureMode = 'none';
        this.failureRate = 0;
        this.methodFailureOverride = new Map();
        this.config = config;
        this.client = axios_1.default.create({
            baseURL: `http://${config.host}:${config.port}`,
            timeout: 30000,
            headers: { 'Content-Type': 'application/json' },
        });
    }
    setFailureMode(mode, rate = 1) {
        this.failureMode = mode;
        this.failureRate = rate;
        console.log(`[Ethereum RPC] Failure mode set: ${mode}, rate: ${rate}`);
    }
    setMethodFailure(method, mode) {
        this.methodFailureOverride.set(method, mode);
        console.log(`[Ethereum RPC] Method failure override: ${method} → ${mode}`);
    }
    clearAllFailures() {
        this.failureMode = 'none';
        this.failureRate = 0;
        this.methodFailureOverride.clear();
        console.log('[Ethereum RPC] All failures cleared');
    }
    async simulateFailure(method) {
        const mode = this.methodFailureOverride.get(method) || this.failureMode;
        if (mode === 'none')
            return;
        const shouldFail = Math.random() < this.failureRate;
        if (!shouldFail)
            return;
        if (mode === 'timeout') {
            throw new types_1.RpcTimeoutError('ethereum', method, `Ethereum RPC method ${method} timed out`);
        }
        else if (mode === 'http503') {
            throw new types_1.RpcHttpError('ethereum', 503, `Ethereum RPC method ${method} returned 503 Service Unavailable`);
        }
    }
    async connect() {
        console.log(`[Ethereum RPC] Connecting to ${this.config.host}:${this.config.port}...`);
        this.initGenesisState();
        console.log('[Ethereum RPC] Connected to simulated Ethereum private chain');
    }
    async disconnect() {
        if (this.blockInterval) {
            clearInterval(this.blockInterval);
            this.blockInterval = null;
        }
        console.log('[Ethereum RPC] Disconnected');
    }
    initGenesisState() {
        const oneEth = BigInt('10000000000000000000');
        this.balances.set('0xInitiator', oneEth);
        this.balances.set('0xResponder', oneEth);
        this.balances.set('0xMiner', BigInt('50000000000000000000'));
        const genesisBlock = {
            number: 100,
            hash: this.generateBlockHash(100),
            parentHash: '0'.repeat(64),
            timestamp: Math.floor(Date.now() / 1000),
            transactions: [],
        };
        this.blocks.set(100, genesisBlock);
    }
    startBlockProduction(intervalMs = 4000) {
        if (this.blockInterval)
            return;
        this.blockInterval = setInterval(() => {
            this.produceBlock();
        }, intervalMs);
        console.log(`[Ethereum RPC] Block production started (interval: ${intervalMs}ms)`);
    }
    produceBlock() {
        this.currentBlockNumber++;
        const previousBlock = this.blocks.get(this.currentBlockNumber - 1);
        const newBlock = {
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
    async getBlockNumber() {
        return this.currentBlockNumber;
    }
    async getBlock(number) {
        return this.blocks.get(number) || null;
    }
    async getTransactionByHash(txHash) {
        const confirmed = this.transactions.get(txHash);
        if (confirmed)
            return confirmed;
        const pending = this.pendingTransactions.find(t => t.txHash === txHash);
        return pending || null;
    }
    async getBalance(address) {
        const balance = this.balances.get(address) || BigInt(0);
        return balance.toString();
    }
    async createHtlcLock(from, to, value, hashLock, timelock) {
        await this.simulateFailure('createHtlcLock');
        const valueBigInt = BigInt(value);
        const senderBalance = this.balances.get(from) || BigInt(0);
        if (senderBalance < valueBigInt) {
            throw new Error(`Insufficient balance: ${from} has ${senderBalance}, needs ${value}`);
        }
        const contractId = this.generateContractAddress();
        const txHash = this.generateTxHash();
        this.balances.set(from, senderBalance - valueBigInt);
        const htlc = {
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
        const tx = {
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
    async claimHtlc(txHash, secret) {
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
        this.balances.set(contract.recipient, recipientBalance + BigInt(contract.amount));
        const claimTxHash = this.generateTxHash();
        const claimTx = {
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
    async refundHtlc(txHash) {
        await this.simulateFailure('refundHtlc');
        const tx = this.transactions.get(txHash);
        if (!tx || !tx.isHtlc || tx.type !== 'lock') {
            throw new Error(`HTLC lock transaction not found: ${txHash}`);
        }
        if (this.currentBlockNumber < tx.timelock) {
            throw new Error(`Timelock not expired: current=${this.currentBlockNumber}, required=${tx.timelock}`);
        }
        const hashLock = tx.hashLock;
        const contract = this.findContractByHashLock(hashLock);
        if (!contract || contract.isClaimed || contract.isRefunded) {
            throw new Error('Contract not found, already claimed, or already refunded');
        }
        contract.isRefunded = true;
        const senderBalance = this.balances.get(contract.sender) || BigInt(0);
        this.balances.set(contract.sender, senderBalance + BigInt(contract.amount));
        const refundTxHash = this.generateTxHash();
        const refundTx = {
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
    async checkTimelockExpired(hashLock) {
        for (const [, contract] of this.htlcContracts) {
            if (contract.hashLock === hashLock && contract.chain === 'ethereum') {
                return this.currentBlockNumber >= contract.timelock;
            }
        }
        return false;
    }
    getHtlcContract(contractId) {
        return this.htlcContracts.get(contractId);
    }
    getHtlcContractByHashLock(hashLock) {
        return this.findContractByHashLock(hashLock);
    }
    getAllHtlcContracts() {
        return Array.from(this.htlcContracts.values());
    }
    getAllTransactions() {
        return Array.from(this.transactions.values());
    }
    getPendingTransactions() {
        return [...this.pendingTransactions];
    }
    async call(method, params) {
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
        }
        catch (error) {
            if (axios_1.default.isAxiosError(error)) {
                throw new Error(`Ethereum RPC connection error: ${error.message}`);
            }
            throw error;
        }
    }
    findContractByHashLock(hashLock) {
        for (const [, contract] of this.htlcContracts) {
            if (contract.hashLock === hashLock && contract.chain === 'ethereum') {
                return contract;
            }
        }
        return undefined;
    }
    generateTxHash() {
        return '0xeth_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    }
    generateContractAddress() {
        return '0xcontract_' + Math.random().toString(36).substring(2, 15);
    }
    generateBlockHash(number) {
        const hash = crypto.createHash('sha256');
        hash.update(`eth_block_${number}_${Date.now()}`);
        return '0x' + hash.digest('hex');
    }
    hashSecretInternal(secret) {
        const hash = crypto.createHash('sha256');
        hash.update(Buffer.from(secret, 'hex'));
        return hash.digest('hex');
    }
}
exports.EthereumRpcClient = EthereumRpcClient;
//# sourceMappingURL=ethereum-rpc.js.map