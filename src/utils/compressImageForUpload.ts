/**
 * Client-side raster downscale and WebP re-encoder for user-uploaded avatars,
 * club logos, and club banners before Supabase Storage upload.
 *
 * Gracefully returns the original File/Blob unchanged when:
 *  - the payload is already small (< 60 KB by default),
 *  - the payload is non-raster or animated/vector (SVG, GIF),
 *  - canvas 2D or WebP encoding is unavailable (SSR, headless/jsdom tests), or
 *  - decoding/encoding fails or produces larger bytes without dimension reduction.
 */

export const AVATAR_UPLOAD_MAX_DIMENSION = 256;
export const CLUB_IMAGE_UPLOAD_MAX_DIMENSION = 512;
export const DEFAULT_UPLOAD_WEBP_QUALITY = 0.85;
export const UPLOAD_SKIP_SMALL_BYTES = 60 * 1024;

const RASTER_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const SKIP_EXTENSION_RE = /\.(svg|gif)$/i;
const IMAGE_DECODE_TIMEOUT_MS = 4_000;

export interface CompressImageOptions {
  /** Maximum longest-edge dimension in pixels (256 for avatars, 512 for club logos/banners). */
  maxDimension?: number;
  /** WebP encoder quality in [0, 1] (default 0.85). */
  quality?: number;
  /** Skip compression when input byte size is strictly below this floor (default 60 KB). */
  minBytesToCompress?: number;
}

interface DecodedRaster {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

function isJsdomWithoutBitmapMock(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /\b(?:jsdom|happy-dom)\b/i.test(ua) && typeof createImageBitmap !== 'function';
}

function replaceExtensionWithWebp(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'upload.webp';
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) return `${trimmed}.webp`;
  return `${trimmed.slice(0, dot)}.webp`;
}

export async function decodeRaster(blob: Blob): Promise<DecodedRaster | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => {
            try {
              bitmap.close();
            } catch {
              /* ignore */
            }
          },
        };
      }
      bitmap?.close?.();
    } catch {
      /* fall through to HTMLImageElement decoder when available */
    }
  }

  if (
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    isJsdomWithoutBitmapMock()
  ) {
    return null;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement | null>((resolve) => {
      const el = new Image();
      const timer = setTimeout(() => {
        el.onload = null;
        el.onerror = null;
        resolve(null);
      }, IMAGE_DECODE_TIMEOUT_MS);
      el.onload = () => {
        clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      el.src = objectUrl;
    });
    if (!img || !(img.naturalWidth > 0) || !(img.naturalHeight > 0)) {
      return null;
    }
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => {
        img.src = '';
      },
    };
  } finally {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      /* ignore */
    }
  }
}

function encodeCanvasWebp(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size === 0 || blob.type !== 'image/webp') {
            resolve(null);
            return;
          }
          resolve(blob);
        },
        'image/webp',
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxDimension: number
): { width: number; height: number; scaled: boolean } {
  const safeMax = Math.max(1, Math.round(maxDimension));
  const longest = Math.max(width, height);
  if (longest <= safeMax) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      scaled: false,
    };
  }
  const ratio = safeMax / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true,
  };
}

export async function compressImageForUpload(
  input: File,
  options?: CompressImageOptions
): Promise<File>;
export async function compressImageForUpload(
  input: Blob,
  options?: CompressImageOptions
): Promise<Blob>;
export async function compressImageForUpload(
  input: File | Blob,
  options: CompressImageOptions = {}
): Promise<File | Blob> {
  if (!input || typeof input.size !== 'number') return input;

  const maxDimension = options.maxDimension ?? AVATAR_UPLOAD_MAX_DIMENSION;
  const quality = Math.min(1, Math.max(0.1, options.quality ?? DEFAULT_UPLOAD_WEBP_QUALITY));
  const minBytes = options.minBytesToCompress ?? UPLOAD_SKIP_SMALL_BYTES;

  if (input.size < minBytes) return input;

  const mime = (input.type || '').toLowerCase();
  if (!RASTER_MIME_TYPES.has(mime)) return input;
  if (input instanceof File && SKIP_EXTENSION_RE.test(input.name)) return input;

  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return input;
  }
  if (isJsdomWithoutBitmapMock()) {
    return input;
  }

  const decoded = await decodeRaster(input);
  if (!decoded) return input;

  try {
    const target = computeScaledDimensions(decoded.width, decoded.height, maxDimension);
    const canvas = document.createElement('canvas');
    if (!canvas) return input;
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return input;

    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

    const encoded = await encodeCanvasWebp(canvas, quality);
    if (!encoded) return input;

    // Never inflate an image whose dimensions were already within budget.
    if (!target.scaled && encoded.size >= input.size) {
      return input;
    }

    if (input instanceof File) {
      return new File([encoded], replaceExtensionWithWebp(input.name), {
        type: 'image/webp',
        lastModified: input.lastModified,
      });
    }
    return encoded;
  } catch {
    return input;
  } finally {
    decoded.release();
  }
}

export function compressAvatarForUpload(file: File): Promise<File> {
  return compressImageForUpload(file, {
    maxDimension: AVATAR_UPLOAD_MAX_DIMENSION,
    quality: DEFAULT_UPLOAD_WEBP_QUALITY,
  });
}

export function compressClubImageForUpload(file: File): Promise<File> {
  return compressImageForUpload(file, {
    maxDimension: CLUB_IMAGE_UPLOAD_MAX_DIMENSION,
    quality: DEFAULT_UPLOAD_WEBP_QUALITY,
  });
}
