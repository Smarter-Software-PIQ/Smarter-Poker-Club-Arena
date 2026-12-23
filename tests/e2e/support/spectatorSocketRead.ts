/** Observer protocol only. The controlled synthetic phase refuses ALL upstream frames. */
export function isReadOnlySpectatorSocketType(type: string, message?: string | Buffer): boolean {
  // EngineSocketMux updates delivery priority for an existing subscription
  // when a spectator switches tabs. Only forward its exact control frame.
  if (type === 'SET_TABLE_FOCUS') {
    try {
      const frame = JSON.parse(String(message));
      return (
        frame?.type === type &&
        Object.keys(frame).length === 3 &&
        typeof frame.focused === 'boolean' &&
        typeof frame.tableId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(frame.tableId)
      );
    } catch {
      return false;
    }
  }
  return [
    'SUBSCRIBE',
    'UNSUBSCRIBE',
    'RESYNC',
    'PING',
    'PONG',
    'HEARTBEAT',
    'JOIN_LOBBY',
    'LEAVE_LOBBY',
    'CHANNEL_PING',
    'CHANNEL_PONG',
    'JOIN_PRIVATE_RECORD',
    'LEAVE_PRIVATE_RECORD',
    'JOIN_CLUB',
    'LEAVE_CLUB',
    'JOIN_TOURNAMENT',
    'LEAVE_TOURNAMENT',
  ].includes(type);
}

/** Exercise the real client foreground handler through its routed application socket. */
export function requestObserverForegroundProbe(): void {
  document.dispatchEvent(new Event('visibilitychange'));
}
