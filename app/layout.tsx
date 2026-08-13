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
      default: "Recursopus",
      template: "%s · Recursopus",
    },
    description:
      "Inspect deep and wide recursive agent swarms, replay every run, and visualize learned knowledge in real time.",
    icons: {
      icon: "/brand/recursopus.svg",
      shortcut: "/brand/recursopus.svg",
    },
    openGraph: {
      title: "Recursopus",
      description: "Inspect deep and wide recursive agent swarms, replay every run, and visualize learned knowledge in real time.",
      type: "website",
      images: [{ url: "/brand/recursopus-social.png", width: 2048, height: 682, alt: "Recursopus recursive agent swarm" }],
    },
    twitter: {
      card: "summary_large_image",
      title: "Recursopus",
      description: "Inspect deep and wide recursive agent swarms, replay every run, and visualize learned knowledge in real time.",
      images: ["/brand/recursopus-social.png"],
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
