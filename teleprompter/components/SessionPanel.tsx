import { useState } from "react";
import { CODE_LENGTH } from "@/lib/session";
import type { Session } from "@/lib/useSession";

/** Grouped so it is easy to read out and type. */
function Code({ code }: { code: string }) {
  const half = CODE_LENGTH / 2;
  return <strong className="code" aria-label={`Session code ${code.split("").join(" ")}`}>{code.slice(0, half)} {code.slice(half)}</strong>;
}

const others = (devices = 1) =>
  devices < 2 ? "No other device yet" : devices === 2 ? "1 other device connected" : `${devices - 1} other devices connected`;

/** In the editor: get a code for this script, or join another device with its code. */
export function SessionPanel({ session, onConnect }: { session: Session; onConnect: () => void }) {
  const [typed, setTyped] = useState("");
  const { status, code, devices, address, error } = session;

  if (code) {
    return (
      <section className="session" aria-label="Connected devices">
        <Code code={code} />
        <p role="status">
          {status === "reconnecting" ? "Reconnecting…" : others(devices)}
          {status === "live" && devices === 1 &&
            <span>. Open {address ? <b>{address}</b> : "this page"} on it and enter this code.</span>}
        </p>
        <button type="button" className="text-button" onClick={onConnect}>Connect device</button>
        <button type="button" className="text-button" onClick={session.leave}>Leave session</button>
      </section>
    );
  }
  if (status !== "off") {
    return (
      <section className="session" aria-label="Connected devices">
        <p role="status">Connecting…</p>
        <button type="button" className="text-button" onClick={session.leave}>Cancel</button>
      </section>
    );
  }
  return (
    <section className="session" aria-label="Connected devices">
      <form onSubmit={(e) => { e.preventDefault(); session.join(typed); }}>
        <label htmlFor="code">Join with a code</label>
        <input id="code" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={CODE_LENGTH + 2}
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
        <button type="submit" className="join" disabled={typed.replace(/[^a-z0-9]/gi, "").length !== CODE_LENGTH}>Join</button>
      </form>
      <button type="button" className="text-button" onClick={onConnect}>Connect device</button>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

/** In the teleprompter bar: the same facts on one line. */
export function SessionLine({ session, remote, onRemote, onConnect }: {
  session: Session; remote: boolean; onRemote: (remote: boolean) => void; onConnect: () => void;
}) {
  const { status, code, devices, error } = session;
  return (
    <div className="session-line">
      {code && <Code code={code} />}
      <span role="status">
        {status === "reconnecting" ? "Reconnecting…" : status === "connecting" ? "Connecting…" : code ? others(devices) : error}
      </span>
      {!remote && <button type="button" className="text-button" onClick={onConnect}>Connect device</button>}
      {code && (remote || devices! > 1) && <button type="button" className="text-button" onClick={() => onRemote(!remote)}>{remote ? "Show full screen" : "Use as remote"}</button>}
      {code && <button type="button" className="text-button" onClick={session.leave}>Leave</button>}
    </div>
  );
}
