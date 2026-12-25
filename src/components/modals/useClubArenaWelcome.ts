import { useEffect, useState } from 'react';
import { STORAGE_KEYS } from '../../lib/storage';

/**
 * Hook to manage first-time Club Arena entry
 */
export function useClubArenaWelcome() {
  const [showWelcome, setShowWelcome] = useState(false);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    // Check if user has already accepted
    const hasAccepted = localStorage.getItem(STORAGE_KEYS.WELCOME_ACCEPTED) === 'true';
    if (!hasAccepted) {
      setShowWelcome(true);
    }
    setIsReady(true);
  }, []);

  const acceptWelcome = () => {
    localStorage.setItem(STORAGE_KEYS.WELCOME_ACCEPTED, 'true');
    setShowWelcome(false);
  };

  const resetWelcome = () => {
    localStorage.removeItem(STORAGE_KEYS.WELCOME_ACCEPTED);
    setShowWelcome(true);
  };

  return {
    showWelcome,
    isReady,
    acceptWelcome,
    resetWelcome,
  };
}
