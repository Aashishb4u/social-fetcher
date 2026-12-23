"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BEAT_MS, SILENT_MS, SOCKET_PATH, type Role, type State, type ToClient, type ToServer } from "./session";

const STORAGE_KEY = "teleprompter-session"; // per tab, so a refresh comes back to the same session
const SEND_MS = 50;
const STALE = -2; // epoch of a device that must take the session's position, whoever set it
const RETRY_MS = [500, 1000, 2000, 4000];

/** A scanned QR code opens `#join=CODE`. It stays in the address until the server answers. */
const scannedCode = () => new URLSearchParams(location.hash.slice(1)).get("join");
const clearScanned = () => {
  if (scannedCode()) history.replaceState(history.state, "", location.pathname + location.search);
};

/** Where the session says the script should be. */
export type Goal = { anchor: number; at: number; moving: boolean };

/** What the scroller needs from a session. Refs, because positions change many times a second. */
export type Link = {
  goal: { current: Goal | null };
  driver: { current: boolean };
  /** The reader moved the script on this device. */
  moved: (anchor: number) => void;
  /** Automatic scrolling on this device got to here. */
  report: (anchor: number, moving: boolean) => void;
};

export type Status = "off" | "connecting" | "live" | "reconnecting";

export function useSession({ role, snapshot, onState, onEnd }: {
  role: Role;
  /** The state to open a new session with. */
  snapshot: () => State;
  /** Changes from other devices. `guest` is true on a device that joined with a code. */
  onState: (patch: Partial<State>, info: { hasScreen: boolean; guest: boolean; welcome: boolean }) => void;
  /** The session is over for this device. */
  onEnd: (guest: boolean) => void;
}) {
  const [status, setStatus] = useState<Status>("off");
  const [info, setInfo] = useState<{ code: string; devices: number; address?: string } | null>(null);
  const [guest, setGuest] = useState(false);
  const [error, setError] = useState("");

  const socket = useRef<WebSocket | null>(null);
  const code = useRef<string | null>(null); // null until the server has given or accepted one
  const accepted = useRef(false); // the server knows `code`
  const wanted = useRef(false); // false once the user leaves, which stops reconnecting
  const isGuest = useRef(false);
  const queued = useRef<Partial<State>>({});
  const inFlight = useRef<Partial<State> | null>(null);
  const flushTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const retryTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const retries = useRef(0);
  const heard = useRef(0);
  const epoch = useRef(-1);
  const goal = useRef<Goal | null>(null);
  const driver = useRef(true);
  const live = useRef(false);

  const latest = useRef({ role, snapshot, onState, onEnd });
  useEffect(() => { latest.current = { role, snapshot, onState, onEnd }; });

  // A hidden tab stops scrolling, so another device must set the pace.
  const roleNow = () => (document.visibilityState === "visible" ? latest.current.role : "away");

  const post = (message: ToServer) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  };

  /** One change travels at a time; newer ones merge meanwhile, so a slow network is never flooded. */
  const flush = useCallback(() => {
    flushTimer.current = undefined;
    if (!live.current || inFlight.current || !Object.keys(queued.current).length) return;
    inFlight.current = queued.current;
    queued.current = {};
    post({ t: "change", patch: inFlight.current });
  }, []);

  const change = useCallback((patch: Partial<State>) => {
    if (!accepted.current) return; // `snapshot` covers what happens before the session opens
    Object.assign(queued.current, patch);
    flushTimer.current ??= setTimeout(flush, SEND_MS);
  }, [flush]);

  const reset = useCallback(() => {
    wanted.current = false;
    accepted.current = false;
    live.current = false;
    clearTimeout(retryTimer.current);
    clearTimeout(flushTimer.current);
    flushTimer.current = undefined;
    const old = socket.current;
    socket.current = null; // its remaining events are ignored
    old?.close();
    code.current = null;
    queued.current = {};
    inFlight.current = null;
    goal.current = null;
    driver.current = true;
    epoch.current = -1;
    setStatus("off");
    setInfo(null);
    setGuest(false);
  }, []);

  const forget = useCallback(() => {
    reset();
    clearScanned();
    try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
  }, [reset]);

  const receive = useCallback((message: ToClient) => {
    if (message.t === "refused") {
      const ended = accepted.current;
      const wasGuest = isGuest.current;
      forget();
      setError(message.reason === "busy" ? "Too many tries. Wait a minute, then try again."
        : ended ? "That session has ended." : "No session has that code. Check it and try again.");
      if (ended) latest.current.onEnd(wasGuest);
      return;
    }
    if (message.t === "progress") {
      if (message.epoch !== epoch.current || "anchor" in queued.current || (inFlight.current && "anchor" in inFlight.current)) return;
      goal.current = { anchor: message.anchor, at: performance.now(), moving: message.moving };
      return;
    }
    if (message.t !== "state") return;

    if (message.ack) inFlight.current = null;
    driver.current = message.driver;
    if (message.welcome) {
      live.current = true;
      retries.current = 0;
      code.current = message.code;
      accepted.current = true;
      clearScanned();
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ code: message.code, guest: isGuest.current }));
      } catch { /* storage blocked: a refresh leaves the session */ }
      setStatus("live");
      setGuest(isGuest.current);
    }

    // Our own unconfirmed changes win here; the server will send them back in its order.
    const pending = { ...inFlight.current, ...queued.current };
    const news = Object.fromEntries(Object.entries(message.state).filter(([key]) => !(key in pending))) as Partial<State>;

    if (news.anchor !== undefined) {
      // A screen that lost its connection kept scrolling. Where its reader is now is the truth,
      // unless someone moved the script meanwhile.
      const moved = message.epoch !== epoch.current || (message.welcome && !message.driver);
      if (moved) {
        goal.current = message.driver && message.mine && epoch.current !== STALE ? null
          : { anchor: news.anchor, at: performance.now(), moving: false };
        epoch.current = message.epoch;
      } else if (message.driver && goal.current?.moving) {
        goal.current = null; // this device sets the pace now, from where it is
      }
    }
    setInfo((old) => (old && old.code === message.code && old.devices === message.devices ? old
      : { code: message.code, devices: message.devices, address: message.address }));
    latest.current.onState(news, { hasScreen: message.hasScreen, guest: isGuest.current, welcome: message.welcome });
    flush();
  }, [flush, forget]);

  const connect = useCallback(() => {
    clearTimeout(retryTimer.current);
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${SOCKET_PATH}`);
    socket.current = ws;
    heard.current = Date.now();
    ws.onopen = () => {
      const role = roleNow();
      post(code.current ? { t: "join", role, code: code.current } : { t: "create", role, state: latest.current.snapshot() });
    };
    ws.onmessage = (event) => {
      if (socket.current !== ws) return;
      heard.current = Date.now();
      const message = JSON.parse(event.data) as ToClient;
      if (message.t === "beat") post({ t: "beat" });
      else receive(message);
    };
    ws.onclose = () => {
      if (socket.current !== ws) return;
      socket.current = null;
      live.current = false;
      // A screen keeps working alone and sends its changes later. A remote has nothing to control,
      // and a stale command from it must not reach the reader minutes afterwards.
      const screen = latest.current.role !== "remote";
      driver.current = screen;
      if (screen) queued.current = { ...inFlight.current, ...queued.current };
      else queued.current = {};
      inFlight.current = null;
      if (goal.current?.moving) goal.current = null;
      if (!wanted.current) return;
      setStatus((s) => (s === "connecting" ? s : "reconnecting"));
      retryTimer.current = setTimeout(connect, RETRY_MS[Math.min(retries.current++, RETRY_MS.length - 1)]);
    };
  }, [receive]);

  const open = useCallback((existing: string | null, asGuest: boolean, known = false) => {
    reset();
    setError("");
    wanted.current = true;
    isGuest.current = asGuest;
    code.current = existing;
    accepted.current = known;
    setStatus("connecting");
    connect();
  }, [connect, reset]);

  const create = useCallback(() => open(null, false), [open]);

  const leave = useCallback(() => {
    post({ t: "leave" });
    const wasGuest = isGuest.current;
    forget();
    setError("");
    latest.current.onEnd(wasGuest);
  }, [forget]);

  const join = useCallback((typed: string) => {
    open(typed.toUpperCase().replace(/[^A-Z0-9]/g, ""), true);
  }, [open]);

  // Join the session of a scanned link, or come back to the session after a refresh.
  useEffect(() => {
    const scan = () => {
      const scanned = scannedCode();
      if (!scanned) return;
      // Leave properly first, so a guest gets their own script back before taking the next one.
      if (accepted.current && scanned !== code.current) leave();
      if (scanned !== code.current) join(scanned);
      else clearScanned();
    };
    addEventListener("hashchange", scan);
    let saved: { code: string; guest: boolean } | null = null;
    try { saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null"); } catch { /* storage blocked */ }
    if (saved?.code && (!scannedCode() || scannedCode() === saved.code)) {
      open(saved.code, saved.guest, true);
      clearScanned();
    } else scan();
    return () => {
      removeEventListener("hashchange", scan);
      code.current = null;
      accepted.current = false;
      wanted.current = false;
      clearTimeout(retryTimer.current);
      const old = socket.current;
      socket.current = null;
      old?.close();
    };
  }, [join, leave, open]);

  useEffect(() => { if (live.current) post({ t: "role", role: roleNow() }); }, [role]);

  // Notice a dead connection quickly, and come back as soon as the network or the tab does.
  useEffect(() => {
    const drop = () => {
      const ws = socket.current;
      ws?.close();
      ws?.onclose?.(new CloseEvent("close")); // close() alone can wait a long time for a lost network
    };
    const retryNow = () => { if (wanted.current && !socket.current) { retries.current = 0; connect(); } };
    const check = () => { if (socket.current && Date.now() - heard.current > SILENT_MS) drop(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        epoch.current = STALE; // this tab stood still
        check();
        retryNow();
      }
      if (live.current) post({ t: "role", role: roleNow() });
    };
    const timer = setInterval(check, BEAT_MS);
    addEventListener("offline", drop);
    addEventListener("online", retryNow);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      removeEventListener("offline", drop);
      removeEventListener("online", retryNow);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [connect]);

  const link = useMemo<Link>(() => ({
    goal,
    driver,
    moved: (anchor) => {
      goal.current = null;
      change({ anchor });
    },
    report: (anchor, moving) => {
      // Still on its way to a place another device chose: reporting now would undo that move.
      if (live.current && driver.current && !goal.current) post({ t: "progress", epoch: epoch.current, anchor, moving });
    },
  }), [change]);

  return { status, ...info, guest, error, link, create, join, leave, change };
}

export type Session = ReturnType<typeof useSession>;
