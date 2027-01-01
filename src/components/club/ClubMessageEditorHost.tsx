/**
 * THE ONE CLUB MESSAGE EDITOR (Dan 2026-12-06).
 *
 * Mounted once beside the routes. The Club Message row under the Player
 * Wallet Balance and the Club Message door under the profile in the menu both
 * open the editor through useClubMessageStore; this draws it on the shared
 * painted console and saves through `fn_set_club_lobby_message`. One cap
 * (CLUB_ENTRY_MESSAGE_MAX), one rule for who may write.
 *
 * Who may write is the server's answer, never a role label read here: the
 * club's owner, co-owners and admins, and the owner of the union the club
 * plays in. The read below asks before the box is offered, and the save is
 * refused by the same rule if anything changed in between.
 */

import { useEffect, useRef, useState } from 'react';
import Modal from '../common/Modal';
import { useToast } from '../common/Toast';
import { SpadeConsole } from '../console/SpadeConsole';
import { supabase } from '../../lib/supabase';
import { useAuthUser } from '../../hooks/useAuthUser';
import { resolvedDownline, useClubMessageStore } from '../../stores/useClubMessageStore';
import { reportError } from '../../utils/errorReporter';
import { titleCase } from '../../utils/titleCase';
import { CLUB_ENTRY_MESSAGE_MAX } from './ClubEntryMessage';
import './ClubEntryMessage.css';

export function ClubMessageEditorHost() {
  const target = useClubMessageStore((state) => state.editor);
  const closeEditor = useClubMessageStore((state) => state.closeEditor);
  const recordSaved = useClubMessageStore((state) => state.recordSaved);
  const recordAccess = useClubMessageStore((state) => state.recordAccess);
  const { user } = useAuthUser();
  const toast = useToast();
  const viewerId = user?.id ?? null;
  const downlineViewer = target?.downlineViewer;
  const clubId = target?.clubId ?? null;
  const [draft, setDraft] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const epoch = useRef(0);

  // An editor asked for before sign-out never stays open for the next account.
  useEffect(() => {
    if (target && (!viewerId || (downlineViewer && viewerId !== downlineViewer))) closeEditor();
  }, [viewerId, downlineViewer, target, closeEditor]);

  useEffect(() => {
    const mine = ++epoch.current;
    setReady(false);
    setSaving(false);
    setDraft('');
    if (!clubId || !viewerId) return;
    void (async () => {
      try {
        if (downlineViewer && viewerId !== downlineViewer) return;
        const { data, error } = downlineViewer
          ? await supabase.rpc('fn_get_downline_lobby_message', { p_club_id: clubId })
          : await supabase.rpc('fn_get_club_entry_message', {
              p_club_id: clubId,
            });
        if (error) throw error;
        if (epoch.current !== mine) return;
        const result = (data || {}) as {
          ok?: boolean;
          message?: string | null;
          can_manage?: boolean;
          can_edit?: boolean;
          viewer?: string;
        };
        const canManage = downlineViewer
          ? Boolean(result.ok && result.can_edit && result.viewer === viewerId)
          : Boolean(result.ok && result.can_manage);
        if (!downlineViewer) recordAccess(viewerId, clubId, canManage);
        if (!canManage) {
          toast.error('You Cannot Edit This Message');
          closeEditor();
          return;
        }
        setDraft(result.message?.trim() || '');
        setReady(true);
      } catch (e) {
        reportError(e, 'ClubMessageEditorHost.read');
        if (epoch.current !== mine) return;
        toast.error('Could Not Load The Club Message');
        closeEditor();
      }
    })();
  }, [clubId, downlineViewer, viewerId, recordAccess, closeEditor, toast]);

  const save = async () => {
    if (saving || !ready || !clubId || !viewerId) return;
    const mine = epoch.current;
    const next = draft.replace(/\s+/g, ' ').trim().slice(0, CLUB_ENTRY_MESSAGE_MAX);
    setSaving(true);
    try {
      const { data, error } = downlineViewer
        ? await supabase.rpc('fn_set_downline_lobby_message', {
            p_club_id: clubId,
            p_message: next,
          })
        : await supabase.rpc('fn_set_club_lobby_message', {
            p_club_id: clubId,
            p_message: next,
          });
      if (error) throw error;
      const result = (data || {}) as {
        ok?: boolean;
        reason?: string;
        lobby_message?: string | null;
      };
      if (!result.ok) {
        if (epoch.current === mine) {
          toast.error(
            result.reason === 'not_authorized'
              ? 'You Cannot Edit This Message'
              : 'Could Not Save The Club Message'
          );
        }
        return;
      }
      // The save landed whatever happens to this dialog next, so the lobby
      // row is told even if the editor was closed while it was in flight.
      if (downlineViewer) {
        useClubMessageStore
          .getState()
          .recordDownline(clubId, resolvedDownline(data, downlineViewer));
      } else recordSaved(clubId, result.lobby_message?.trim() || null);
      if (epoch.current !== mine) return;
      toast.success('Club Message Updated');
      closeEditor();
    } catch (e) {
      reportError(e, 'ClubMessageEditorHost.save');
      if (epoch.current === mine) toast.error('Could Not Save The Club Message');
    } finally {
      if (epoch.current === mine) setSaving(false);
    }
  };

  if (!target || !viewerId || (downlineViewer && viewerId !== downlineViewer)) return null;
  const clubName = target.clubName?.trim() || 'Your Club';

  return (
    <Modal
      isOpen
      onClose={closeEditor}
      size="fullscreen"
      showCloseButton={false}
      closeOnOverlay={false}
      className="club-entry-message-modal"
      ariaLabel={`Edit Club Message For ${clubName}`}
    >
      <SpadeConsole
        className="club-entry-message"
        eyebrow={titleCase(clubName)}
        title="Club Message"
        pill="Edit"
        onClose={closeEditor}
        foot="foot"
      >
        <div className="club-entry-message__body">
          <div className="club-entry-message__editor">
            <label htmlFor="club-message-editor-input">
              {downlineViewer
                ? 'Your Downline Only. Include Your Phone Number For Texts. Clear And Save To Restore The Inherited Message.'
                : 'The Message Every Player Sees When They Enter The Club'}
            </label>
            <textarea
              id="club-message-editor-input"
              value={draft}
              maxLength={CLUB_ENTRY_MESSAGE_MAX}
              rows={4}
              disabled={!ready || saving}
              placeholder={ready ? 'Tonight At 8, Double Rakeback On Every Table' : 'Loading'}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="club-entry-message__editor-foot">
              <span>
                {draft.length}/{CLUB_ENTRY_MESSAGE_MAX}
              </span>
              <div className="club-entry-message__editor-actions">
                <button
                  type="button"
                  className="club-entry-message__btn"
                  disabled={saving}
                  onClick={closeEditor}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="club-entry-message__btn club-entry-message__btn--primary"
                  disabled={!ready || saving}
                  onClick={() => void save()}
                >
                  {saving ? 'Saving' : 'Save Message'}
                </button>
              </div>
            </div>
          </div>
        </div>
      </SpadeConsole>
    </Modal>
  );
}

export default ClubMessageEditorHost;
