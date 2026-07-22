import Link from "next/link";
import type { Metadata } from "next";
import NavAuth from "./nav-auth";
import "./globals.css";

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
    <html lang="en-PH">
      <body className="bg-ballot text-ink font-body antialiased">
        <header className="border-b border-gray-200 bg-white">
          <NavAuth />
        </header>
        {children}
      </body>
    </html>
  );
}
