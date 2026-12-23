"use client";

import { useEffect, useRef, useState } from "react";
import { usePrompter } from "@/lib/usePrompter";
import type { Settings } from "@/lib/script";
import { IconButton } from "./Controls";
import { Stage } from "./Stage";

export const EMPTY = [["Your script will scroll here."]];

/** The real prompter screen, laid out at full width and scaled down, so line breaks match. */
export function Preview({ paragraphs, seconds, settings }: {
  paragraphs: string[][]; seconds: number; settings: Settings;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ width: 1280, scale: 0.3 });
  
  const [playing, setPlaying] = useState(false);
  const shown = paragraphs.length ? paragraphs : EMPTY;
  const { scrollerRef, textRef, toggle } = usePrompter({ content: shown, seconds, playing, onPlaying: setPlaying });

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setFrame({ width: innerWidth, scale: entry.contentRect.width / innerWidth }));
    observer.observe(frameRef.current!);
    return () => observer.disconnect();
  }, []);

  const action = playing ? "Pause" : "Play";
  return (
    <div className="preview">
      <div className="preview-frame" ref={frameRef}>
        <div className="preview-screen" style={{ width: frame.width, transform: `scale(${frame.scale})` }}>
          <Stage {...settings} paragraphs={shown} playing={playing} label="Preview"
            scrollerRef={scrollerRef} textRef={textRef} onClick={toggle} />
        </div>
      </div>
      <IconButton icon={playing ? "pause" : "play"} label={`${action} preview`} className="with-text"
        disabled={!seconds} onClick={toggle}>{action} preview</IconButton>
    </div>
  );
}
