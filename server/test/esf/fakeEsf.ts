import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/** eStore Factory's side for the tests: an RS256 key, its JWKS, and tokens signed like eStore Factory signs them. */
export function fakeEsf(kid = 'k1') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'RS256', use: 'sig' };
  let jwksCalls = 0;
  const signToken = (claims: Record<string, unknown>, o: { key?: KeyObject; kid?: string; alg?: string } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: o.alg ?? 'RS256', typ: 'JWT', kid: o.kid ?? kid })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ iss: 'estorefactory', iat: now, exp: now + 300, jti: `j${Math.random()}`, ...claims })).toString('base64url');
    const sig = sign('RSA-SHA256', Buffer.from(`${header}.${body}`), o.key ?? privateKey).toString('base64url');
    return `${header}.${body}.${sig}`;
  };
  const service = (scope: string, extra: Record<string, unknown> = {}) => signToken({ sub: 'estorefactory', aud: 'refunzo', token_use: 'service', scope, ...extra });
  const user = (sub: string, extra: Record<string, unknown> = {}) => signToken({ sub, aud: 'estorefactory-apps', token_use: 'user', email: 'a@b.c', ...extra });
  const fetchImpl = (async (url: string) => {
    if (String(url).endsWith('/.well-known/jwks.json')) { jwksCalls++; return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }); }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { signToken, service, user, fetchImpl, jwksCalls: () => jwksCalls, privateKey };
}
