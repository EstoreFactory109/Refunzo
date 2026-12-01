import { describe, expect, it } from 'vitest';
import { COUNTRY_TO_CURRENCY_ENTRY_COUNT, countryToCurrency, KeyNotFoundError } from '../../src/common/countryCurrency.js';

describe('countryToCurrency == CountryCurrencyCommon.CountryToCurrency[key]', () => {
  it('has every entry of the .NET dictionary', () => expect(COUNTRY_TO_CURRENCY_ENTRY_COUNT).toBe(254));
  it('maps normal and unusual entries exactly', () => {
    expect(countryToCurrency('US')).toBe('USD');
    expect(countryToCurrency('AU')).toBe('AUD');
    expect(countryToCurrency('GB')).toBe('GBP');
    expect(countryToCurrency('AC')).toBe('SHP');
    expect(countryToCurrency('BT')).toBe('INR');
    expect(countryToCurrency('IC')).toBe('EUR');
  });
  it('is case-sensitive and throws for absent keys (PARITY-QUIRK: no "UK")', () => {
    expect(() => countryToCurrency('UK')).toThrow(KeyNotFoundError);
    expect(() => countryToCurrency('us')).toThrow(KeyNotFoundError);
    expect(() => countryToCurrency('')).toThrow(KeyNotFoundError);
    expect(() => countryToCurrency('constructor')).toThrow(KeyNotFoundError);
  });
  it('token currency comes from the marketplace region (fix #1): SWE/POL/TUR work, MEX/ARE get the right currency', async () => {
    const { regionToCurrency, reportCountryToCurrency } = await import('../../src/common/countryCurrency.js');
    expect(['SWE', 'POL', 'TUR', 'MEX', 'ARE', 'usa', 'GBR'].map(regionToCurrency)).toEqual(['SEK', 'PLN', 'TRY', 'MXN', 'AED', 'USD', 'GBP']);
    expect(() => regionToCurrency('ZZZ')).toThrow(KeyNotFoundError);
    expect(['IE', 'ie', 'IRL'].map(regionToCurrency)).toEqual(['EUR', 'EUR', 'EUR']); // Ireland as the database stores it (was a KeyNotFound for every importer)
    expect(reportCountryToCurrency('UK')).toBe('GBP'); // fix #2
    expect(reportCountryToCurrency(' us ')).toBe('USD');
  });
});
