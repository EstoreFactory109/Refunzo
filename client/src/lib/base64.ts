/** Convert.ToBase64String(byte[]) */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Convert.ToBase64String(Encoding.UTF8.GetBytes(s)) */
export const utf8ToBase64 = (s: string): string => bytesToBase64(new TextEncoder().encode(s));

/** IBrowserFile.WriteToStreamAsync into a MemoryStream: the raw bytes of the file. */
export function readFileBytes(file: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}
