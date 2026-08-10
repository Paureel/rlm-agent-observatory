import { KnowledgeDashboard } from "../components/KnowledgeDashboard";

export const metadata = {
  title: "Knowledge Base",
  description: "Durable memories, skills, prompt notes, subagents, and refinements learned by Prime Agent.",
};

export default function KnowledgePage() {
  return <KnowledgeDashboard />;
}
