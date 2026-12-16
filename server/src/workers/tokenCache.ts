import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { isNullOrWhiteSpace } from '../common/dotnetString.js';
import type { PersonTokens } from '../db/schema/entities.js';
import { lwaCredentialsFor, type AppLwaCredentials, type LwaClient } from '../integrations/lwa.js';
import type { Repositories } from '../repositories/index.js';

/** Amazon refused to renew the seller's access (refresh token revoked or invalid): nothing more can be fetched for this seller. */
export class TokenRevokedError extends Error {
  override name = 'TokenRevokedError';
}

const LIFETIME_MS = 55 * 60_000; // LWA access tokens live 3600 s; renew a little before
const RENEW_BEFORE_MS = 5 * 60_000;
const LOCK_MS = 30_000;
const REVOKED_MS = 10 * 60_000;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

export interface TokenCacheDeps {
  redis: Redis;
  lwa: LwaClient;
  lwaCredentials: AppLwaCredentials;
  repos: Repositories;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * One access token per seller, shared by every worker and task (Redis). Only the worker holding the lock asks Amazon for a new one; the others
 * wait and read it. A failed renewal marks the token in error once and makes every waiting task stop.
 */
export class TokenCache {
  constructor(private readonly d: TokenCacheDeps) {}

  private now() { return (this.d.now ?? Date.now)(); }
  private sleep(ms: number) { return (this.d.sleep ?? ((x) => new Promise<void>((r) => setTimeout(r, x))))(ms); }
  private key(id: string) { return `refunds:token:${id.toLowerCase()}`; }

  private async fresh(id: string): Promise<string | null> {
    const raw = await this.d.redis.get(this.key(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as { accessToken: string; expiresAt: number };
    return v.expiresAt - this.now() > RENEW_BEFORE_MS ? v.accessToken : null;
  }

  async accessToken(token: PersonTokens): Promise<string> {
    if (isNullOrWhiteSpace(token.refreshToken)) return token.lastAccessToken ?? ''; // as the pipeline: no refresh token, use what is stored
    const id = token.id.toLowerCase();
    const deadline = this.now() + LOCK_MS + 5_000;
    for (;;) {
      const cached = await this.fresh(id);
      if (cached) return cached;
      if (await this.d.redis.get(`refunds:token:revoked:${id}`)) throw new TokenRevokedError(`Access token of ${token.sellerPartnerId} cannot be renewed`);
      const owner = randomUUID();
      if ((await this.d.redis.set(`refunds:lock:lwa:${id}`, owner, 'PX', LOCK_MS, 'NX')) === 'OK') {
        try {
          const again = await this.fresh(id); // renewed while we were taking the lock
          if (again) return again;
          return await this.renew(token, id);
        } finally {
          await this.d.redis.eval(RELEASE, 1, `refunds:lock:lwa:${id}`, owner);
        }
      }
      if (this.now() > deadline) throw new Error(`Timed out waiting for the access token of ${token.sellerPartnerId}`);
      await this.sleep(250);
    }
  }

  private async renew(token: PersonTokens, id: string): Promise<string> {
    let accessToken: string;
    try {
      accessToken = (await this.d.lwa.getAccessToken({ ...lwaCredentialsFor(token, this.d.lwaCredentials), refreshToken: token.refreshToken, grantType: 'refresh_token' })).accessToken;
    } catch (e) {
      await this.d.redis.set(`refunds:token:revoked:${id}`, '1', 'PX', REVOKED_MS);
      await this.d.repos.personTokens.storeTokenInError(token, token.createdBy ?? token.personId);
      throw new TokenRevokedError(`Access token of ${token.sellerPartnerId} cannot be renewed: ${(e as Error).message}`);
    }
    await this.d.redis.set(this.key(id), JSON.stringify({ accessToken, expiresAt: this.now() + LIFETIME_MS }), 'PX', LIFETIME_MS);
    token.lastAccessToken = accessToken;
    await this.d.repos.personTokens.saveAccessToken(token.id, accessToken);
    return accessToken;
  }
}
