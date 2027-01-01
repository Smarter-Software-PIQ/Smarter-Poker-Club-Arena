import { computeScaledDimensions, decodeRaster } from './compressImageForUpload';

const PHOTO_MAX_EDGE = 1536;
/**
 * A phone photo is often 4 to 12 MB and the Hub accepts 3 MB. JPEG, not WebP:
 * Safari cannot encode WebP, so compressImageForUpload would send the original.
 */
export async function photoData(file: File): Promise<string> {
  const unreadable = Error('Could Not Read The Photo. Choose Another File.');
  const picture = await decodeRaster(file);
  if (!picture) throw unreadable;
  try {
    const size = computeScaledDimensions(picture.width, picture.height, PHOTO_MAX_EDGE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const pen = canvas.getContext('2d');
    if (!pen) throw unreadable;
    pen.fillStyle = '#ffffff';
    pen.fillRect(0, 0, size.width, size.height);
    pen.drawImage(picture.source, 0, 0, size.width, size.height);
    const data = canvas.toDataURL('image/jpeg', 0.88);
    if (!data.startsWith('data:image/jpeg;base64,')) throw unreadable;
    return data;
  } finally {
    picture.release();
  }
}
