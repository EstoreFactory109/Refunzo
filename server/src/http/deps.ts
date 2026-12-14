import type { Env } from '../config/env.js';
import type { EmailService } from '../services/emailService.js';
import type { OtpStore } from '../services/otpStore.js';
import type { RateLimiter } from './rateLimit.js';
import type { LwaClient } from '../integrations/lwa.js';
import type { StripeApi } from '../integrations/stripeGateway.js';
import type { Repositories } from '../repositories/index.js';
import type { GridCache } from '../cache/gridCache.js';
import type { EsfPlatform } from '../esf/platform.js';
import type { EsfStore } from '../esf/store.js';

/** eStore Factory (src/esf): present when ESF_BASE_URL is set. */
export interface EsfDeps {
  platform: EsfPlatform;
  store: EsfStore;
  /** Starts the new-client fetch now (adds the new-client-poll job). */
  kickNewClients: () => Promise<void>;
}

/** Everything the controllers need; built once at start-up (src/server.ts) and by the tests. */
export interface AppDeps {
  env: Pick<Env, 'APP_PUBLIC_URL' | 'SP_APP_SOLUTION_ID_USA' | 'SP_APP_SOLUTION_ID_AUS' | 'SP_APP_SOLUTION_ID_GBR'>;
  repos: Repositories;
  email: EmailService;
  otp: OtpStore;
  limiter: RateLimiter;
  lwa: LwaClient;
  lwaCredentials: { clientId: string; clientSecret: string };
  stripe: StripeApi;
  /** DateTime.Now in APP_TZ (naive) */
  now: () => Date;
  /** 30-minute list cache (Redis); absent in tests that do not need it: lists are then always computed live */
  cache?: GridCache;
  /** eStore Factory: internal API, common login, card on eStore Factory. Absent = Refunzo runs on its own as before. */
  esf?: EsfDeps;
}
