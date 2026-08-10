import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const workspaceStates = sqliteTable(
  "workspace_states",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["run", "knowledge"] }).notNull(),
    source: text("source").notNull(),
    summary: text("summary").notNull(),
    blobKey: text("blob_key").notNull().unique(),
    byteSize: integer("byte_size").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("idx_workspace_states_created_at").on(table.createdAt)],
);
