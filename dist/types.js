"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RpcHttpError = exports.RpcTimeoutError = void 0;
class RpcTimeoutError extends Error {
    constructor(chain, method, message = 'RPC request timed out') {
        super(message);
        this.name = 'RpcTimeoutError';
        this.chain = chain;
        this.method = method;
    }
}
exports.RpcTimeoutError = RpcTimeoutError;
class RpcHttpError extends Error {
    constructor(chain, statusCode, message) {
        super(message);
        this.name = 'RpcHttpError';
        this.chain = chain;
        this.statusCode = statusCode;
    }
}
exports.RpcHttpError = RpcHttpError;
//# sourceMappingURL=types.js.map