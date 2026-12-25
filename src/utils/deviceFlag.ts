/** A yes/no remembered on this device. null means nobody has answered here. */
export function readDeviceFlag(key: string): boolean | null {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? null : stored === '1';
  } catch {
    return null;
  }
}

export function writeDeviceFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* private mode: it holds until this page closes */
  }
}
