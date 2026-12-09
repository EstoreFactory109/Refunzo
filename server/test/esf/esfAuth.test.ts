import { describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { createEsfAuth, EsfAuthError } from '../../src/esf/esfAuth.js';
import { createEsfPlatform, EsfCallError } from '../../src/esf/platform.js';
import { fakeEsf } from './fakeEsf.js';

describe('eStore Factory tokens (node:crypto RS256)', () => {
  const esf = fakeEsf();
  const auth = createEsfAuth({ baseUrl: 'https://esf.test/', audience: 'refunzo', fetchImpl: esf.fetchImpl });

  it('accepts eStore Factory service tokens with the scope, and checks every rule', async () => {
    const claims = await auth.verifyServiceToken(esf.service('accounts:write billing:write'), 'billing:write');
    expect(claims.scopes).toEqual(['accounts:write', 'billing:write']);
    const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as EsfAuthError).code; } };
    expect(await code(auth.verifyServiceToken(esf.service('accounts:write'), 'billing:write'))).toBe('SCOPE');
    expect(await code(auth.verifyServiceToken(esf.service('x', { aud: 'sellerqi' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(esf.service('x', { sub: 'bidbison' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(esf.service('x', { iss: 'someone' })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(esf.service('x', { token_use: 'user' })))).toBe('TOKEN');
    const now = Math.floor(Date.now() / 1000);
    expect(await code(auth.verifyServiceToken(esf.service('x', { iat: now - 700, exp: now - 10 })))).toBe('TOKEN'); // expired
    expect(await code(auth.verifyServiceToken(esf.service('x', { exp: now + 3600 })))).toBe('TOKEN'); // lives too long
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expect(await code(auth.verifyServiceToken(esf.signToken({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service' }, { key: other })))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(esf.signToken({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service' }, { alg: 'HS256' })))).toBe('TOKEN');
    const [h, , s] = esf.service('x').split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service', scope: 'everything' })).toString('base64url');
    expect(await code(auth.verifyServiceToken(`${h}.${forged}.${s}`))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken(''))).toBe('TOKEN');
    expect(await code(auth.verifyServiceToken('a.b'))).toBe('TOKEN');
  });

  it('accepts the person\'s login token only for the apps audience', async () => {
    expect((await auth.verifyUserToken(esf.user('11111111-1111-4111-8111-111111111111'))).sub).toBe('11111111-1111-4111-8111-111111111111');
    await expect(auth.verifyUserToken(esf.service('x'))).rejects.toThrow(/audience/);
  });

  it('reloads the keys for an unknown key id, but at most every 30 seconds', async () => {
    const fresh = fakeEsf();
    const a = createEsfAuth({ baseUrl: 'https://esf.test', audience: 'refunzo', fetchImpl: fresh.fetchImpl });
    await a.verifyServiceToken(fresh.service('x'));
    expect(fresh.jwksCalls()).toBe(1);
    await expect(a.verifyServiceToken(fresh.signToken({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service' }, { kid: 'rotated' }))).rejects.toThrow(/unknown key/);
    await expect(a.verifyServiceToken(fresh.signToken({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service' }, { kid: 'other' }))).rejects.toThrow(/unknown key/);
    expect(fresh.jwksCalls()).toBe(2);
  });

  it('reports a JWKS that cannot be loaded as JWKS (the caller answers 503)', async () => {
    const down = createEsfAuth({ baseUrl: 'https://esf.test', audience: 'refunzo', fetchImpl: (async () => new Response('', { status: 502 })) as typeof fetch });
    await expect(down.verifyServiceToken(esf.service('x'))).rejects.toMatchObject({ code: 'JWKS' });
  });
});

describe('calling eStore Factory', () => {
  const env = { ESF_BASE_URL: 'https://esf.test', ESF_CLIENT_ID: 'cid', ESF_CLIENT_SECRET: 'sec', ESF_APP_URL: 'https://app.esf.test/', ESF_SHARED_LOGIN: true };

  it('gets a token with the client credentials, renews it with the refresh token, and retries once after a 401', async () => {
    const grants: string[] = [];
    let issued = 0;
    let rejectNext = false;
    const seen: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/oauth/token')) {
        const params = new URLSearchParams(String(init?.body));
        grants.push(params.get('grant_type')!);
        issued++;
        return new Response(JSON.stringify({ access_token: `at${issued}`, expires_in: 600, refresh_token: `rt${issued}`, refresh_token_expires_in: 86400 }), { status: 200 });
      }
      const auth = new Headers(init?.headers).get('authorization')!;
      seen.push(auth);
      if (rejectNext) { rejectNext = false; return new Response(JSON.stringify({ error: 'invalid_token' }), { status: 401 }); }
      if (String(url).endsWith('/refused')) return new Response(JSON.stringify({ error: 'Unknown person.', code: 'UNKNOWN_USER' }), { status: 404 });
      return new Response(JSON.stringify({ data: { ok: true, body: init?.body ? JSON.parse(String(init.body)) : null } }), { status: 200 });
    }) as typeof fetch;
    const platform = createEsfPlatform(env, fetchImpl)!;
    expect(platform.accountUrl).toBe('https://app.esf.test/account/');
    expect(platform.signInUrl).toBe('https://app.esf.test/sign-in/?service=refunzo');
    expect(await platform.call!('POST', '/billing/refunzo/usage', { a: 1 })).toEqual({ ok: true, body: { a: 1 } });
    await platform.call!('GET', '/x');
    expect(grants).toEqual(['client_credentials']);
    rejectNext = true;
    await platform.call!('GET', '/x');
    expect(grants).toEqual(['client_credentials', 'refresh_token']);
    expect(seen.slice(-2)).toEqual(['Bearer at1', 'Bearer at2']);
    await expect(platform.call!('GET', '/refused')).rejects.toMatchObject({ status: 404, code: 'UNKNOWN_USER', message: 'Unknown person.' });
    await expect(platform.call!('GET', '/refused')).rejects.toBeInstanceOf(EsfCallError);
  });

  it('is off without ESF_BASE_URL, and cannot call without client credentials', () => {
    expect(createEsfPlatform({ ...env, ESF_BASE_URL: '' })).toBeNull();
    expect(createEsfPlatform({ ...env, ESF_CLIENT_SECRET: '' })!.call).toBeNull();
  });
});
