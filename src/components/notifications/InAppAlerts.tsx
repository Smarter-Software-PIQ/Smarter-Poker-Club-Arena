/**
 * ♠ CLUB ARENA — In-App Alerts
 * Toast-style alerts with actions
 */

import React, { useState, useEffect, useCallback } from 'react';
import { formatNotificationDisplayText } from '../../lib/notificationDisplay';
import { safeErrorMessage } from '../../utils/safeErrorMessage';
import { TopNotice } from '../common/TopNotice';
import { isRetiredNotice } from '../common/noticePolicy';
import './InAppAlerts.css';

export interface Alert {
  id: string;
  type: 'success' | 'error' | 'warning' | 'info' | 'game';
  title: string;
  message?: string;
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

function isVisibleAlert(alert: Omit<Alert, 'id'>) {
  return (
    (alert.type === 'error' || alert.type === 'warning' || !!alert.action) &&
    !isRetiredNotice(alert.title) &&
    !isRetiredNotice(alert.message)
  );
}

interface InAppAlertsProps {
  alerts: Alert[];
  onDismiss: (id: string) => void;
  position?: 'top' | 'top-right';
}

export const InAppAlerts: React.FC<InAppAlertsProps> = ({
  alerts,
  onDismiss,
  position = 'top-right',
}) => {
  const visible = alerts.filter(isVisibleAlert);
  if (!visible.length) return null;
  return (
    <TopNotice>
      <div className={`in-app-alerts position-${position}`}>
        {visible.map((alert) => (
          <AlertItem key={alert.id} alert={alert} onDismiss={() => onDismiss(alert.id)} />
        ))}
      </div>
    </TopNotice>
  );
};

const AlertItem: React.FC<{ alert: Alert; onDismiss: () => void }> = ({ alert, onDismiss }) => {
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsExiting(true), alert.duration || 5000);
    return () => clearTimeout(timer);
  }, [alert.duration]);
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    if (!isExiting) return;
    const timer = setTimeout(() => dismissRef.current(), 300);
    return () => clearTimeout(timer);
  }, [isExiting]);

  const handleDismiss = () => setIsExiting(true);

  const getTypeIcon = () => {
    switch (alert.type) {
      case 'success':
        return '✓';
      case 'error':
        return '✕';
      case 'warning':
        return '⚠';
      case 'info':
        return 'ℹ';
      case 'game':
        return '▦';
    }
  };

  const displayFormatType =
    alert.type === 'error' || alert.type === 'warning' ? 'system' : alert.type;
  const displayTitle = formatNotificationDisplayText(alert.title, displayFormatType);
  const displayMessage =
    alert.message !== undefined
      ? formatNotificationDisplayText(alert.message, displayFormatType)
      : undefined;

  return (
    <div className={`alert-item type-${alert.type} ${isExiting ? 'exiting' : ''}`}>
      <div className="alert-icon">{getTypeIcon()}</div>
      <div className="alert-content">
        <span className="alert-title">{displayTitle}</span>
        {displayMessage && <span className="alert-message">{displayMessage}</span>}
      </div>
      {alert.action && (
        <button className="alert-action" onClick={alert.action.onClick}>
          {alert.action.label}
        </button>
      )}
      <button className="dismiss-btn" onClick={handleDismiss} aria-label="Dismiss Alert">
        ✕
      </button>
    </div>
  );
};

// Alert hook for easy usage
export const useAlerts = () => {
  const [alerts, setAlerts] = useState<Alert[]>([]);

  const addAlert = useCallback((alert: Omit<Alert, 'id'>) => {
    const id = Date.now().toString();
    if (!isVisibleAlert(alert)) return id;
    setAlerts((prev) => [...prev, { ...alert, id }]);
    return id;
  }, []);

  const dismissAlert = useCallback((id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const success = useCallback(
    (title: string, message?: string) => {
      return addAlert({ type: 'success', title, message });
    },
    [addAlert]
  );

  const error = useCallback(
    (title: string, message?: string) => {
      // This is a SECOND popup surface, separate from the Toast provider, so it
      // needs its own lock on Dan's rule (2026-08-20): no server error text in
      // front of a player. Titles are always hand-written literals at the call
      // site; the detail body is where a caught `e.message` would land, so that
      // is what gets sanitised. See utils/safeErrorMessage.ts.
      return addAlert({
        type: 'error',
        title,
        message: message === undefined ? undefined : safeErrorMessage(message),
        duration: 5000,
      });
    },
    [addAlert]
  );

  const warning = useCallback(
    (title: string, message?: string) => {
      return addAlert({ type: 'warning', title, message });
    },
    [addAlert]
  );

  const info = useCallback(
    (title: string, message?: string) => {
      return addAlert({ type: 'info', title, message });
    },
    [addAlert]
  );

  const game = useCallback(
    (title: string, message?: string, action?: Alert['action']) => {
      return addAlert({ type: 'game', title, message, action });
    },
    [addAlert]
  );

  return {
    alerts,
    addAlert,
    dismissAlert,
    success,
    error,
    warning,
    info,
    game,
  };
};

export default InAppAlerts;
