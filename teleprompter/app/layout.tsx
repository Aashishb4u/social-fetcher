import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible_Next } from "next/font/google";
import "./globals.css";

const font = Atkinson_Hyperlegible_Next({ subsets: ["latin", "latin-ext"], variable: "--font" });

export const metadata: Metadata = {
  title: "Teleprompter",
  description: "Paste a script, set the speed, and read. Scroll back or ahead at any time without losing your place.",
};

export const viewport: Viewport = { themeColor: "#e3e9e5", viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={font.variable}>
      <body>{children}</body>
    </html>
  );
}
