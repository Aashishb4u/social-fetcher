"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clamp, countWords, DEFAULTS, parseScript, secondsFor, SIZE, WPM, type Settings } from "@/lib/script";
import { SCRIPT_MAX } from "@/lib/session";
import { useSession } from "@/lib/useSession";
import { ConnectDialog } from "./ConnectDialog";
import { DurationField, FlipSwitches, SizeSlider, SpeedSlider } from "./Controls";
import { Preview } from "./Preview";
import { PrompterView } from "./PrompterView";
import { SessionPanel } from "./SessionPanel";

const STORAGE_KEY = "teleprompter";

type View = "edit" | "screen" | "remote";

/** The script and settings kept in this browser, so a refresh never loses them. */
function load() {
  const phone = Math.min(innerWidth, innerHeight) < 640;
  let saved: { script?: string; settings?: Partial<Settings> } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
  } catch {
    // Storage blocked or unreadable: start empty.
  }
  const s = { ...DEFAULTS, size: phone ? 44 : DEFAULTS.size, ...saved?.settings };
  return {
    script: saved?.script ?? "",
    settings: { ...s, wpm: clamp(s.wpm, WPM.min, WPM.max), size: clamp(s.size, SIZE.min, SIZE.max) },
  };
}

export function Teleprompter() {
  const [script, setScript] = useState("");
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<View>("edit");
  const [playing, setPlaying] = useState(false);
  const [anchor, setAnchor] = useState(0);
  const joined = useRef(false); // a guest has been taken to the remote once
  const [connecting, setConnecting] = useState(false);
  const closeConnect = useCallback(() => setConnecting(false), []);

  const paragraphs = useMemo(() => parseScript(script), [script]);
  const words = useMemo(() => countWords(script), [script]);
  const seconds = secondsFor(words, settings.wpm);

  const reload = () => {
    const saved = load();
    setScript(saved.script);
    setSettings(saved.settings);
    setAnchor(0);
  };

  const session = useSession({
    role: view === "edit" ? "away" : view,
    snapshot: () => ({ ...settings, script, playing, anchor }),
    onState: ({ script: text, playing: plays, anchor: at, ...look }, { hasScreen, guest, welcome }) => {
      if (text !== undefined) setScript(text);
      if (at !== undefined && view === "edit") setAnchor(at);
      setSettings((s) => ({ ...s, ...look }));
      if (plays !== undefined) setPlaying(plays);
      if (guest && welcome && !joined.current) {
        joined.current = true;
        setView("remote");
      } else if (!guest && view === "edit" && plays && !playing && !hasScreen) {
        setView("screen"); // started from another device, and nothing shows the script yet
      }
    },
    onEnd: (guest) => {
      joined.current = false;
      if (!guest) return;
      setView("edit");
      setPlaying(false);
      reload(); // back to this device's own script
    },
  });
  const { link, change: share } = session;

  useEffect(() => { reload(); setLoaded(true); }, []);

  useEffect(() => {
    if (!loaded || session.guest) return; // a guest shows someone else's script; keep our own
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ script, settings }));
    } catch {
      // Storage blocked or full: the app still works for this visit.
    }
  }, [loaded, script, session.guest, settings]);

  const change = useCallback((patch: Partial<Settings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    share(patch);
  }, [share]);

  const changePlaying = useCallback((next: boolean, ended = false) => {
    if (ended && !link.driver.current) return;
    setPlaying(next);
    share({ playing: next });
  }, [link, share]);

  const edit = (text: string) => {
    setScript(text);
    share({ script: text });
    if (!text.trim() && anchor) { setAnchor(0); link.moved(0); }
  };

  const start = (fromTop: boolean) => {
    if (fromTop) link.moved(0);
    setAnchor(fromTop ? 0 : link.goal.current?.anchor ?? anchor);
    setView("screen");
    changePlaying(true);
    if (session.status === "off") session.create();
  };

  const exit = useCallback((at: number) => {
    setAnchor(at);
    setView("edit");
    // Other devices may still be reading. Only the one that sets the pace stops them.
    if (link.driver.current) {
      changePlaying(false);
      if (at === 0) link.moved(0);
    }
  }, [changePlaying, link]);

  const connectDevice = () => {
    if (session.status === "off") session.create();
    setConnecting(true);
  };
  const dialog = <ConnectDialog session={session} open={connecting} onClose={closeConnect} />;

  if (view !== "edit") {
    return <><PrompterView paragraphs={paragraphs} seconds={seconds} settings={settings} startAnchor={anchor}
      playing={playing} session={session} remote={view === "remote"}
      onPlaying={changePlaying} onChange={change} onRemote={(on) => setView(on ? "remote" : "screen")} onConnect={connectDevice} onExit={exit} />{dialog}</>;
  }

  return (
    <>
    <main className="editor">
      <header>
        <h1>Teleprompter</h1>
        <SessionPanel session={session} onConnect={connectDevice} />
      </header>

      <div className="sheet">
        <label htmlFor="script" className="visually-hidden">Script</label>
        <textarea id="script" value={script} placeholder="Paste or type your script" disabled={!loaded}
          maxLength={SCRIPT_MAX} onChange={(e) => edit(e.target.value)} />
        <p className="count">{words.toLocaleString("en")} {words === 1 ? "word" : "words"}</p>
      </div>

      <section className="setup" aria-label="Settings">
        <Preview paragraphs={paragraphs} seconds={seconds} settings={settings} />
        <div className="settings">
          <SpeedSlider settings={settings} onChange={change} />
          <DurationField words={words} settings={settings} onChange={change} />
          <SizeSlider settings={settings} onChange={change} />
          <FlipSwitches settings={settings} onChange={change} />
        </div>
      </section>

      <div className="actions">
        {session.status === "live" &&
          <button type="button" className="text-button" onClick={() => setView("remote")}>Use as remote</button>}
        {anchor > 0 && <button type="button" className="text-button" onClick={() => start(true)}>Start from top</button>}
        <button type="button" className="start" disabled={!words} onClick={() => start(false)}>
          {anchor > 0 ? "Resume teleprompter" : "Start teleprompter"}
        </button>
      </div>
    </main>
    {dialog}
    </>
  );
}
