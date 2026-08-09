import { Dashboard } from "./components/Dashboard";

export const metadata = {
  title: "Prime Agent Command Center",
  description: "Live observability for complex Prime Agent runs.",
};

export default function Home() {
  return <Dashboard />;
}
