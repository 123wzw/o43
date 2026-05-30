import * as crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

export function generateSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(Buffer.from(secret, 'hex')).digest('hex');
}

export function verifySecret(secret: string, hashLock: string): boolean {
  return hashSecret(secret) === hashLock;
}

export function generateSwapId(): string {
  return uuidv4();
}

export function currentTimestamp(): number {
  return Math.floor(Date.now() / 1000);
}
