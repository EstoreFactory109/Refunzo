import { useEffect, useState } from 'react';
import { listingImageUrl } from '../lib/listingImage';

/**
 * A product thumbnail. The stored picture name is turned into its address (lib/listingImage.ts); when there is no picture, or it cannot be loaded (the file is not on
 * the server), a plain box with an image icon takes its place - never a broken-image symbol.
 */
export function ItemImage({ src, size = 56 }: { src?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  const url = listingImageUrl(src);
  if (!url || failed) return <span className="ui-detail-img ui-img-none" style={{ width: size, height: size }} aria-hidden="true"><i className="fa fa-image" /></span>;
  return <img className="ui-detail-img" src={url} alt="" width={size} height={size} loading="lazy" onError={() => setFailed(true)} />;
}
