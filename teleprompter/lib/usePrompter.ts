"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clamp } from "./script";
import type { Link } from "./useSession";

/** How long automatic scrolling waits after the reader last scrolled by hand. */
const HOLD_MS = 600;
const REPORT_MS = 200;

/**
 * Drives a native scroll container. Automatic scrolling moves `pos` a little each frame; scrolling
 * by hand moves `pos` too, so playback always carries on from the text the reader is looking at.
 *
 * A reading position is also expressed as an "anchor": how many characters of the script are read.
 * Anchors survive a change of text size, window size, view or device, where a pixel offset would not.
 *
 * With a `link` the script is shared. The device that drives scrolls as usual and reports where it
 * is; the others ease towards that. Scrolling by hand on any device moves all of them.
 */
export function usePrompter({ content, seconds, playing, onPlaying, startAnchor = 0, link }: {
  content: unknown; // measured again when this changes
  seconds: number;
  playing: boolean;
  /** `ended` is true when the script ran out, false when the reader asked. */
  onPlaying: (playing: boolean, ended: boolean) => void;
  startAnchor?: number;
  link?: Link;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [progress, setProgress] = useState(0);

  const pos = useRef(0);
  const max = useRef(0);
  const tops = useRef<number[]>([]); // y offset of each sentence from the first one
  const starts = useRef<number[]>([]); // characters before each sentence, then the total
  const line = useRef(0);
  const written = useRef(0); // scrollTop after our own last write
  const heldUntil = useRef(0);
  const touching = useRef(false);
  const glideTo = useRef<number | null>(null); // target of a smooth jump still under way

  const held = () => touching.current || performance.now() < heldUntil.current;
  const hold = () => { heldUntil.current = performance.now() + HOLD_MS; };
  const showProgress = () =>
    setProgress(max.current ? Math.round(clamp(pos.current / max.current, 0, 1) * 1000) / 1000 : 0);

  const write = useCallback((next: number) => {
    const el = scrollerRef.current;
    if (!el) return;
    pos.current = clamp(next, 0, max.current);
    el.scrollTop = pos.current;
    written.current = el.scrollTop;
    showProgress();
  }, []);

  const getAnchor = useCallback(() => {
    const t = tops.current;
    const i = t.findLastIndex((top) => top <= pos.current);
    if (i < 0) return 0;
    const end = t[i + 1] ?? max.current + line.current;
    const [from, to] = [starts.current[i], starts.current[i + 1]];
    return from + clamp((pos.current - t[i]) / (end - t[i] || 1), 0, 0.999) * (to - from);
  }, []);

  const pixelsAt = useCallback((anchor: number) => {
    const t = tops.current;
    const i = clamp(starts.current.findLastIndex((start) => start <= anchor), 0, t.length - 1);
    const [from, to] = [starts.current[i], starts.current[i + 1]];
    const end = t[i + 1] ?? max.current + line.current;
    return clamp(t[i] + (end - t[i]) * clamp((anchor - from) / (to - from || 1), 0, 1), 0, max.current);
  }, []);

  // Measure, then put the same words back on the reading line whenever the layout changes.
  useLayoutEffect(() => {
    const el = scrollerRef.current!;
    const text = textRef.current!;
    const measure = () => {
      const anchor = tops.current.length ? getAnchor() : startAnchor;
      const spans = [...text.querySelectorAll<HTMLElement>("[data-sentence]")];
      tops.current = spans.map((s) => s.offsetTop - spans[0].offsetTop);
      starts.current = [0];
      for (const s of spans) starts.current.push(starts.current.at(-1)! + s.textContent.length);
      line.current = parseFloat(getComputedStyle(text).lineHeight);
      max.current = Math.max(0, el.scrollHeight - el.clientHeight);
      glideTo.current = null;
      if (spans.length) write(pixelsAt(anchor));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(text);
    return () => observer.disconnect();
  }, [content, getAnchor, pixelsAt, startAnchor, write]);

  // Scrolling by hand: wheel, trackpad, touch, or the browser's own keys.
  useEffect(() => {
    const el = scrollerRef.current!;
    const onWheel = () => { glideTo.current = null; hold(); };
    const onTouchStart = () => { glideTo.current = null; touching.current = true; };
    const onTouchEnd = (e: TouchEvent) => {
      touching.current = e.touches.length > 0;
      hold(); // momentum scrolling follows
    };
    const onScroll = () => {
      // The layout just changed and the browser clamped the scroll itself; `measure` will correct it.
      if (Math.max(0, el.scrollHeight - el.clientHeight) !== max.current) return;
      if (!held() && Math.abs(el.scrollTop - written.current) <= 1) return; // our own write
      hold();
      pos.current = clamp(el.scrollTop, 0, max.current);
      written.current = el.scrollTop;
      showProgress();
      link?.moved(getAnchor());
    };
    const passive = { passive: true };
    el.addEventListener("wheel", onWheel, passive);
    el.addEventListener("touchstart", onTouchStart, passive);
    el.addEventListener("touchend", onTouchEnd, passive);
    el.addEventListener("touchcancel", onTouchEnd, passive);
    el.addEventListener("scroll", onScroll, passive);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("scroll", onScroll);
    };
  }, [getAnchor, link]);

  // Automatic scrolling.
  useEffect(() => {
    if (!seconds || (!playing && !link)) return;
    let last = performance.now();
    let reported = 0;
    let waitUntil = 0;
    let frame = requestAnimationFrame(function tick(now) {
      const elapsed = clamp(now - last, 0, 100) / 1000; // a hidden tab must not jump ahead
      last = now;
      const speed = max.current / seconds;
      const goal = link?.goal.current;
      if (!tops.current.length || held()) {
        // The reader has the script in hand.
      } else if (goal) {
        // Reports arrive a few times a second; keep moving between them, but not for long without one.
        const since = goal.moving ? clamp(now - goal.at, 0, 1000) / 1000 : 0;
        const target = clamp(pixelsAt(goal.anchor) + speed * since, 0, max.current);
        const gap = target - pos.current;
        if (Math.abs(gap) >= 0.5) write(Math.abs(gap) < 1 ? target : pos.current + gap * (1 - Math.exp(-12 * elapsed)));
        else if (link.driver.current) {
          link.goal.current = null;
          waitUntil = goal.at + HOLD_MS; // more scrolling may follow from the other device
        }
      } else if (playing && (!link || link.driver.current) && now >= waitUntil) {
        write(pos.current + speed * elapsed);
        if (pos.current >= max.current) return onPlaying(false, true);
        if (link && now - reported >= REPORT_MS) {
          reported = now;
          link.report(getAnchor(), true);
        }
      }
      frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (playing) link?.report(getAnchor(), false); // where it stopped, or a fresh start for the next speed
    };
  }, [getAnchor, link, onPlaying, pixelsAt, playing, seconds, write]);

  const toggle = useCallback(() => {
    if (!playing && pos.current >= max.current - 1) { // finished: play again from the top
      write(0);
      link?.moved(0);
    }
    onPlaying(!playing, false);
  }, [link, onPlaying, playing, write]);

  const glide = useCallback((target: number) => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    glideTo.current = clamp(target, 0, max.current);
    hold();
    scrollerRef.current?.scrollTo({ top: glideTo.current, behavior: reduced ? "auto" : "smooth" });
  }, []);

  // Quick repeated presses count from where the current glide will end, not from mid-glide.
  const from = () => (held() && glideTo.current !== null ? glideTo.current : pos.current);

  const stepLine = useCallback((direction: 1 | -1) => glide(from() + direction * line.current), [glide]);

  const stepSentence = useCallback((direction: 1 | -1) => {
    const here = from();
    const target = direction > 0
      ? tops.current.find((top) => top > here + 2) ?? max.current
      : tops.current.findLast((top) => top < here - line.current / 2) ?? 0;
    glide(target);
  }, [glide]);

  const seek = useCallback((fraction: number) => {
    glideTo.current = null;
    write(fraction * max.current);
    link?.moved(getAnchor());
  }, [getAnchor, link, write]);

  return { scrollerRef, textRef, progress, toggle, stepLine, stepSentence, seek, getAnchor };
}

export type Prompter = ReturnType<typeof usePrompter>;
