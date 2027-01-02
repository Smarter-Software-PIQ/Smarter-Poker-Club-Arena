import { useCallback, useEffect, useRef, useState } from 'react';
import { shareLink, shareOutcomeLine } from '../lib/share';
import { getMyInviteLink, inviteShareText } from '../services/ClubInviteService';
import { reportError } from '../utils/errorReporter';

interface Options {
  /** Null while nobody is being offered the invite: no link is made or read. */
  clubId: string | null;
  clubName: string;
  inviterAlias: string;
  /** The Share & Invite sheet: the link not ready yet, or nothing here could share or copy it. */
  openSheet: () => void;
  say: (line: string, outcome: 'done' | 'nothing') => void;
}

/**
 * ONE TAP INVITES (owner order, 2027-01-02). The phone's own share sheet opens with the sender's link in it, and a
 * browser without one copies the link. The link is read before the tap, because a share sheet only opens inside one.
 * The message leaves out how many members the club has: a new club has one.
 */
export function useOneTapClubInvite({ clubId, clubName, inviterAlias, openSheet, say }: Options) {
  const [link, setLink] = useState<{ clubId: string; url: string } | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (!clubId) return;
    let live = true;
    getMyInviteLink(clubId)
      .then((mine) => {
        if (live) setLink({ clubId, url: mine.shortUrl });
      })
      .catch((error) => reportError(error, 'useOneTapClubInvite.link'));
    return () => {
      live = false;
    };
  }, [clubId]);

  return useCallback(async () => {
    if (!clubId || link?.clubId !== clubId) {
      openSheet();
      return;
    }
    if (busy.current) return;
    busy.current = true;
    const text = inviteShareText(inviterAlias, clubName);
    try {
      const outcome = await shareLink({
        source: 'ClubFirstSteps.invite',
        title: clubName,
        text,
        url: link.url,
        clipboardText: `${text}\n\n${link.url}`,
      });
      if (outcome === 'failed') openSheet();
      else
        say(
          shareOutcomeLine(outcome, 'Club Invite Link'),
          outcome === 'cancelled' ? 'nothing' : 'done'
        );
    } finally {
      busy.current = false;
    }
  }, [clubId, clubName, inviterAlias, link, openSheet, say]);
}
