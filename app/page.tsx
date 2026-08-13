import { RecursopusApp } from "./components/RecursopusApp";

export const metadata = {
  description: "Independent live observability compatible with complex Prime Agent runs.",
};

export default async function Home({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <RecursopusApp initialSurface={tab === "knowledge" ? "knowledge" : "overview"} />;
}
