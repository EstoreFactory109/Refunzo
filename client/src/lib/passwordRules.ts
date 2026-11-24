/**
 * The one password rule of the app, identical to the server's (server/src/common/passwordRules.ts): at least 8 characters, an upper-case letter,
 * a lower-case letter and one of PASSWORD_SPECIALS. Used by sign-up (Index), ResetPassword and the change-password form (Password).
 */
export const PASSWORD_SPECIALS = '!@#$%^&*()_-+={}[]:';
export const PASSWORD_RULE_MESSAGE = '1 uppercase, 1 lowercase, 1 special char, at least 8 chars.';

export function isStrongPassword(p: string | null | undefined): boolean {
  if (typeof p !== 'string' || p.length < 8) return false;
  return /[A-Z]/.test(p) && /[a-z]/.test(p) && [...p].some((c) => PASSWORD_SPECIALS.includes(c));
}

/** An e-mailed one-time code: exactly six digits, kept as a string so a leading 0 is fine ("-12345" or "12345" are not). */
export const isSixDigitOtp = (s: string | null | undefined): boolean => typeof s === 'string' && /^\d{6}$/.test(s.trim());
