import { hash, verify } from '@node-rs/argon2';

/** One-way password storage (fixes PARITY-QUIRK 21: the original stored passwords AES-encrypted with a fixed key, i.e. readable). */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(stored: string, password: string): Promise<boolean>;
}

/** argon2id with the library defaults (m = 19 MiB, t = 2, p = 1, the OWASP minimum). */
export const argon2Hasher: PasswordHasher = {
  hash: (password) => hash(password),
  verify: async (stored, password) => {
    try {
      return await verify(stored, password);
    } catch {
      return false; // malformed hash
    }
  },
};
