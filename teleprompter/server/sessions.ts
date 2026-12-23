import { randomInt } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { networkInterfaces } from "node:os";
import { WebSocketServer, type WebSocket } from "ws";
import { clamp, SIZE, WPM } from "../lib/script.ts";
import {
  BEAT_MS, CODE_LENGTH, SCRIPT_MAX, SILENT_MS, SOCKET_PATH, type Role, type State, type ToClient, type ToServer,
} from "../lib/session.ts";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I/L
const KEEP_MS = 30 * 60_000; // an empty session waits this long for a device to come back
const MAX_SESSIONS = 500;
const MAX_WRONG_CODES = 20; // per address and minute

type Device = { socket: WebSocket; role: Role; heard: number; scriptSeen: number; address?: string };
type Session = {
  code: string;
  state: State;
  scriptVersion: number;
  epoch: number;
  movedBy: Device | null;
  devices: Set<Device>; // in the order they joined
  expiry?: NodeJS.Timeout;
};

// shortcut: sessions live in this process's memory, move them to a shared store to run several servers.
const sessions = new Map<string, Session>();
const wrongCodes = new Map<string, number>();

const ROLES: Role[] = ["screen", "remote", "away"];
const roleOf = (value: unknown): Role => (ROLES.includes(value as Role) ? (value as Role) : "away");
const isNumber = (value: unknown): value is number => Number.isFinite(value);

/** Keeps only the valid fields, because anything can arrive on a socket. */
function clean(input: unknown): Partial<State> {
  const p = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: Partial<State> = {};
  if (typeof p.script === "string" && p.script.length <= SCRIPT_MAX) out.script = p.script;
  if (isNumber(p.wpm)) out.wpm = clamp(p.wpm, WPM.min, WPM.max);
  if (isNumber(p.size)) out.size = clamp(p.size, SIZE.min, SIZE.max);
  if (isNumber(p.anchor)) out.anchor = Math.max(0, p.anchor);
  for (const key of ["mirror", "reverse", "playing"] as const) if (typeof p[key] === "boolean") out[key] = p[key];
  return out;
}

const isComplete = (s: Partial<State>): s is State =>
  ["script", "wpm", "size", "anchor", "mirror", "reverse", "playing"].every((key) => key in s);

function newCode() {
  let code: string;
  do code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  while (sessions.has(code));
  return code;
}

/** One device sets the pace: the screen being read if there is one, otherwise a remote. */
function driverOf({ devices }: Session) {
  const all = [...devices];
  return all.find((d) => d.role === "screen") ?? all.find((d) => d.role === "remote");
}

const send = (device: Device, message: ToClient) => device.socket.send(JSON.stringify(message));

function broadcast(session: Session, { ack, welcome }: { ack?: Device; welcome?: Device } = {}) {
  const driver = driverOf(session);
  const { script, ...rest } = session.state;
  for (const device of session.devices) {
    const fresh = device.scriptSeen === session.scriptVersion;
    device.scriptSeen = session.scriptVersion;
    send(device, {
      t: "state",
      code: session.code,
      devices: session.devices.size,
      hasScreen: driver?.role === "screen",
      driver: device === driver,
      epoch: session.epoch,
      mine: device === session.movedBy,
      ack: device === ack,
      welcome: device === welcome,
      state: fresh ? rest : { ...rest, script },
      address: device.address,
    });
  }
}

/** Where other devices can reach this computer, for a device that is itself on localhost. */
function lanAddress(req: IncomingMessage) {
  const { hostname, port } = new URL(`http://${req.headers.host}`);
  if (hostname !== "localhost" && hostname !== "127.0.0.1") return undefined;
  const lan = Object.values(networkInterfaces()).flat().find((n) => n?.family === "IPv4" && !n.internal);
  return lan && `http://${lan.address}${port && `:${port}`}`;
}

/** Who is connecting. A reverse proxy on this machine puts the visitor's address last in the header. */
function visitor(req: IncomingMessage) {
  const direct = req.socket.remoteAddress ?? "";
  const proxied = /^(::1|(::ffff:)?127\.)/.test(direct) && String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim();
  return proxied || direct;
}

/** Browsers let any site open a socket to any server, so only accept pages this server sent. */
function sameOrigin(req: IncomingMessage) {
  try {
    return new URL(req.headers.origin ?? "").host === req.headers.host;
  } catch {
    return false;
  }
}

export function serveSessions(http: Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
  const connected = new Set<Device>();

  http.on("upgrade", (req, socket, head) => {
    if (req.url !== SOCKET_PATH) return; // Next.js handles its own sockets
    if (!sameOrigin(req)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, req));
  });

  setInterval(() => wrongCodes.clear(), 60_000).unref();
  setInterval(() => {
    for (const device of connected) {
      if (Date.now() - device.heard > SILENT_MS) device.socket.terminate();
      else send(device, { t: "beat" });
    }
  }, BEAT_MS).unref();

  function connect(socket: WebSocket, req: IncomingMessage) {
    const from = visitor(req);
    const device: Device = { socket, role: "away", heard: Date.now(), scriptSeen: 0, address: lanAddress(req) };
    let session: Session | undefined;
    connected.add(device);

    function enter(next: Session, role: unknown) {
      session = next;
      clearTimeout(next.expiry);
      device.role = roleOf(role);
      next.devices.add(device);
      broadcast(next, { welcome: device });
    }

    function exit(forGood: boolean) {
      if (!session) return;
      const left = session;
      session = undefined;
      left.devices.delete(device);
      if (left.devices.size) return broadcast(left);
      if (forGood) sessions.delete(left.code);
      else left.expiry = setTimeout(() => sessions.delete(left.code), KEEP_MS).unref();
    }

    function receive(message: ToServer) {
      if (!session) {
        if (message.t === "create") {
          const state = clean(message.state);
          if (!isComplete(state)) return;
          if (sessions.size >= MAX_SESSIONS) return send(device, { t: "refused", reason: "busy" });
          const created: Session = {
            code: newCode(), state, scriptVersion: 1, epoch: 1, movedBy: device, devices: new Set(),
          };
          device.scriptSeen = 1;
          sessions.set(created.code, created);
          enter(created, message.role);
        } else if (message.t === "join") {
          const wrong = wrongCodes.get(from) ?? 0;
          if (wrong >= MAX_WRONG_CODES) return send(device, { t: "refused", reason: "busy" });
          const found = sessions.get(String(message.code));
          if (found) return enter(found, message.role);
          wrongCodes.set(from, wrong + 1);
          send(device, { t: "refused", reason: "unknown" });
        }
        return;
      }

      // Messages are handled one at a time, so changes made at the same moment get one order,
      // and every device ends up with the same result: the last value sent for each field.
      if (message.t === "change") {
        const patch = clean(message.patch);
        Object.assign(session.state, patch);
        if (patch.script !== undefined) {
          session.scriptVersion++;
          device.scriptSeen = session.scriptVersion;
        }
        if (patch.anchor !== undefined) {
          session.epoch++;
          session.movedBy = device;
        }
        broadcast(session, { ack: device });
      } else if (message.t === "role") {
        device.role = roleOf(message.role);
        broadcast(session);
      } else if (message.t === "progress") {
        // A report sent before the driver heard about a move would undo that move.
        if (device !== driverOf(session) || message.epoch !== session.epoch || !isNumber(message.anchor)) return;
        session.state.anchor = Math.max(0, message.anchor);
        const { epoch, state: { anchor } } = session;
        for (const other of session.devices) {
          if (other !== device) send(other, { t: "progress", epoch, anchor, moving: message.moving === true });
        }
      } else if (message.t === "leave") {
        exit(true);
      }
    }

    socket.on("message", (data) => {
      device.heard = Date.now();
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message && typeof message === "object") receive(message as ToServer);
    });
    socket.on("error", () => {}); // "close" always follows
    socket.on("close", () => { connected.delete(device); exit(false); });
  }
}
