import { dockProfilePath } from './messengerDock.mjs';

// When the display name already is the alias, link its single occurrence.
export function PokerAlias({ conversation, account }) {
  const path = account.adminPath || dockProfilePath(conversation);
  const text = account.alias || account.name;
  if (!path) return text;
  return (
    <a
      href={'https://smarter.poker' + path}
      target="_blank"
      rel="noopener noreferrer"
      title={account.adminPath ? 'Manage Player In A New Tab' : 'Open Player Profile In A New Tab'}
      data-user-content
      style={{
        position: 'relative',
        color: 'inherit',
        textDecoration: 'underline',
        textUnderlineOffset: 2,
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
    >
      {text}
    </a>
  );
}

export function AccountLabel({ conversation, account }) {
  return (
    <>
      {account.alias && <span>{account.name} </span>}
      <PokerAlias conversation={conversation} account={account} />
    </>
  );
}
