import { createServer } from "node:http";
import next from "next";
import { serveSessions } from "./server/sessions.ts";

// Next.js has no WebSocket routes, so this small server adds them next to it.
const port = Number(process.env.PORT) || 5005;
const app = next({ dev: process.env.NODE_ENV !== "production", port });
await app.prepare();

const server = createServer(app.getRequestHandler());
serveSessions(server);
server.listen(port, () => console.log(`Teleprompter: http://localhost:${port}`));
