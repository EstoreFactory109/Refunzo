import { describe, expect, it } from 'vitest';
import { listingImageUrl } from './listingImage';

describe('listingImageUrl', () => {
  it('turns the stored file name (backslash or slash, any case, with or without the folder) into one absolute address', () => {
    expect(listingImageUrl('ImageUpload\\b9ba859ac08345688396d8d62873a881.jpg')).toBe('/app/imageupload/b9ba859ac08345688396d8d62873a881.jpg');
    expect(listingImageUrl('imageupload/abc.png')).toBe('/app/imageupload/abc.png');
    expect(listingImageUrl('/app/ImageUpload/abc.png')).toBe('/app/imageupload/abc.png');
    expect(listingImageUrl('abc.jpg')).toBe('/app/imageupload/abc.jpg');
    expect(listingImageUrl('  ImageUpload\\a b.jpg ')).toBe('/app/imageupload/a%20b.jpg');
  });
  it('leaves full addresses and inline pictures alone, and gives nothing for an empty value', () => {
    expect(listingImageUrl('https://m.media-amazon.com/x.jpg')).toBe('https://m.media-amazon.com/x.jpg');
    expect(listingImageUrl('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    for (const v of ['', '   ', null, undefined, 'ImageUpload\\', '/']) expect(listingImageUrl(v)).toBeNull();
  });
});
