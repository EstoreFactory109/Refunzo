import { describe, expect, it } from 'vitest';
import { PASSWORD_SPECIALS, isSixDigitOtp, isStrongPassword } from './passwordRules';

describe('passwordRules', () => {
  it('matches the server rule: 8+ chars, upper, lower and one special character', () => {
    expect(PASSWORD_SPECIALS).toBe('!@#$%^&*()_-+={}[]:');
    for (const c of PASSWORD_SPECIALS) expect(isStrongPassword(`Abcdefg${c}`)).toBe(true);
    expect(isStrongPassword('Abcdefg1')).toBe(false); // no special
    expect(isStrongPassword('abcdefg!')).toBe(false); // no upper
    expect(isStrongPassword('ABCDEFG!')).toBe(false); // no lower
    expect(isStrongPassword('Abcde!')).toBe(false); // too short
    expect(isStrongPassword('Abcdefg.')).toBe(false); // "." is not in the set
    expect(isStrongPassword(null)).toBe(false);
  });

  it('OTP: exactly six digits as a string', () => {
    expect(isSixDigitOtp('123456')).toBe(true);
    expect(isSixDigitOtp('012345')).toBe(true);
    expect(isSixDigitOtp('-12345')).toBe(false);
    expect(isSixDigitOtp('12345')).toBe(false);
    expect(isSixDigitOtp('1234567')).toBe(false);
    expect(isSixDigitOtp('12a456')).toBe(false);
    expect(isSixDigitOtp('')).toBe(false);
  });
});
