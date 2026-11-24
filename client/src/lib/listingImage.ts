/**
 * Where a product picture can be loaded from. The database stores the picture's FILE NAME in the old server's form - `ImageUpload\\<hash>.jpg` (older rows, with a
 * backslash) or `imageupload/<hash>.jpg` (rows the importer writes now) - and the Node server serves those files from FILE_STORAGE_ROOT under `/app/imageupload/`.
 * The stored text is relative and uses a backslash, so used as it is it only resolves from some pages (and not at all from others): it is turned into one absolute address.
 */
export const IMAGE_BASE = '/app/imageupload';

export function listingImageUrl(stored: string | null | undefined): string | null {
  const raw = (stored ?? '').trim();
  if (raw === '') return null;
  if (/^(data:|blob:|https?:\/\/)/i.test(raw)) return raw; // already a full address
  const path = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^app\//i, '').replace(/^imageupload\//i, '');
  if (path === '') return null;
  return `${IMAGE_BASE}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
