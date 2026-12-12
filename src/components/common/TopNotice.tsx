import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './Toast.css';

// One bounded stack for ordinary toasts and interactive cards. Portals retain
// each card's own subscriptions, expiry, navigation guard and event handlers.
const Host = createContext<HTMLDivElement | null | undefined>(undefined);

export function TopNoticeHost({ children, notices }: { children: ReactNode; notices: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <Host.Provider value={host}>
      {children}
      <div
        ref={setHost}
        className="toast-container"
        role="region"
        aria-live="polite"
        aria-label="Notifications"
      >
        {notices}
      </div>
    </Host.Provider>
  );
}

export function TopNotice({ children }: { children: ReactNode }) {
  const host = useContext(Host);
  // Standalone views outside the app shell still use the same positioning.
  if (host === undefined) return <div className="toast-container">{children}</div>;
  return host ? createPortal(children, host) : null;
}
