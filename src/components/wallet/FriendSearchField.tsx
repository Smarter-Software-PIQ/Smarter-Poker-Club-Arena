/**
 * THE RECIPIENT IS TYPED, NOT SCROLLED FOR (Dan, 2027-01-01). Replaces the
 * 1,000+ row dropdown on Send Diamonds. Only a friend picked from the
 * suggestions becomes the recipient: typed text alone never does, and editing
 * the text drops the previous pick, so the name on screen is always the
 * account that is paid. The friends themselves are read only once something is
 * typed (`onSearch`), never when the page opens.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  FRIEND_SEARCH_MIN,
  friendSearchLength,
  searchFriends,
  type SearchableFriend,
} from '../../utils/friendSearch';
import './FriendSearchField.css';

/** Eight rows fit above a phone keyboard with a short scroll. */
const SHOWN = 8;

export function FriendSearchField({
  label,
  friends,
  value,
  onChange,
  onSearch,
  failed,
  disabled,
  placeholder,
}: {
  label: string;
  /** null until they have been read. */
  friends: readonly SearchableFriend[] | null;
  /** The chosen friend's id, or '' while none is chosen. */
  value: string;
  onChange: (id: string) => void;
  /** Something was typed: the friends are needed now. */
  onSearch: () => void;
  /** The read failed; the form says so and offers the retry. */
  failed?: boolean;
  disabled?: boolean;
  placeholder: string;
}) {
  const id = useId();
  const listId = `${id}-list`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const chosen = value ? friends?.find((f) => f.id === value) : undefined;
  const matches = useMemo(() => searchFriends(friends ?? [], text), [friends, text]);
  const shown = matches.slice(0, SHOWN);
  const searching = open && !chosen && friendSearchLength(text) >= FRIEND_SEARCH_MIN;
  const listed = searching && shown.length > 0;

  useEffect(() => {
    if (listed) listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active, listed]);

  const pick = (friend: SearchableFriend) => {
    onChange(friend.id);
    setText('');
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!listed) {
        setOpen(true);
        return;
      }
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((active + step + shown.length) % shown.length);
    } else if (event.key === 'Enter' && listed) {
      event.preventDefault();
      pick(shown[active]);
    }
  };

  return (
    <div className="vault-field friend-search">
      <label className="friend-search__label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="vault-input arena-ops-well"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listed}
        aria-controls={listId}
        aria-activedescendant={listed ? `${listId}-${active}` : undefined}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        enterKeyHint="search"
        placeholder={placeholder}
        disabled={disabled}
        value={chosen ? chosen.name : text}
        onFocus={(event) => {
          setOpen(true);
          // One tap on a chosen friend, then type: the old name is replaced.
          if (chosen) event.target.select();
        }}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          if (value) onChange('');
          setText(event.target.value);
          if (friendSearchLength(event.target.value) > 0) onSearch();
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {listed && (
        <ul
          ref={listRef}
          id={listId}
          className="friend-search__list"
          role="listbox"
          aria-label={label}
        >
          {shown.map((friend, index) => (
            <li
              key={friend.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className="friend-search__option"
              // Keep the field focused, so the press lands before blur closes the list.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(friend)}
            >
              {friend.name}
            </li>
          ))}
        </ul>
      )}
      {searching && matches.length !== shown.length && (
        <p className="friend-search__hint">
          Showing {shown.length} Of {matches.length.toLocaleString()}. Keep Typing To Narrow It
          Down.
        </p>
      )}
      {searching && friends === null && !failed && (
        <p className="friend-search__hint" role="status">
          Finding Friends...
        </p>
      )}
      {searching && friends !== null && friends.length > 0 && matches.length === 0 && (
        <p className="friend-search__hint" role="status">
          No Friend Matches That Name Or Player Number.
        </p>
      )}
    </div>
  );
}
