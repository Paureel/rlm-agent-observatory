import { redirect } from "next/navigation";

export const metadata = {
  title: "Knowledge Base",
  description: "Durable memories, skills, prompt notes, and refinements from a connected Prime Agent run.",
};

export default function KnowledgePage() {
  redirect("/?tab=knowledge");
}
