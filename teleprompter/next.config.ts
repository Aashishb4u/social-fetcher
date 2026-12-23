import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

const config: NextConfig = {
  // This folder is one tool among several, so do not look for a workspace root above it.
  turbopack: { root: import.meta.dirname },
  poweredByHeader: false,
  devIndicators: false, // its badge covers the teleprompter's own buttons
  // `npm run dev` must also answer a phone that opens this computer's network address.
  allowedDevOrigins: Object.values(networkInterfaces()).flat().flatMap((n) => (n ? [n.address] : [])),
};

export default config;
