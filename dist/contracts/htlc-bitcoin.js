"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HtlcBitcoinContract = void 0;
class HtlcBitcoinContract {
    constructor(client) {
        this.client = client;
    }
    async lock(sender, recipient, amount, hashLock, lockDurationBlocks) {
        const currentHeight = await this.client.getBlockHeight();
        const timelock = currentHeight + lockDurationBlocks;
        const txid = await this.client.createHtlcLock(sender, recipient, amount, hashLock, timelock);
        return { txid, timelock };
    }
    async claim(lockTxid, secret) {
        return this.client.claimHtlc(lockTxid, secret);
    }
    async refund(lockTxid) {
        return this.client.refundHtlc(lockTxid);
    }
    async isTimelockExpired(hashLock) {
        return this.client.checkTimelockExpired(hashLock);
    }
    getContract(hashLock) {
        return this.client.getHtlcContractByHashLock(hashLock);
    }
    async getBlockHeight() {
        return this.client.getBlockHeight();
    }
}
exports.HtlcBitcoinContract = HtlcBitcoinContract;
//# sourceMappingURL=htlc-bitcoin.js.map