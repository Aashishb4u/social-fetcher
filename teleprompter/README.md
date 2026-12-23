# Teleprompter

A web teleprompter built with Next.js. Paste a script, set the speed or the duration, and read.
You can scroll back or ahead at any time, playing or paused, and playback carries on from there.

You can also connect a second device and use it as a remote control.

The script and settings are saved in your browser. While a session is open, the server you run also
keeps them in memory, so the other devices can show them. It never writes them to disk.

## Run

Needs Node.js 22.18 or later.

```bash
npm install
npm run dev
```

Then open http://localhost:5005. For production, use `npm run build` and `npm start`.
Set `PORT` to use another port. Start it with these commands, not `next dev`: sessions need `server.ts`.

## Deploy on a VPS with PM2

Once on the server: install Node.js 22.18 or later and PM2 (`npm install -g pm2`). Then, in this folder:

```bash
npm run pm2
```

Run the same command after every update (`git pull`, then `npm run pm2`). `deployment.sh` installs the
dependencies, builds, restarts the app under PM2 on port 5005 and checks that it answers. PM2 restarts it
if it crashes. To also start it after a server reboot, run `pm2 startup` once and follow what it prints.

The site is unreachable or unreliable while a deploy installs and builds, and open sessions end at the restart.
If a deploy fails, fix the cause and run it again. Logs: `pm2 logs teleprompter`.

For a domain with HTTPS, put a reverse proxy in front. It must pass WebSockets and the host name,
or devices cannot connect. With nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:5005;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

Then block port 5005 from outside in the server's firewall.

## Use a second device

**Phone or tablet:** press **Connect device**, then scan the QR code with the camera. There is nothing to type.

**Laptop, or without a camera:** open the address shown under the QR code and type the six-character code
next to **Join with a code**.

Both ways join the same session. When you run the app on your own computer, both devices must be on the
same network.

The second device becomes a remote: play, pause, speed, text size, mirror, reverse, and moving through
the script all work from either device. **Show full screen** and **Use as remote** swap what a device shows,
so a laptop can control a phone as well.

- If a screen loses its connection, it keeps scrolling and catches up later. A remote is disabled until it is back.
- When two devices change the same thing at once, the last change wins on all of them. This also applies to
  the script text, so edit it on one device at a time.
- A session ends 30 minutes after its last device disconnects, or when the server stops.
- The QR code contains the session code. Anyone who can scan it or read the code can read and change the script. Use HTTPS if you host this on the internet.
- Phones only allow a page to keep the screen on over HTTPS. On a plain network address, raise the phone's
  auto-lock time if the phone is the teleprompter.

## Controls in the teleprompter

| Action | How |
|--------|-----|
| Play or pause | Click or tap the script, or press Space |
| Move freely | Scroll with a wheel, trackpad or finger |
| Back or ahead one sentence | Left and Right arrows, or the buttons |
| Back or ahead one line | Up and Down arrows |
| Jump anywhere | Drag the position slider |
| Return to the editor | Escape, or **Edit** |

Mirror flips the text left to right. Reverse flips it top to bottom. Both are for teleprompter glass.

## How it works

- `lib/script.ts`: sentence splitting, word count, and the speed and duration maths.
- `server.ts`, `server/sessions.ts`: Next.js plus a WebSocket at `/sync` that puts all changes in one order.
- `lib/session.ts`, `lib/useSession.ts`: the messages, and each device's side of a session.
- `lib/usePrompter.ts`: scrolling. In a session, one device sets the pace and the others follow it. The preview and the teleprompter both use it.
- `components/`: `Teleprompter` (editor and state), `PrompterView`, `Preview`, `Stage` (the black screen),
  `Controls`, `SessionPanel` (codes and joining).

## Test

```bash
npx playwright install chromium
npm test
```

Sessions live in one server process, so this cannot run on serverless hosting such as Vercel Functions.
