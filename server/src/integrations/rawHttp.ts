import http from 'node:http';
import https from 'node:https';
import { HttpRequestError } from '../common/dotnetErrors.js';

export interface RawHttp {
  /** HttpClient.GetByteArrayAsync: raw body bytes (no content-decoding, no Accept-Encoding unless given), redirects followed, non-2xx throws. */
  getBytes(url: string, headers?: Record<string, string>): Promise<Buffer>;
}

const IDLE_TIMEOUT_MS = 60_000;

/** node:http(s) on purpose: `fetch` transparently inflates gzip, but the original code gunzips (and falls back) itself. */
export const nodeHttp: RawHttp = {
  getBytes(url, headers = {}) {
    const go = (u: string, left: number): Promise<Buffer> =>
      new Promise((resolve, reject) => {
        const lib = u.startsWith('https:') ? https : http;
        const req = lib.get(u, { headers }, (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location && left > 0) {
            res.resume();
            resolve(go(new URL(res.headers.location, u).toString(), left - 1));
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            if (status < 200 || status > 299) reject(new HttpRequestError(`Response status code does not indicate success: ${status} (${res.statusMessage ?? ''}).`));
            else resolve(Buffer.concat(chunks));
          });
          res.on('error', reject);
        });
        // a connection Amazon silently drops would otherwise wait forever and hold one of the 5 worker slots for good
        req.setTimeout(IDLE_TIMEOUT_MS, () => req.destroy(new HttpRequestError(`No data received for ${IDLE_TIMEOUT_MS / 1000} seconds: ${new URL(u).host}`)));
        req.on('error', reject);
      });
    return go(url, 10);
  },
};
