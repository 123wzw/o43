"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HtlcEthereumContract = void 0;
class HtlcEthereumContract {
    constructor(client) {
        this.client = client;
    }
    async lock(from, to, value, hashLock, lockDurationBlocks) {
        const currentBlock = await this.client.getBlockNumber();
        const timelock = currentBlock + lockDurationBlocks;
        const txHash = await this.client.createHtlcLock(from, to, value, hashLock, timelock);
        return { txHash, timelock };
    }
    async claim(lockTxHash, secret) {
        return this.client.claimHtlc(lockTxHash, secret);
    }
    async refund(lockTxHash) {
        return this.client.refundHtlc(lockTxHash);
    }
    async isTimelockExpired(hashLock) {
        return this.client.checkTimelockExpired(hashLock);
    }
    getContract(hashLock) {
        return this.client.getHtlcContractByHashLock(hashLock);
    }
    async getBlockNumber() {
        return this.client.getBlockNumber();
    }
}
exports.HtlcEthereumContract = HtlcEthereumContract;
//# sourceMappingURL=htlc-ethereum.js.map