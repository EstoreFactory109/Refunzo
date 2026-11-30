import { gunzipSync } from 'node:zlib';

/** AmazonMarketplaceHelper.CountryDomainMap (OrdinalIgnoreCase). */
export const COUNTRY_DOMAIN: Record<string, string> = {
  ARE: '.ae', AUS: '.com.au', BEL: '.be', BRA: '.com.br', CAN: '.ca', DEU: '.de', EGY: '.eg', ESP: '.es', FRA: '.fr', GBR: '.co.uk', IND: '.in', IE: '.ie', ITA: '.it',
  JPN: '.co.jp', MEX: '.com.mx', NLD: '.nl', POL: '.pl', SAU: '.sa', SGP: '.sg', SWE: '.se', TUR: '.com.tr', USA: '.com', ZAF: '.co.za',
};

export function getSellerUrl(countryCode: string, sellerId: string): string {
  const domain = COUNTRY_DOMAIN[countryCode.toUpperCase()];
  if (domain === undefined) throw new Error(`Invalid country code: ${countryCode}`);
  return `https://www.amazon${domain}/sp?ie=UTF8&seller=${sellerId}`;
}

/** GZip when it is gzip, otherwise the bytes as UTF-8 text. */
export function tryDecompressGzip(data: Buffer): string {
  try {
    return gunzipSync(data).toString('utf8');
  } catch {
    return data.toString('utf8');
  }
}
