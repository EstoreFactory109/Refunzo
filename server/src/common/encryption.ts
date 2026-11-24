import { createCipheriv, createDecipheriv } from 'node:crypto';
import { deserializeString, serializeString } from './formatter.js';

/**
 * Port of EncryptionCommon (used for Persons.Password): AES, 192-bit key, 128-bit block, CBC, PKCS7.
 * Key = first 24 bytes of UTF-8(AES_KEY), IV = first 16 bytes of UTF-8(AES_IV) — the strings are used as ASCII text, NOT hex-decoded.
 * Plaintext is the DataContractSerializer XML of the string (see formatter.ts). Output is deterministic (fixed IV, no salt).
 */
export interface PasswordCrypto {
  encrypt(plain: string): Buffer;
  decrypt(cipher: Buffer): string | null;
}

export function createPasswordCrypto(keyString: string, ivString: string): PasswordCrypto {
  const key = Buffer.from(keyString, 'utf8').subarray(0, 24);
  const iv = Buffer.from(ivString, 'utf8').subarray(0, 16);
  if (key.length !== 24) throw new Error('AES_KEY must provide at least 24 UTF-8 bytes (AES-192).');
  if (iv.length !== 16) throw new Error('AES_IV must provide at least 16 UTF-8 bytes.');
  return {
    encrypt(plain) {
      const c = createCipheriv('aes-192-cbc', key, iv); // PKCS7 padding is the Node default
      return Buffer.concat([c.update(serializeString(plain)), c.final()]);
    },
    decrypt(cipher) {
      const d = createDecipheriv('aes-192-cbc', key, iv);
      return deserializeString(Buffer.concat([d.update(cipher), d.final()]));
    },
  };
}
