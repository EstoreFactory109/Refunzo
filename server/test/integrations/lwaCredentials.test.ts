import { describe, expect, it } from 'vitest';
import { loadLwaCredentials, lwaCredentialsFor } from '../../src/integrations/lwa.js';

const env = { LWA_CLIENT_ID: 'c', LWA_CLIENT_SECRET: 's', SPAPI_SECRET_NAME: '', SPAPI_SECRET_REGION: '' };

describe('which Amazon client renews a token', () => {
  it('loads SellerQI\'s original client only when both values are set', async () => {
    expect(await loadLwaCredentials(env)).toEqual({ clientId: 'c', clientSecret: 's' });
    expect(await loadLwaCredentials({ ...env, SELLERQI_OLD_LWA_CLIENT_ID: 'sqi', SELLERQI_OLD_LWA_CLIENT_SECRET: '' })).toEqual({ clientId: 'c', clientSecret: 's' });
    expect(await loadLwaCredentials({ ...env, SELLERQI_OLD_LWA_CLIENT_ID: 'sqi', SELLERQI_OLD_LWA_CLIENT_SECRET: 'x' }))
      .toEqual({ clientId: 'c', clientSecret: 's', sellerQiOld: { clientId: 'sqi', clientSecret: 'x' } });
  });

  it('uses the client that made the token', () => {
    const creds = { clientId: 'c', clientSecret: 's', sellerQiOld: { clientId: 'sqi', clientSecret: 'x' } };
    expect(lwaCredentialsFor({ credentialSet: 'refunzo' }, creds)).toEqual({ clientId: 'c', clientSecret: 's' });
    expect(lwaCredentialsFor({}, creds)).toEqual({ clientId: 'c', clientSecret: 's' });
    expect(lwaCredentialsFor({ credentialSet: 'sellerqi-old' }, creds)).toEqual({ clientId: 'sqi', clientSecret: 'x' });
    expect(() => lwaCredentialsFor({ credentialSet: 'sellerqi-old' }, { clientId: 'c', clientSecret: 's' })).toThrow(/SELLERQI_OLD_LWA_CLIENT_ID/);
  });
});
