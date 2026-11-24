import { createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPasswordCrypto } from '../../src/common/encryption.js';
import { deserializeString, serializeString, xmlEscapeText } from '../../src/common/formatter.js';

// Throw-away test constants — NOT the production values.
const KEY = 'TEST-KEY-0123456789-abcdefghijklmnop';
const IV = 'TEST-IV-0123456789-abcdefghijklmnop';
const NS = 'http://schemas.microsoft.com/2003/10/Serialization/';

describe('DataContractSerializer(string) wrapper', () => {
  it('matches the documented byte format (no declaration, no BOM)', () => {
    expect(serializeString('abc').toString('utf8')).toBe(`<string xmlns="${NS}">abc</string>`);
    expect(serializeString('abc')[0]).toBe(0x3c);
  });
  it('escapes & < > and CR', () => {
    expect(xmlEscapeText('a&b<c>d\re')).toBe('a&amp;b&lt;c&gt;d&#xD;e');
    expect(serializeString('p&w').toString('utf8')).toBe(`<string xmlns="${NS}">p&amp;w</string>`);
  });
  it('round-trips awkward characters, unicode and the empty string', () => {
    for (const s of ['', 'pa$$w0rd', 'a&b<c>d"e\'f', 'ünïcödé 日本語 😀', 'line1\r\nline2', '  spaced  ']) {
      expect(deserializeString(serializeString(s))).toBe(s);
    }
  });
  it('reads the self-closing empty form too', () => {
    expect(deserializeString(Buffer.from(`<string xmlns="${NS}" />`))).toBe('');
  });
  it('rejects non-string payloads', () => expect(() => deserializeString(Buffer.from('<int>1</int>'))).toThrow());
});

describe('AES-192-CBC password crypto', () => {
  const c = createPasswordCrypto(KEY, IV);
  it('round-trips', () => {
    for (const s of ['x', 'Hello World!', 'p&ss<w>rd', 'ünï']) expect(c.decrypt(c.encrypt(s))).toBe(s);
  });
  it('is deterministic (fixed IV, no salt) and block aligned', () => {
    expect(c.encrypt('same').equals(c.encrypt('same'))).toBe(true);
    expect(c.encrypt('same').length % 16).toBe(0);
    expect(c.encrypt('a').equals(c.encrypt('b'))).toBe(false);
  });
  it('plaintext under the cipher is exactly the XML wrapper, key = first 24 UTF-8 bytes, IV = first 16', () => {
    const d = createDecipheriv('aes-192-cbc', Buffer.from(KEY, 'utf8').subarray(0, 24), Buffer.from(IV, 'utf8').subarray(0, 16));
    const plain = Buffer.concat([d.update(c.encrypt('secret')), d.final()]).toString('utf8');
    expect(plain).toBe(`<string xmlns="${NS}">secret</string>`);
  });
  it('wrong key does not decrypt', () => {
    const other = createPasswordCrypto('OTHER-KEY-0123456789-abcdefghijkl', IV);
    expect(() => other.decrypt(c.encrypt('secret'))).toThrow();
  });
  it('rejects too-short key / IV', () => {
    expect(() => createPasswordCrypto('short', IV)).toThrow(/AES_KEY/);
    expect(() => createPasswordCrypto(KEY, 'short')).toThrow(/AES_IV/);
  });
});

describe('deserializeString tolerates a UTF-8 BOM (as a .NET reader would)', () => {
  it('strips it', () => {
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), serializeString('hi')]);
    expect(deserializeString(withBom)).toBe('hi');
  });
});
