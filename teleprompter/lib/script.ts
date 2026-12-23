export type Settings = { wpm: number; size: number; mirror: boolean; reverse: boolean };

export const WPM = { min: 40, max: 300 };
export const SIZE = { min: 24, max: 160 };
export const DEFAULTS: Settings = { wpm: 140, size: 72, mirror: false, reverse: false };

export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

const segments = (text: string, granularity: "sentence" | "word") =>
  [...new Intl.Segmenter(undefined, { granularity }).segment(text)];

/** Splits a script into paragraphs, each a list of sentences. Blank lines are dropped. */
export function parseScript(text: string): string[][] {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => segments(line, "sentence").map((s) => s.segment));
}

/** Uses the browser's word rules, so scripts without spaces between words are counted too. */
export const countWords = (text: string) => segments(text, "word").filter((s) => s.isWordLike).length;

/** Seconds needed to read `words` at `wpm`. The inverse is `wpmFor`. */
export const secondsFor = (words: number, wpm: number) => (words / wpm) * 60;
export const wpmFor = (words: number, seconds: number) => clamp((words / seconds) * 60, WPM.min, WPM.max);

export function formatTime(seconds: number) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
