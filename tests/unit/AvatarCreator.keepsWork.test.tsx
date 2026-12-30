import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUnsavedWork } from '../../src/lib/navigationGuard';

const base = 'https://fixture.invalid/custom-avatars/';
const rows = { data: [], error: null };
vi.mock('../../src/lib/authToken', () => ({ getFreshAccessToken: async () => 'fixture' }));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: 'player' }) }));
vi.mock('../../src/lib/ownProfile', () => ({ invalidateOwnProfileCache: vi.fn() }));
vi.mock('../../src/lib/supabase', () => {
  const query: Record<string, unknown> = {};
  for (const name of ['select', 'eq', 'order']) query[name] = () => query;
  query.abortSignal = async () => rows;
  return {
    supabase: {
      from: () => query,
      storage: {
        from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: base + path } }) }),
      },
    },
  };
});
const release = vi.fn();
vi.mock('../../src/utils/compressImageForUpload', async (load) => ({
  ...(await load<object>()),
  decodeRaster: async () => ({ source: {}, width: 4032, height: 3024, release }),
}));
import { AvatarCreator } from '../../src/components/customization/AvatarCreator';
import { photoData } from '../../src/utils/avatarPhotoData';

const url = (n: number) => base + 'generated/player_' + String(n).repeat(32) + '.png';
let made = 0;
let hold: Promise<void> | null = null;
const saved: string[] = [];
beforeEach(() => {
  made = 0;
  hold = null;
  saved.length = 0;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.includes('feature-access'))
      return Response.json({ status: 'granted', hasAccess: true, isVip: true });
    if (path.endsWith('/accept')) {
      const { imageUrl } = JSON.parse(String(init.body));
      saved.push(imageUrl);
      return Response.json({ success: true, avatar: { id: 'new', image_url: imageUrl } });
    }
    if (hold) await hold;
    return Response.json({ success: true, imageUrl: url(++made) });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const open = async () => {
  const onBack = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <AvatarCreator userId="player" current="" isVip onBack={onBack} onSaved={onSaved} />
  );
  await screen.findByLabelText('Describe Your Avatar');
  return { ...view, onBack, onSaved };
};
const press = (name: string) => fireEvent.click(screen.getByText(name));

describe('the avatar creator keeps the work', () => {
  it('holds automatic reloads from the first word until the creator closes', async () => {
    const view = await open();
    expect(hasUnsavedWork()).toBe(false);
    let finish = () => {};
    hold = new Promise((resolve) => (finish = resolve));
    press('Fox');
    expect(hasUnsavedWork()).toBe(true);
    press('Generate Avatar');
    expect(hasUnsavedWork()).toBe(true);
    await act(async () => finish());
    await screen.findByAltText('Generated Poker Avatar');
    expect(hasUnsavedWork()).toBe(true);
    view.unmount();
    expect(hasUnsavedWork()).toBe(false);
  });

  it('keeps the earlier portrait after Regenerate and saves the one chosen', async () => {
    const { onBack, onSaved } = await open();
    press('Fox');
    press('Generate Avatar');
    const portrait = () => screen.getByAltText('Generated Poker Avatar') as HTMLImageElement;
    await waitFor(() => expect(portrait().src).toBe(url(1)));
    press('Regenerate');
    await waitFor(() => expect(portrait().src).toBe(url(2)));
    press('Change Description');
    press('Back To Your Portraits');
    expect(portrait().src).toBe(url(2));
    fireEvent.click(screen.getByLabelText('Portrait 1'));
    expect(portrait().src).toBe(url(1));
    fireEvent.click(screen.getByLabelText('Back To Gallery'));
    expect(onBack).not.toHaveBeenCalled();
    press('Keep Editing');
    fireEvent.load(portrait());
    press('Save And Use In Arena');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(url(1)));
    expect(saved).toEqual([url(1)]);
  });

  it('sends a 12 megapixel phone photo as a 1536 pixel JPEG', async () => {
    const drawn = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: vi.fn(),
      drawImage: drawn,
    } as never);
    const encode = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,AAAA');
    const file = new File([new Uint8Array(8 * 1024 * 1024)], 'me.jpg', { type: 'image/jpeg' });
    expect(await photoData(file)).toBe('data:image/jpeg;base64,AAAA');
    expect(drawn.mock.calls[0].slice(3)).toEqual([1536, 1152]);
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.88);
    expect(release).toHaveBeenCalled();
  });
});
