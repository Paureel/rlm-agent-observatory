import { env } from "cloudflare:workers";

import { isWorkspaceStatePayload, WORKSPACE_STATE_SCHEMA, type WorkspaceStatePayload } from "../../lib/workspace-state";

const MAX_STATE_BYTES = 32 * 1024 * 1024;
const MAX_SAVED_STATES = 100;

async function ensureSchema() {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS workspace_states (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('run', 'knowledge')),
      source TEXT NOT NULL,
      summary TEXT NOT NULL,
      blob_key TEXT NOT NULL UNIQUE,
      byte_size INTEGER NOT NULL,
      schema_version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_workspace_states_created_at ON workspace_states(created_at)"),
    env.DB.prepare("PRAGMA optimize"),
  ]);
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function stateSource(payload: WorkspaceStatePayload) {
  if (payload.kind === "knowledge") return "knowledge index";
  return payload.source.mode === "daemon" ? "Prime daemon" : payload.source.mode === "saved" ? "saved replay" : "simulated workspace";
}

function stateSummary(payload: WorkspaceStatePayload) {
  if (payload.kind === "knowledge") return `${payload.items.length} durable knowledge records`;
  const agents = payload.telemetryState?.snapshot?.agents.length ?? 20;
  const spans = (payload.telemetryState?.snapshot?.tools.length ?? 0) + (payload.telemetryState?.snapshot?.statuses.length ?? 0);
  return `${agents} agents · ${spans} replayable spans`;
}

function rowToRecord(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    name: String(row.name),
    kind: String(row.kind),
    source: String(row.source),
    summary: String(row.summary),
    byteSize: Number(row.byte_size),
    schemaVersion: Number(row.schema_version),
    createdAt: new Date(Number(row.created_at)).toISOString(),
    updatedAt: new Date(Number(row.updated_at)).toISOString(),
  };
}

export async function GET(request: Request) {
  await ensureSchema();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    const result = await env.DB.prepare(`SELECT id, name, kind, source, summary, byte_size, schema_version, created_at, updated_at
      FROM workspace_states ORDER BY created_at DESC LIMIT ?`).bind(MAX_SAVED_STATES).all();
    return json({ states: result.results.map((row: unknown) => rowToRecord(row as Record<string, unknown>)) });
  }

  const row = await env.DB.prepare(`SELECT id, name, kind, source, summary, blob_key, byte_size, schema_version, created_at, updated_at
    FROM workspace_states WHERE id = ?`).bind(id).first<Record<string, unknown>>();
  if (!row) return json({ error: "Saved state not found." }, 404);
  const blob = await env.STATE_BLOBS.get(String(row.blob_key));
  if (!blob) return json({ error: "Saved state payload is unavailable." }, 410);
  const payload = await blob.json<unknown>();
  if (!isWorkspaceStatePayload(payload)) return json({ error: "Saved state uses an unsupported schema." }, 422);
  return json({ ...rowToRecord(row), payload });
}

export async function POST(request: Request) {
  await ensureSchema();
  const body = await request.json().catch(() => null) as { name?: unknown; payload?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!name) return json({ error: "Give this state a name." }, 400);
  if (!isWorkspaceStatePayload(body?.payload)) return json({ error: `State must use ${WORKSPACE_STATE_SCHEMA}.` }, 400);

  const serialized = JSON.stringify(body.payload);
  const byteSize = new TextEncoder().encode(serialized).byteLength;
  if (byteSize > MAX_STATE_BYTES) return json({ error: "State is larger than the 32 MB snapshot limit." }, 413);

  const id = crypto.randomUUID();
  const blobKey = `workspace-states/${id}.json`;
  const now = Date.now();
  const source = stateSource(body.payload);
  const summary = stateSummary(body.payload);
  await env.STATE_BLOBS.put(blobKey, serialized, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { schema: WORKSPACE_STATE_SCHEMA, kind: body.payload.kind },
  });

  try {
    await env.DB.prepare(`INSERT INTO workspace_states
      (id, name, kind, source, summary, blob_key, byte_size, schema_version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .bind(id, name, body.payload.kind, source, summary, blobKey, byteSize, now, now).run();
  } catch (error) {
    await env.STATE_BLOBS.delete(blobKey);
    throw error;
  }

  return json({ id, name, kind: body.payload.kind, source, summary, byteSize, schemaVersion: 1, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }, 201);
}

export async function DELETE(request: Request) {
  await ensureSchema();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return json({ error: "State id is required." }, 400);
  const row = await env.DB.prepare("SELECT blob_key FROM workspace_states WHERE id = ?").bind(id).first<{ blob_key: string }>();
  if (!row) return json({ error: "Saved state not found." }, 404);
  await env.DB.prepare("DELETE FROM workspace_states WHERE id = ?").bind(id).run();
  await env.STATE_BLOBS.delete(row.blob_key);
  return json({ ok: true });
}
