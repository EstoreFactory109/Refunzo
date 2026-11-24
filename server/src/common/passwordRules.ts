/**
 * Password rule enforced by the server (fixes PARITY-QUIRK 25: the original only checked in the browser, and with two different special-character sets).
 * At least 8 characters, an upper-case letter, a lower-case letter and one of the special characters below (the union of both client sets).
 */
export const PASSWORD_SPECIALS = '!@#$%^&*()_-+={}[]:';

export function isStrongPassword(p: string | null | undefined): boolean {
  if (typeof p !== 'string' || p.length < 8) return false;
  return /[A-Z]/.test(p) && /[a-z]/.test(p) && [...p].some((c) => PASSWORD_SPECIALS.includes(c));
}
