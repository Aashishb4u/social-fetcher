import { useId, useState, type ReactNode } from "react";
import { secondsFor, SIZE, WPM, wpmFor, formatTime, type Settings } from "@/lib/script";

type SettingsProps = { settings: Settings; onChange: (patch: Partial<Settings>) => void };

function Slider({ label, unit, value, min, max, onChange }: {
  label: string; unit: string; value: number; min: number; max: number; onChange: (n: number) => void;
}) {
  const id = useId();
  const shown = Math.round(value);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{shown} {unit}</output>
      <input id={id} type="range" min={min} max={max} value={shown} aria-valuetext={`${shown} ${unit}`}
        onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function Switch({ label, hint, checked, onChange }: {
  label: string; hint: string; checked: boolean; onChange: (on: boolean) => void;
}) {
  return (
    <label className="switch" title={hint}>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export const SpeedSlider = ({ settings, onChange }: SettingsProps) => (
  <Slider label="Speed" unit="words/min" value={settings.wpm} {...WPM} onChange={(wpm) => onChange({ wpm })} />
);

export const SizeSlider = ({ settings, onChange }: SettingsProps) => (
  <Slider label="Text size" unit="px" value={settings.size} {...SIZE} onChange={(size) => onChange({ size })} />
);

export const FlipSwitches = ({ settings, onChange }: SettingsProps) => (
  <div className="switches">
    <Switch label="Mirror" hint="Flip left to right" checked={settings.mirror} onChange={(mirror) => onChange({ mirror })} />
    <Switch label="Reverse" hint="Flip top to bottom" checked={settings.reverse} onChange={(reverse) => onChange({ reverse })} />
  </div>
);

/** Duration and speed are two views of one value: typing a time sets the speed that meets it. */
export function DurationField({ words, settings, onChange }: SettingsProps & { words: number }) {
  const total = Math.round(secondsFor(words, settings.wpm));
  const [draft, setDraft] = useState<{ min: string; sec: string } | null>(null);
  const [note, setNote] = useState("");
  const shown = draft ?? { min: String(Math.floor(total / 60)), sec: String(total % 60).padStart(2, "0") };

  function commit() {
    if (!draft) return;
    setDraft(null);
    const wanted = Number(draft.min) * 60 + Number(draft.sec);
    if (wanted === total) return;
    const [shortest, longest] = [secondsFor(words, WPM.max), secondsFor(words, WPM.min)];
    const inRange = wanted >= Math.floor(shortest) && wanted <= Math.ceil(longest);
    setNote(inRange ? "" : `This script can run from ${formatTime(shortest)} to ${formatTime(longest)}.`);
    onChange({ wpm: wpmFor(words, Math.max(wanted, 1)) });
  }

  const input = (part: "min" | "sec", name: string) => (
    <input inputMode="numeric" aria-label={name} value={shown[part]} disabled={!words} maxLength={3}
      onFocus={(e) => e.target.select()}
      onChange={(e) => { setNote(""); setDraft({ ...shown, [part]: e.target.value.replace(/\D/g, "") }); }} />
  );

  return (
    <div className="field duration" role="group" aria-label="Duration"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) commit(); }}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); }}>
      <span>Duration</span>
      <div className="time">{input("min", "Minutes")}<span>min</span>{input("sec", "Seconds")}<span>sec</span></div>
      <p className="note" role="status">{note}</p>
    </div>
  );
}

const PATHS = {
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" />,
  back: <path d="m6 14 6-6 6 6" />,
  forward: <path d="m6 10 6 6 6-6" />,
  full: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
};

export function IconButton({ icon, label, className = "", children, ...rest }: {
  icon: keyof typeof PATHS; label: string; children?: ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...rest}>
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden>{PATHS[icon]}</svg>
      {children}
    </button>
  );
}
