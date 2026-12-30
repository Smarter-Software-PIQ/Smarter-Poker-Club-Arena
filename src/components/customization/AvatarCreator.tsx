import React, { useEffect, useRef, useState } from 'react';
import { getFreshAccessToken } from '../../lib/authToken';
import { readLocalSession } from '../../lib/authUtils';
import { publicOrigin } from '../../lib/appBase';
import { supabase } from '../../lib/supabase';
import { getAvatarWithFallback } from '../../utils/avatarGenerator';
import { invalidateOwnProfileCache } from '../../lib/ownProfile';
import { holdUnsavedWork } from '../../lib/navigationGuard';
import { computeScaledDimensions, decodeRaster } from '../../utils/compressImageForUpload';
import './AvatarCreator.css';

type Portrait = { id: string; image_url: string; is_deleted: boolean };
type Access = { vip: boolean; granted: boolean; rows: Portrait[] };
type Preview = { url: string; prompt: string };
type Props = {
  userId: string;
  current: string;
  isVip: boolean;
  onSaved: (url: string) => void;
  onBack: () => void;
};
const ideas = [
  ['samurai', 'Samurai', 'A calm samurai in silver armor with a blue headband'],
  ['fox', 'Fox', 'A clever red fox wearing a midnight blue poker jacket'],
  ['cyborg', 'Cyborg', 'A futuristic cyborg in polished chrome armor with a mirrored visor'],
];
const authError = 'Sign In Again To Create An Avatar.';
async function request(
  userId: string,
  action: 'access' | 'generate-from-text' | 'generate-from-photo' | 'edit-avatar' | 'accept',
  body?: Record<string, string>
) {
  const token = await getFreshAccessToken();
  if (!token || readLocalSession()?.userId !== userId) throw Error(authError);
  const route =
    action === 'access'
      ? '/api/gates/feature-access?featureKey=custom_avatar'
      : '/api/avatar/' + action;
  const response = await fetch(publicOrigin() + route, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(action === 'access' ? 15000 : action === 'accept' ? 30000 : 75000),
  });
  const data = await response.json().catch(() => null);
  if (readLocalSession()?.userId !== userId) throw Error(authError);
  if (response.status === 429) {
    const delay = Number(response.headers.get('Retry-After'));
    throw Error(
      delay > 0
        ? 'Please Wait ' + Math.ceil(delay) + ' Seconds Before Trying Again.'
        : 'Too Many Requests. Please Try Again Later.'
    );
  }
  if (!response.ok || !data || (body && data.success !== true))
    throw Error(
      typeof data?.error === 'string' && data.error
        ? data.error
        : 'Could Not Confirm The Request. Please Try Again.'
    );
  return data;
}
async function readAccess(userId: string): Promise<Access> {
  const [gate, rows] = await Promise.all([
    request(userId, 'access'),
    supabase
      .from('custom_avatar_gallery')
      .select('id,image_url,is_deleted')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .abortSignal(AbortSignal.timeout(15000)),
  ]);
  if (rows.error || !rows.data || !['granted', 'denied'].includes(gate.status))
    throw Error('Could Not Verify Your Access Or Saved Avatars.');
  return {
    granted: gate.status === 'granted' && gate.hasAccess === true,
    vip: gate.isVip === true,
    rows: rows.data,
  };
}
const PHOTO_MAX_BYTES = 30 * 1024 * 1024;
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
export function AvatarCreator({ userId, current, isVip, onBack, onSaved }: Props) {
  const [access, setAccess] = useState<Access>();
  const [attempt, setAttempt] = useState(0);
  const [prompt, setPrompt] = useState('');
  const [edit, setEdit] = useState('');
  const [photo, setPhoto] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [versions, setVersions] = useState<Preview[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [image, setImage] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [decode, setDecode] = useState(0);
  const [discard, setDiscard] = useState(false);
  const [remove, setRemove] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    const modal = dialog.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    modal.showModal();
    return () => {
      alive.current = false;
      modal.close();
      document.body.style.overflow = overflow;
    };
  }, []);
  useEffect(() => {
    let ignore = false;
    setError('');
    readAccess(userId)
      .then((a) => {
        if (!ignore) setAccess(a);
      })
      .catch(() => {
        if (!ignore) setError('Could Not Verify Access Or Load Your Avatars. Please Try Again.');
      });
    return () => {
      ignore = true;
    };
  }, [userId, attempt]);
  // A new Club Arena build reloads a hidden tab by itself. Generating takes about
  // twenty seconds, so a player who checks another app lost the portrait.
  const working = !!busy || !!photo || !!prompt.trim() || versions.length > 0;
  useEffect(() => (working ? holdUnsavedWork() : undefined), [working]);
  const vip = access?.vip ?? isVip;
  const available = access?.rows.filter((row) => !row.is_deleted) ?? [];
  const full = vip ? available.length >= 5 : !!access?.rows.length;
  const back = () => {
    if (pending.current) return;
    if (versions.length > 0 && !uncertain) {
      setDiscard(true);
      return;
    }
    onBack();
  };
  async function run(label: string, operation: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(label);
    setError('');
    try {
      await operation();
    } catch (err) {
      if (alive.current)
        setError(
          err instanceof Error && err.name === 'Error'
            ? err.message
            : 'Connection Interrupted. Please Try Again.'
        );
    } finally {
      pending.current = false;
      if (alive.current) setBusy('');
    }
  }
  function generate(refine = false) {
    const original = prompt.trim() || 'A portrait from my photo';
    if (!access?.granted || full || (!photo && !prompt.trim())) return;
    void run(refine ? 'Updating Your Portrait...' : 'Creating Your Portrait...', async () => {
      const data =
        refine && preview
          ? await request(userId, 'edit-avatar', {
              imageUrl: preview.url,
              originalPrompt: preview.prompt,
              editPrompt: edit.trim(),
            })
          : photo
            ? await request(userId, 'generate-from-photo', {
                photoBase64: await photoData(photo),
                prompt: original,
              })
            : await request(userId, 'generate-from-text', { prompt: original });
      const prefix = supabase.storage
        .from('custom-avatars')
        .getPublicUrl('generated/' + userId + '_').data.publicUrl;
      if (
        typeof data.imageUrl !== 'string' ||
        !data.imageUrl.startsWith(prefix) ||
        !/^[a-f0-9]{32}\.png$/.test(data.imageUrl.slice(prefix.length))
      )
        throw Error('No Valid Preview Returned. Please Try Again.');
      if (!alive.current) return;
      const next = {
        url: data.imageUrl,
        prompt: refine && preview ? (preview.prompt + '. ' + edit.trim()).slice(0, 500) : original,
      };
      setPreview(next);
      setVersions((all) => [...all, next].slice(-6));
      setImage('loading');
      setEdit('');
    });
  }
  function save() {
    if (!preview || image !== 'ready') return;
    void run('Saving Your Avatar...', async () => {
      // An interrupted save is safe to repeat only with this exact preview ID.
      setUncertain(true);
      const data = await request(userId, 'accept', {
        imageUrl: preview.url,
        prompt: preview.prompt,
      });
      if (!data.avatar?.id || data.avatar.image_url !== preview.url)
        throw Error('Save Not Confirmed. Retry This Preview.');
      invalidateOwnProfileCache(userId);
      if (alive.current) onSaved(preview.url);
    });
  }
  function deletePortrait(id: string) {
    void run('Removing Portrait...', async () => {
      const { data, error: failure } = await supabase
        .from('custom_avatar_gallery')
        .update({ is_deleted: true })
        .eq('user_id', userId)
        .eq('id', id)
        .select('id,is_deleted')
        .abortSignal(AbortSignal.timeout(15000))
        .maybeSingle();
      if (failure || data?.id !== id || !data.is_deleted)
        throw Error(
          'Could Not Confirm Removal. Choose Another Avatar First If This One Is Active.'
        );
      if (alive.current) {
        setRemove('');
        setAccess(undefined);
        setAttempt((n) => n + 1);
      }
    });
  }
  return (
    <dialog
      ref={dialog}
      className="av-create"
      aria-labelledby="av-create-title"
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <div>
          <small>PLAYER IDENTITY STUDIO</small>
          <h2 id="av-create-title">{vip ? 'Create VIP Avatar' : 'Create Custom Avatar'}</h2>
        </div>
        <button type="button" aria-label="Back To Gallery" disabled={!!busy} onClick={back}>
          ×
        </button>
      </header>
      <div className="av-create__body" aria-busy={!!busy}>
        {!access ? (
          error ? (
            <button onClick={() => setAttempt((n) => n + 1)}>Try Again</button>
          ) : (
            <p role="status">Checking Your Saved Avatars...</p>
          )
        ) : !access.granted ? (
          <p>VIP Or An Active Avatar Pass Is Required. Check Your Membership In Profile.</p>
        ) : discard ? (
          <>
            <p>
              {versions.length > 1
                ? 'Discard These Unsaved Portraits?'
                : 'Discard This Unsaved Preview?'}
            </p>
            <button onClick={() => setDiscard(false)}>Keep Editing</button>
            <button onClick={onBack}>Discard Preview</button>
          </>
        ) : full ? (
          <>
            <p>
              {vip
                ? 'All Five Slots Are Full. Remove A Saved Avatar To Create Another.'
                : 'Your One-Time Slot Has Been Used. VIP Includes Five Reusable Slots.'}
            </p>
            {vip &&
              available.map((a, i) => (
                <div className="av-create__row" key={a.id}>
                  <img
                    width="56"
                    height="56"
                    src={getAvatarWithFallback(a.image_url, a.id, 'Portrait')}
                    alt={'Portrait ' + (i + 1)}
                  />
                  {current.split('#')[0] === a.image_url ? (
                    <span>In Use</span>
                  ) : remove === a.id ? (
                    <>
                      <button disabled={!!busy} onClick={() => deletePortrait(a.id)}>
                        Confirm Removal
                      </button>
                      <button disabled={!!busy} onClick={() => setRemove('')}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button disabled={!!busy} onClick={() => setRemove(a.id)}>
                      Remove Portrait {i + 1}
                    </button>
                  )}
                </div>
              ))}
            <button disabled={!!busy} onClick={onBack}>
              View My Avatars
            </button>
          </>
        ) : preview ? (
          <>
            <img
              className="av-create__portrait"
              key={preview.url + decode}
              src={preview.url}
              alt="Generated Poker Avatar"
              onLoad={() => setImage('ready')}
              onError={() => setImage('failed')}
            />
            {image === 'failed' && (
              <>
                <p role="alert">Could Not Load Your Preview.</p>
                <button
                  onClick={() => {
                    setImage('loading');
                    setDecode((n) => n + 1);
                  }}
                >
                  Reload Preview
                </button>
              </>
            )}
            <button
              className="av-create__primary"
              disabled={!!busy || image !== 'ready'}
              onClick={save}
            >
              {uncertain && !busy ? 'Retry Save' : 'Save And Use In Arena'}
            </button>
            {versions.length > 1 && !uncertain && (
              <div className="av-create__versions" role="group" aria-label="Your Portraits">
                {versions.map((version, i) => (
                  <button
                    key={version.url}
                    disabled={!!busy}
                    aria-label={'Portrait ' + (i + 1)}
                    aria-pressed={version.url === preview.url}
                    onClick={() => {
                      if (version.url === preview.url) return;
                      setImage('loading');
                      setPreview(version);
                    }}
                  >
                    <img
                      alt=""
                      src={getAvatarWithFallback(version.url, version.url, 'Portrait', 64)}
                    />
                  </button>
                ))}
              </div>
            )}
            {uncertain && !busy ? (
              <p>Save Not Confirmed. Retry This Preview Or Return To Mine To Check.</p>
            ) : (
              <>
                <p>Your Social Profile Photo Stays The Same.</p>
                {vip && (
                  <>
                    <label htmlFor="av-edit">Refine Your Preview</label>
                    <input
                      id="av-edit"
                      value={edit}
                      maxLength={500}
                      onChange={(e) => setEdit(e.target.value)}
                      disabled={!!busy}
                      placeholder="Add Silver Sunglasses"
                    />
                    <button disabled={!!busy || !edit.trim()} onClick={() => generate(true)}>
                      Apply Edit
                    </button>
                  </>
                )}
                <div className="av-create__row">
                  <button disabled={!!busy} onClick={() => generate()}>
                    Regenerate
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={() => {
                      setPreview(undefined);
                      setError('');
                    }}
                  >
                    Change Description
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <p>
              {vip ? 5 - available.length + ' Of 5 Slots Available' : 'One Lifetime Slot Available'}
              . Preview Before Saving.
            </p>
            <div className="av-create__ideas">
              {ideas.map(([id, title, text]) => (
                <button
                  key={id}
                  disabled={!!busy}
                  aria-pressed={prompt === text}
                  onClick={() => setPrompt(text)}
                >
                  <img
                    alt=""
                    src={getAvatarWithFallback('/avatars/free/' + id + '.webp', id, title)}
                  />
                  {title}
                </button>
              ))}
            </div>
            <label htmlFor="av-prompt">Describe Your Avatar</label>
            <textarea
              id="av-prompt"
              rows={3}
              disabled={!!busy}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={500}
              placeholder="Choose An Idea Or Describe Your Own"
            />
            <p>{prompt.length}/500 · Transparent Background</p>
            <details>
              <summary>Use A Reference Photo</summary>
              <p>
                Choose Your Own JPEG, PNG Or WebP. Generating Sends This Photo To Grok For Styling.
                Previews Have Public Links.
              </p>
              <input
                type="file"
                aria-label="Reference Photo"
                disabled={!!busy}
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  setError('');
                  if (
                    file &&
                    (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
                      file.size > PHOTO_MAX_BYTES)
                  ) {
                    setPhoto(undefined);
                    e.target.value = '';
                    setError('Choose A JPEG, PNG Or WebP Up To 30 MB.');
                    return;
                  }
                  setPhoto(file);
                }}
                hidden={!!photo}
                key={photo ? 'set' : 'empty'}
              />
              {photo && (
                <button disabled={!!busy} onClick={() => setPhoto(undefined)}>
                  Remove Photo ({photo.name})
                </button>
              )}
            </details>
            <button
              className="av-create__primary"
              disabled={!!busy || (!prompt.trim() && !photo)}
              onClick={() => generate()}
            >
              Generate Avatar
            </button>
            {versions.length > 0 && (
              <button
                disabled={!!busy}
                onClick={() => {
                  setImage('loading');
                  setPreview(versions[versions.length - 1]);
                }}
              >
                Back To Your Portraits
              </button>
            )}
          </>
        )}
      </div>
      {busy && (
        <div className="av-create__status" role="status">
          {busy}
        </div>
      )}
      {error && (
        <div className="av-create__status" role="alert">
          {error}
        </div>
      )}
    </dialog>
  );
}
