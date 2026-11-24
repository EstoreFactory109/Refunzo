import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpRequestError } from '../common/dotnetErrors.js';
import type { ImageStore } from '../repositories/support.js';

/** Characters Windows (where the original ran) refuses in a file name; .NET throws IOException for them (PARITY-QUIRK 50: e.g. an image link with `?v=1`). */
// eslint-disable-next-line no-control-regex
const WINDOWS_INVALID = /[<>:"|?*\u0000-\u001f]/;

/** Listing images and report CSVs live under FILE_STORAGE_ROOT (the original wrote to C:\inetpub\wwwroot\app\wwwroot\imageupload\). */
export class FsImageStore implements ImageStore {
  constructor(private readonly root: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async download(url: string): Promise<Buffer> {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new HttpRequestError(`Response status code does not indicate success: ${res.status} (${res.statusText}).`);
    return Buffer.from(await res.arrayBuffer());
  }

  private path(name: string): string {
    if (WINDOWS_INVALID.test(name)) throw new Error('The filename, directory name, or volume label syntax is incorrect.');
    return join(this.root, name);
  }

  async saveNew(relativeFileName: string, bytes: Buffer): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.path(relativeFileName), bytes, { flag: 'wx' }); // FileMode.CreateNew
  }

  async read(relativeFileName: string): Promise<Buffer | null> {
    if (/[\\/]|\.\./.test(relativeFileName)) return null; // a bare file name only
    try {
      return await readFile(this.path(relativeFileName));
    } catch {
      return null;
    }
  }

  async writeText(relativeFileName: string, content: string): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await writeFile(this.path(relativeFileName), content, { encoding: 'utf8', flag: 'w' }); // OpenOrCreate + StreamWriter (UTF-8, no BOM)
  }
}
