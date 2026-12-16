import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Conclave",
  description: "Private multi-agent project board.",
  robots: { index: false, follow: false, nocache: true },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
