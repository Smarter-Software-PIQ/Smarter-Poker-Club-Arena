import { useRef, useState } from 'react';
import { downloadBlob } from '../../utils/downloadCsv';

// Key the button by the viewer and preview. When either changes, React detaches
// the old button and the native share sheet must not receive its pending file.
export function MttFileDownload({
  filename,
  file,
  children,
}: {
  filename: string;
  file: () => Blob | null;
  children: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function send() {
    if (pending.current) return;
    const source = button.current;
    const current = () =>
      !!source?.isConnected &&
      source === button.current &&
      !source.closest('dialog:not([open]), details:not([open])');
    if (!current()) return;
    pending.current = true;
    setBusy(true);
    setNotice('');
    try {
      const blob = file();
      if (!blob) {
        setNotice('Refresh To Check The Start Time');
        return;
      }
      const sent = await downloadBlob(filename, blob, current);
      if (current() && !sent) setNotice('File Export Unavailable. Try Again.');
    } catch (error) {
      if (current())
        setNotice(
          /cancel/i.test(String(error))
            ? 'Export Canceled.'
            : 'Could Not Export The File. Try Again.'
        );
    } finally {
      pending.current = false;
      if (button.current === source) setBusy(false);
    }
  }
  return (
    <>
      <button type="button" ref={button} disabled={busy} onClick={() => void send()}>
        {busy ? 'Preparing File…' : children}
      </button>
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
