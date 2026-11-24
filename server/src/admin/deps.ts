import type { Env } from '../config/env.js';
import type { EmailService } from '../services/emailService.js';
import type { OtpStore } from '../services/otpStore.js';
import type { RateLimiter } from '../http/rateLimit.js';
import type { Repositories } from '../repositories/index.js';
import type { AdminRepositories } from './repositories/index.js';
import type { GridCache } from '../cache/gridCache.js';

/** Everything the admin controllers need (a subset of the customer AppDeps plus the admin repositories). */
export interface AdminDeps {
  env: Pick<Env, 'APP_PUBLIC_URL'>;
  repos: Repositories;
  admin: AdminRepositories;
  email: EmailService;
  otp: OtpStore;
  limiter: RateLimiter;
  /** DateTime.Now in APP_TZ (naive) */
  now: () => Date;
  cache?: GridCache;
}
