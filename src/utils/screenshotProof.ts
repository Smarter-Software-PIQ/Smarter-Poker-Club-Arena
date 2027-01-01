import { computeScaledDimensions, decodeRaster } from './compressImageForUpload';

export const PROOF_MAX_SIDE = 1600;
/** What POST /api/offerwall/help takes, after the text encoding is undone. */
export const PROOF_MAX_BYTES = 3 * 1024 * 1024;

/**
 * A player's screenshot as a JPEG data URL no larger than the help desk takes, or
 * null when this browser cannot read the file as a picture. Redrawing it also
 * leaves behind anything the photo said about where it was taken.
 */
export async function screenshotProof(file: Blob): Promise<string | null> {
  const picture = await decodeRaster(file).catch(() => null);
  if (!picture) return null;
  try {
    const size = computeScaledDimensions(picture.width, picture.height, PROOF_MAX_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const pen = canvas.getContext('2d');
    if (!pen) return null;
    // JPEG has no clear parts, and a clear screenshot corner would turn black.
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, size.width, size.height);
    pen.drawImage(picture.source, 0, 0, size.width, size.height);
    for (const quality of [0.85, 0.6, 0.4]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const bytes = ((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4;
      if (dataUrl.startsWith('data:image/jpeg') && bytes > 0 && bytes <= PROOF_MAX_BYTES)
        return dataUrl;
    }
    return null;
  } catch {
    return null;
  } finally {
    picture.release();
  }
}
