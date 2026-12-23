import type { Settings } from "./script.ts";

/** Everything the devices in a session share. */
export type State = Settings & { script: string; playing: boolean; anchor: number };

/** "away" is a device that shows no scrolling script: it is in the editor, or its tab is hidden. */
export type Role = "screen" | "remote" | "away";

export type ToServer =
  | { t: "create"; role: Role; state: State }
  | { t: "join"; role: Role; code: string }
  | { t: "change"; patch: Partial<State> }
  | { t: "role"; role: Role }
  | { t: "progress"; epoch: number; anchor: number; moving: boolean }
  | { t: "leave" }
  | { t: "beat" };

export type ToClient =
  | {
      t: "state";
      code: string;
      devices: number;
      hasScreen: boolean;
      /** This device scrolls on its own clock and reports its progress; the others follow it. */
      driver: boolean;
      /** Goes up each time someone moves the script, so late progress reports can be told apart. */
      epoch: number;
      /** This device made the last move. */
      mine: boolean;
      /** Confirms this device's last change. */
      ack: boolean;
      /** First message after joining. */
      welcome: boolean;
      /** Without `script` when this device already has it. */
      state: Omit<State, "script"> & { script?: string };
      /** Address for other devices, sent when this one uses localhost. */
      address?: string;
    }
  | { t: "progress"; epoch: number; anchor: number; moving: boolean }
  | { t: "refused"; reason: "unknown" | "busy" }
  | { t: "beat" };

export const SOCKET_PATH = "/sync";
export const CODE_LENGTH = 6;
export const SCRIPT_MAX = 500_000; // characters
export const BEAT_MS = 4000;
export const SILENT_MS = 10_000; // no message for this long means the connection is dead
