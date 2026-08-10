import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "localhost:3000";
  const protocol = requestHeaders.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  const baseUrl = new URL(`${protocol}://${host}`);

  return {
    metadataBase: baseUrl,
    title: {
      default: "RLM Agent Observatory",
      template: "%s · RLM Agent Observatory",
    },
    description:
      "An independent live observability interface compatible with large, deeply nested Prime Agent runs.",
    icons: {
      icon: "/brand/rlm-agent-observatory.svg",
      shortcut: "/brand/rlm-agent-observatory.svg",
    },
    openGraph: {
      title: "RLM Agent Observatory",
      description: "Independent Prime Agent-compatible observability. Agent runs, made legible.",
      type: "website",
    },
    twitter: {
      card: "summary",
      title: "RLM Agent Observatory",
      description: "Independent Prime Agent-compatible observability. Agent runs, made legible.",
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
      <body>{children}</body>
    </html>
  );
}
