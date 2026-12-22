import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, JetBrains_Mono, Yatra_One } from "next/font/google";
import { Sky } from "@/web/brand/Sky";
import { Providers } from "@/web/Providers";
import "./globals.css";

// Yatra One carries the Devanagari headline stroke into Latin letters: the wordmark and big headings.
const yatra = Yatra_One({ weight: "400", subsets: ["latin"], variable: "--font-yatra", display: "swap" });
// Bricolage Grotesque does everything else: a grotesque with enough character to not look like every other app.
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage", display: "swap" });
// Ids, tool names and the bill.
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Twiggy Genie", template: "%s · Twiggy Genie" },
  description:
    "Tell Genie what you feel like eating. It finds the dish, respects your diet and allergies, shows you the bill, and orders only after you say yes.",
  // The site is dark by design. This asks the Dark Reader extension not to repaint it.
  other: { "darkreader-lock": "true" },
};

export const viewport: Viewport = { themeColor: "#0b0817", colorScheme: "dark" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`h-full antialiased ${yatra.variable} ${bricolage.variable} ${jetbrains.variable}`}>
      <body className="flex min-h-full flex-col">
        <Sky />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
