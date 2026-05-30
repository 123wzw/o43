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
exports.BitcoinRpcClient = void 0;
const axios_1 = __importDefault(require("axios"));
const crypto = __importStar(require("crypto"));
const types_1 = require("../types");
class BitcoinRpcClient {
    constructor(config) {
        this.currentBlockHeight = 100;
        this.blocks = new Map();
        this.transactions = new Map();
        this.htlcContracts = new Map();
        this.balances = new Map();
        this.mempool = [];
        this.blockInterval = null;
        this.failureMode = 'none';
        this.failureRate = 0;
        this.methodFailureOverride = new Map();
        this.config = config;
        this.client = axios_1.default.create({
            baseURL: `http://${config.host}:${config.port}`,
            auth: {
                username: config.username,
                password: config.password,
            },
            timeout: 30000,
        });
    }
    setFailureMode(mode, rate = 1) {
        this.failureMode = mode;
        this.failureRate = rate;
        console.log(`[Bitcoin RPC] Failure mode set: ${mode}, rate: ${rate}`);
    }
    setMethodFailure(method, mode) {
        this.methodFailureOverride.set(method, mode);
        console.log(`[Bitcoin RPC] Method failure override: ${method} → ${mode}`);
    }
    clearAllFailures() {
        this.failureMode = 'none';
        this.failureRate = 0;
        this.methodFailureOverride.clear();
        console.log('[Bitcoin RPC] All failures cleared');
    }
    async simulateFailure(method) {
        const mode = this.methodFailureOverride.get(method) || this.failureMode;
        if (mode === 'none')
            return;
        const shouldFail = Math.random() < this.failureRate;
        if (!shouldFail)
            return;
        if (mode === 'timeout') {
            throw new types_1.RpcTimeoutError('bitcoin', method, `Bitcoin RPC method ${method} timed out`);
        }
        else if (mode === 'http503') {
            throw new types_1.RpcHttpError('bitcoin', 503, `Bitcoin RPC method ${method} returned 503 Service Unavailable`);
        }
    }
    async connect() {
        console.log(`[Bitcoin RPC] Connecting to ${this.config.host}:${this.config.port}...`);
        this.initGenesisState();
        console.log('[Bitcoin RPC] Connected to simulated Bitcoin private chain');
    }
    async disconnect() {
        if (this.blockInterval) {
            clearInterval(this.blockInterval);
            this.blockInterval = null;
        }
        console.log('[Bitcoin RPC] Disconnected');
    }
    initGenesisState() {
        this.balances.set('bc1qinitiator', 10.0);
        this.balances.set('bc1qresponder', 10.0);
        this.balances.set('bc1qminer', 50.0);
        const genesisBlock = {
            height: 100,
            hash: this.generateBlockHash(100),
            previousHash: '0'.repeat(64),
            timestamp: Math.floor(Date.now() / 1000),
            transactions: [],
        };
        this.blocks.set(100, genesisBlock);
    }
    startBlockProduction(intervalMs = 5000) {
        if (this.blockInterval)
            return;
        this.blockInterval = setInterval(() => {
            this.produceBlock();
        }, intervalMs);
        console.log(`[Bitcoin RPC] Block production started (interval: ${intervalMs}ms)`);
    }
    produceBlock() {
        this.currentBlockHeight++;
        const previousBlock = this.blocks.get(this.currentBlockHeight - 1);
        const newBlock = {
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
    async getBlockHeight() {
        return this.currentBlockHeight;
    }
    async getBlock(height) {
        return this.blocks.get(height) || null;
    }
    async getTransaction(txid) {
        const confirmed = this.transactions.get(txid);
        if (confirmed)
            return confirmed;
        const mempoolTx = this.mempool.find(t => t.txid === txid);
        return mempoolTx || null;
    }
    async getBalance(address) {
        return this.balances.get(address) || 0;
    }
    async createHtlcLock(sender, recipient, amount, hashLock, timelock) {
        await this.simulateFailure('createHtlcLock');
        const senderBalance = this.balances.get(sender) || 0;
        if (senderBalance < amount) {
            throw new Error(`Insufficient balance: ${sender} has ${senderBalance}, needs ${amount}`);
        }
        const contractId = this.generateTxId();
        const txid = this.generateTxId();
        this.balances.set(sender, senderBalance - amount);
        const htlc = {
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
        const tx = {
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
    async claimHtlc(txid, secret) {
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
        this.balances.set(contract.recipient, recipientBalance + contract.amount);
        const claimTxid = this.generateTxId();
        const claimTx = {
            txid: claimTxid,
            sender: tx.receiver,
            receiver: contract.recipient,
            amount: contract.amount,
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
    async refundHtlc(txid) {
        await this.simulateFailure('refundHtlc');
        const tx = this.transactions.get(txid);
        if (!tx || !tx.isHtlc || tx.type !== 'lock') {
            throw new Error(`HTLC lock transaction not found: ${txid}`);
        }
        if (this.currentBlockHeight < tx.timelock) {
            throw new Error(`Timelock not expired: current=${this.currentBlockHeight}, required=${tx.timelock}`);
        }
        const hashLock = tx.hashLock;
        const contract = this.findContractByHashLock(hashLock);
        if (!contract || contract.isClaimed || contract.isRefunded) {
            throw new Error('Contract not found, already claimed, or already refunded');
        }
        contract.isRefunded = true;
        const senderBalance = this.balances.get(contract.sender) || 0;
        this.balances.set(contract.sender, senderBalance + contract.amount);
        const refundTxid = this.generateTxId();
        const refundTx = {
            txid: refundTxid,
            sender: contract.recipient,
            receiver: contract.sender,
            amount: contract.amount,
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
    async checkTimelockExpired(hashLock) {
        for (const [, contract] of this.htlcContracts) {
            if (contract.hashLock === hashLock && contract.chain === 'bitcoin') {
                return this.currentBlockHeight >= contract.timelock;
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
    getMempool() {
        return [...this.mempool];
    }
    findContractByHashLock(hashLock) {
        for (const [, contract] of this.htlcContracts) {
            if (contract.hashLock === hashLock && contract.chain === 'bitcoin') {
                return contract;
            }
        }
        return undefined;
    }
    generateTxId() {
        return 'btc_tx_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    }
    generateBlockHash(height) {
        const hash = crypto.createHash('sha256');
        hash.update(`block_${height}_${Date.now()}`);
        return hash.digest('hex');
    }
    hashSecretInternal(secret) {
        const hash = crypto.createHash('sha256');
        hash.update(Buffer.from(secret, 'hex'));
        return hash.digest('hex');
    }
}
exports.BitcoinRpcClient = BitcoinRpcClient;
//# sourceMappingURL=bitcoin-rpc.js.map