import Link from "next/link";
import type { Metadata } from "next";
import { Open_Sans } from "next/font/google";
import NavAuth from "./nav-auth";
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
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en-PH" className={openSans.variable}>
      <body className="bg-surface text-title font-sans antialiased">
        <header className="border-b border-gray-200 bg-white">
          <NavAuth />
        </header>
        {children}
      </body>
    </html>
  );
}
