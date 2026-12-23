import { useEffect, useRef } from "react";
import { renderSVG } from "uqr";
import type { Session } from "@/lib/useSession";

/** A QR code that brings a phone straight into this session. The code below it is for typing by hand. */
export function ConnectDialog({ session, open, onClose }: { session: Session; open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const seen = useRef<number | null>(null);
  const { code, devices = 1, address, error } = session;

  useEffect(() => {
    if (!open) ref.current!.close();
    else if (!ref.current!.open) ref.current!.showModal();
  }, [open]);

  // Get out of the way as soon as the new device is in.
  useEffect(() => {
    if (!open || !code) {
      seen.current = null;
      return;
    }
    if (seen.current !== null && devices > seen.current) onClose();
    seen.current = devices;
  }, [code, devices, onClose, open]);

  // `address` replaces localhost, which a phone cannot open.
  const origin = open && code ? address ?? location.origin : "";

  return (
    <dialog ref={ref} className="connect" aria-labelledby="connect-title" onClose={onClose}>
      <h2 id="connect-title">Connect device</h2>
      {origin ? (
        <>
          <p>Scan with your phone’s camera.</p>
          <img src={`data:image/svg+xml,${encodeURIComponent(renderSVG(`${origin}/#join=${code}`, { border: 4 }))}`}
            alt="QR code that joins this session" width={232} height={232} />
          <p>Or open <b>{origin}</b> and enter <strong className="code">{code!.slice(0, 3)} {code!.slice(3)}</strong></p>
          {/\/\/(localhost|127\.)/.test(origin) &&
            <p className="error">This computer is not on a network, so a phone cannot reach it.</p>}
        </>
      ) : open && <p role="status">{error || "Connecting…"}</p>}
      <button type="button" className="join" onClick={onClose}>Done</button>
    </dialog>
  );
}
