import type { Metadata } from "next";
import { Open_Sans } from "next/font/google";
import AppHeader from "./app-header";
import "./globals.css";

const openSans = Open_Sans({
  subsets: ["latin"],
  variable: "--font-open-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "PPCRV Election Results",
  description:
    "Philippine election results dashboard — verified by PPCRV volunteers",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-PH" className={openSans.variable}>
      <body className="bg-bg text-title font-sans antialiased">
        <header className="relative z-10 bg-surface shadow-header">
          <AppHeader />
        </header>
        {children}
      </body>
    </html>
  );
}
