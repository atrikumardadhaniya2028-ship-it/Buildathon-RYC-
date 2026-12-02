import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Subtier · Procurement Research Harness",
  description:
    "Upload a BOM. The agent researches live distributor offers, simulates sourcing strategies, verifies itself and recommends a plan.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
