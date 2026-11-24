import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPasswordCrypto } from '../../src/common/encryption.js';
import { serializeString } from '../../src/common/formatter.js';

// Throw-away constants — identical to the ones passed to scripts/golden/cryptoharness. NOT the production values.
const KEY = 'TEST-KEY-0123456789-abcdefghijklmnop';
const IV = 'TEST-IV-0123456789-abcdefghijklmnop';

type Row = [string, string | null, string | null, string | null];
const rows = JSON.parse(readFileSync(new URL('../fixtures/cryptoGolden.json', import.meta.url), 'utf8')) as Row[];
const crypto = createPasswordCrypto(KEY, IV);

describe('password crypto == real .NET EncryptionCommon + DataContractSerializer (golden vectors)', () => {
  it('has the expected vector count and no .NET errors', () => {
    expect(rows.length).toBe(22);
    expect(rows.filter((r) => r[3] !== null)).toEqual([]);
  });
  it.each(rows.map((r) => [JSON.stringify(r[0]).slice(0, 40), r] as const))('%s: XML wrapper bytes are identical', (_n, [input, xml]) => {
    expect(serializeString(input).toString('utf8')).toBe(xml);
  });
  it.each(rows.map((r) => [JSON.stringify(r[0]).slice(0, 40), r] as const))('%s: ciphertext is byte-identical and decrypts back', (_n, [input, , hex]) => {
    expect(crypto.encrypt(input).toString('hex').toUpperCase()).toBe(hex);
    expect(crypto.decrypt(Buffer.from(hex!, 'hex'))).toBe(input);
  });
});
