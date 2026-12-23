"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatTime, type Settings } from "@/lib/script";
import { usePrompter } from "@/lib/usePrompter";
import type { Session } from "@/lib/useSession";
import { useWakeLock } from "@/lib/useWakeLock";
import { FlipSwitches, IconButton, SizeSlider, SpeedSlider } from "./Controls";
import { EMPTY } from "./Preview";
import { SessionLine } from "./SessionPanel";
import { Stage } from "./Stage";

const IDLE_MS = 2500;
const REMOTE_LOOK = { size: 28, mirror: false, reverse: false }; // a remote is read up close, not through glass

/** The script and its controls: full screen for reading, or as a remote with everything in view. */
export function PrompterView({ paragraphs, seconds, settings, startAnchor, playing, session, remote, onPlaying, onChange, onRemote, onConnect, onExit }: {
  paragraphs: string[][];
  seconds: number;
  settings: Settings;
  startAnchor: number;
  playing: boolean;
  session: Session;
  remote: boolean;
  onPlaying: (playing: boolean, ended: boolean) => void;
  onChange: (patch: Partial<Settings>) => void;
  onRemote: (remote: boolean) => void;
  onConnect: () => void;
  /** Receives the reading position, so the next start can carry on from it. */
  onExit: (anchor: number) => void;
}) {
  const shown = paragraphs.length ? paragraphs : EMPTY;
  const { scrollerRef, textRef, progress, toggle, stepLine, stepSentence, seek, getAnchor } =
    usePrompter({ content: shown, seconds, playing, onPlaying, startAnchor, link: session.link });
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [canFullscreen, setCanFullscreen] = useState(false);

  // A remote that lost the session controls nothing, so it must not look as if it did.
  const cutOff = remote && session.status !== "live";

  useWakeLock(playing || remote);

  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS);
  }, []);

  const exit = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen();
    onExit(progress >= 0.999 ? 0 : getAnchor());
  }, [getAnchor, onExit, progress]);

  useEffect(() => {
    setCanFullscreen(document.fullscreenEnabled); // false on iPhone
    scrollerRef.current?.focus();
    wake();
    return () => clearTimeout(idleTimer.current);
  }, [scrollerRef, wake]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (document.querySelector("dialog[open]")) return; // Escape closes the dialog, not the teleprompter
      wake();
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") return exit();
      if (cutOff || !seconds) return;
      // A focused button, switch or slider keeps its own keys.
      if ((e.target as HTMLElement).closest("button, input")) return;
      const actions: Record<string, () => void> = {
        " ": () => { if (!e.repeat) toggle(); },
        ArrowUp: () => stepLine(-1),
        ArrowDown: () => stepLine(1),
        ArrowLeft: () => stepSentence(-1),
        ArrowRight: () => stepSentence(1),
      };
      if (!actions[e.key]) return;
      e.preventDefault();
      actions[e.key]();
    }
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [cutOff, exit, seconds, stepLine, stepSentence, toggle, wake]);

  const toggleFullscreen = () =>
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();

  return (
    <main className="prompter" data-remote={remote} data-hide-controls={!remote && playing && idle}
      onPointerMove={(e) => { if (e.pointerType === "mouse") wake(); }} onPointerDown={wake} onFocus={wake}>
      <div className="screen" inert={cutOff}>
        <Stage {...(remote ? REMOTE_LOOK : settings)} paragraphs={shown} playing={playing} label="Script"
          scrollerRef={scrollerRef} textRef={textRef} onClick={remote ? undefined : toggle} />
      </div>

      {/* After a click or tap, keys go back to the script instead of repeating the last button.
          preventScroll matters: a plain focus() cancels a smooth jump that has just begun. */}
      <div className="bar" onPointerUp={() => setTimeout(() => scrollerRef.current?.focus({ preventScroll: true }))}>
        <SessionLine session={session} remote={remote} onRemote={onRemote} onConnect={onConnect} />
        <div className="scrub" inert={cutOff}>
          <time>{formatTime(progress * seconds)}</time>
          <input type="range" min={0} max={1} step={0.001} value={progress} aria-label="Position in script"
            aria-valuetext={`${formatTime(progress * seconds)} of ${formatTime(seconds)}`}
            onChange={(e) => seek(Number(e.target.value))} />
          <time>{formatTime(seconds)}</time>
        </div>
        <button type="button" className="text-button edit" aria-label="Edit script" onClick={exit}>Edit</button>
        <div className="transport" inert={cutOff}>
          <IconButton icon="back" label="Previous sentence" onClick={() => stepSentence(-1)} />
          <IconButton icon={playing ? "pause" : "play"} label={playing ? "Pause" : "Play"} className="primary" disabled={!seconds} onClick={toggle} />
          <IconButton icon="forward" label="Next sentence" onClick={() => stepSentence(1)} />
        </div>
        <div className="look" inert={cutOff}>
          <SpeedSlider settings={settings} onChange={onChange} />
          <SizeSlider settings={settings} onChange={onChange} />
          <FlipSwitches settings={settings} onChange={onChange} />
        </div>
        {canFullscreen && !remote && <IconButton icon="full" label="Full screen" className="fullscreen" onClick={toggleFullscreen} />}
      </div>
    </main>
  );
}
