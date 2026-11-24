import { describe, expect, it } from 'vitest';
import { isEmailMethodEnabled, loadEnv } from '../src/config/env.js';

const base = {
  DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: '', DB_NAME: 'n', REDIS_URL: 'redis://x', SESSION_SECRET: 's',
  AES_KEY: 'k'.repeat(32), AES_IV: 'i'.repeat(32),
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    const e = loadEnv({ ...base });
    expect(e.APP_TZ).toBe('UTC');
    expect(e.SESSION_IDLE_MINUTES).toBe(20);
    expect(e.SES_REGION).toBe('us-west-2');
    expect(e.API_BASE_PATH).toBe('/app/api');
    expect(e.IS_EMAIL_SEND).toBe(false);
    expect(e.SPAPI_SIGV4_ENABLED).toBe(false); // off by default since fix #54
    expect(e.NEW_SELLER_NAME_METHOD).toBe(true);
  });
  it('lists every missing key at once (AES_KEY / AES_IV are optional since fix #21)', () => {
    expect(() => loadEnv({})).toThrow(/DB_HOST[\s\S]*DB_USER[\s\S]*REDIS_URL/);
    const { AES_KEY: _k, AES_IV: _i, ...noAes } = base;
    expect(loadEnv(noAes).AES_KEY).toBe('');
  });
  it('rejects a short AES key', () => expect(() => loadEnv({ ...base, AES_KEY: 'short' })).toThrow(/AES_KEY/));
  it('email toggles: missing = false; IsEmailSend gates all (SPConfigurationManager.IsEmailMethodEnabled)', () => {
    const on = loadEnv({ ...base, IS_EMAIL_SEND: 'true', EMAIL_TOGGLE_SendVerifyEmail: 'TRUE' });
    expect(isEmailMethodEnabled('SendVerifyEmail', on)).toBe(true);
    expect(isEmailMethodEnabled('SendInternalEmail', on)).toBe(false);
    const gatedOff = loadEnv({ ...base, IS_EMAIL_SEND: 'false', EMAIL_TOGGLE_SendVerifyEmail: 'true' });
    expect(isEmailMethodEnabled('SendVerifyEmail', gatedOff)).toBe(false);
  });
  it('a non-boolean toggle throws, like Convert.ToBoolean', () => {
    expect(() => loadEnv({ ...base, EMAIL_TOGGLE_SendVerifyEmail: 'yes' })).toThrow(/EMAIL_TOGGLE_SendVerifyEmail/);
    expect(() => loadEnv({ ...base, IS_EMAIL_SEND: 'maybe' })).toThrow(/IS_EMAIL_SEND/);
  });
});
