import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const protocol = requestHeaders.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  const baseUrl = new URL(`${protocol}://${host}`);

  return {
    metadataBase: baseUrl,
    title: {
      default: "Prime Agent Command Center",
      template: "%s · Prime Agent",
    },
    description:
      "A live observability command center for large, deeply nested Prime Agent runs.",
    icons: {
      icon: "/brand/prime-butterfly.svg",
      shortcut: "/brand/prime-butterfly.svg",
    },
    openGraph: {
      title: "Prime / Observe",
      description: "Agent runs, made legible.",
      type: "website",
      images: [{ url: new URL("/og.png", baseUrl).toString(), width: 1728, height: 922, alt: "Prime Agent live observability command center" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Prime / Observe",
      description: "Agent runs, made legible.",
      images: [new URL("/og.png", baseUrl).toString()],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
