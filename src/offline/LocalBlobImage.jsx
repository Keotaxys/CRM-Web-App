import { useEffect, useState } from 'react';

const blobKeys = new WeakMap();
let nextBlobKey = 1;

function keyForBlob(blob) {
  if (!blobKeys.has(blob)) blobKeys.set(blob, nextBlobKey++);
  return blobKeys.get(blob);
}

function BlobPreview({ blob, alt, className }) {
  const [source] = useState(() => URL.createObjectURL(blob));
  useEffect(() => () => URL.revokeObjectURL(source), [source]);
  return <img src={source} alt={alt} className={className}/>;
}

export default function LocalBlobImage({ blob, alt, className, fallback = null }) {
  return blob
    ? <BlobPreview key={keyForBlob(blob)} blob={blob} alt={alt} className={className}/>
    : fallback;
}
