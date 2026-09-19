import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { expandTopologyIntent } from "./planner-contract.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const intentSchemaPath = path.join(root, "topology-intent.schema.json");
const serveStatic = process.argv.includes("--serve");
const host = "127.0.0.1";
const port = Number(process.env.BLUEPRINT_PORT ?? (serveStatic ? 4317 : 4318));
const maxBodyBytes = 4 * 1024 * 1024;
let activeGeneration = false;
const bundledCodexScript = path.join(root, "node_modules", "@openai", "codex", "bin", "codex.js");

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
]);

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new Error("Request is larger than 4 MB.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function runCommand(command, args, { input, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Codex planning exceeded the time limit."));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve({ stdout, stderr });
      else {
        const raw = (stderr.trim() || stdout.trim()).replace(/\x1B\[[0-?]*[ -\/]*[@-~]/g, "");
        const errorLines = raw.split(/\r?\n/).filter((line) => /^error\b|^ERROR\b|invalid_request_error|stream disconnected/i.test(line.trim()));
        const summary = errorLines.slice(-4).join("\n") || raw.slice(-2_400);
        reject(new Error(summary || `Codex exited with status ${code}.`));
      }
    });
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

function codexInvocation(args) {
  const configured = process.env.CODEX_BIN?.trim();
  if (configured) {
    return path.extname(configured).toLowerCase() === ".js"
      ? { command: process.execPath, args: [configured, ...args], source: "configured Codex CLI" }
      : { command: configured, args, source: "configured Codex CLI" };
  }
  if (existsSync(bundledCodexScript)) {
    return { command: process.execPath, args: [bundledCodexScript, ...args], source: "bundled Codex CLI" };
  }
  return { command: "codex", args, source: "system Codex CLI" };
}

function plannerPrompt(payload) {
  const constraints = payload.constraints ?? {};
  const current = payload.currentBlueprint
    ? `\nRefine this existing blueprint while preserving useful node IDs:\n${JSON.stringify(payload.currentBlueprint)}`
    : "";
  return `You extract a compact topology intent for a recursive agent orchestration system.

Represent the user's requested agent tree as generic repeatable families. A deterministic expander will turn the families into individually visible nodes. Return only the JSON object required by the output schema. Do not write the expanded node list yourself.

Expansion modes:
- singleton: exactly one node below a parent family that expands to one node. The root must be a singleton with parentFamilyId null.
- items: one sibling node for every explicitly named or semantically distinct item. Put each key and human-readable label in expansion.items.
- numeric-range: one sibling node per integer from rangeStart through rangeEnd, inclusive.
- per-parent: one child node for every expanded node in parentFamilyId. Use this for requests such as one helper per worker.
- items-per-parent or numeric-range-per-parent: the same item set or range beneath every expanded parent.
- chain: one node per integer in a linear parent-child chain; the first attaches to parentFamilyId.

Use {{item.key}}, {{item.label}}, or {{item.index}} in family text templates. Use {{parent.key}}, {{parent.label}}, or {{parent.index}} when the parent identity matters. Fill unused expansion fields with items [], rangeStart 1, rangeEnd 1, and labelTemplate "{{item.key}}".

Planning rules:
- Preserve explicit topology exactly. "One per", "one for each", "every", "separate", a named list, or an explicit count must become a repeated family, never an interchangeable pooled instance count.
- When the user refers to a finite, standard set without listing its members, enumerate that set in items if its member identities matter. This is domain interpretation performed in the returned data, not a special topology rule.
- A fixed repeated family normally has fixed allocation 1..1 because expansion already creates each visible role.
- "One dynamic agent per fixed agent" is a dynamic per-parent family with allocation 0..1 and a concrete spawn condition. Do not create one shared dynamic pool unless the user asked for a shared pool.
- Use allocation maxInstances greater than 1 only for an explicitly interchangeable pool represented by one visible template.
- Explicit cardinality outranks maxAgents. Emit the requested family/range even if expansion exceeds the requested envelope; the client will surface and raise capacity.
- Keep inferred supporting families economical, but never merge, omit, or pool roles the user asked to see independently.
- Every family has one parent family except the root. Dependencies refer to family IDs; matching item keys are paired automatically, singleton dependencies are shared, otherwise all dependency instances are used.
- Put final synthesis on the root unless a separate synthesis stage is materially necessary.
- Use dynamic allocation only for evidence-triggered work, with bounded min/max and specific spawn/stop conditions.
- A null tokenBudget means no global token cap. Use resources.maxTokens null for any role whose token cap the user explicitly removes; never replace unlimited with a large numeric cap.
- Use "inherit" for model names unless the user explicitly requests a configured alias.
- Do not inspect files or call tools. This is a planning-only extraction task.

User problem:
${String(payload.problem ?? "").trim()}

Requested global constraints:
${JSON.stringify(constraints)}${current}`;
}

async function codexStatus() {
  try {
    const invocation = codexInvocation(["--version"]);
    const result = await runCommand(invocation.command, invocation.args, { timeoutMs: 4_000 });
    return { available: true, version: result.stdout.trim() || "Codex CLI", source: invocation.source };
  } catch (error) {
    return { available: false, version: null, error: error instanceof Error ? error.message : String(error) };
  }
}

async function generateBlueprint(payload) {
  const problem = String(payload.problem ?? "").trim();
  if (problem.length < 20) throw new Error("Describe the problem in at least 20 characters.");
  if (problem.length > 8_000) throw new Error("Problem descriptions are limited to 8,000 characters.");
  if (activeGeneration) throw new Error("A Codex planning run is already active.");

  activeGeneration = true;
  const sessionDir = path.join(tmpdir(), `rlm-blueprint-${randomUUID()}`);
  const outputPath = path.join(sessionDir, "topology-intent.json");
  try {
    await mkdir(sessionDir, { recursive: true });
    const prompt = plannerPrompt(payload);
    const invocation = codexInvocation([
      "exec",
      "--ephemeral",
      "--sandbox", "read-only",
      "--skip-git-repo-check",
      "--output-schema", intentSchemaPath,
      "--output-last-message", outputPath,
      "--color", "never",
      "--config", "model_reasoning_effort=\"low\"",
      "-",
    ]);
    await runCommand(invocation.command, invocation.args, { input: prompt, timeoutMs: 180_000 });
    const intent = JSON.parse(await readFile(outputPath, "utf8"));
    return expandTopologyIntent(intent, payload.constraints, problem);
  } finally {
    activeGeneration = false;
    await rm(sessionDir, { recursive: true, force: true });
  }
}

async function serveFile(requestPath, response) {
  const dist = path.join(root, "dist");
  const safePath = requestPath === "/" ? "/index.html" : requestPath;
  const resolved = path.resolve(dist, `.${safePath}`);
  const candidate = resolved.startsWith(dist) && existsSync(resolved) ? resolved : path.join(dist, "index.html");
  const finalPath = existsSync(candidate) ? candidate : path.join(dist, "index.html");
  if (!existsSync(finalPath)) {
    sendJson(response, 503, { error: "The designer has not been built. Run npm run build first." });
    return;
  }
  const statPath = path.extname(finalPath);
  response.writeHead(200, {
    "content-type": mimeTypes.get(statPath) ?? "application/octet-stream",
    "cache-control": finalPath.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable",
  });
  createReadStream(finalPath).pipe(response);
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${host}:${port}`);
  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, { service: "agent-blueprint-designer", planner: await codexStatus() });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/blueprints/generate") {
      const payload = await readJson(request);
      sendJson(response, 200, { blueprint: await generateBlueprint(payload) });
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      sendJson(response, 404, { error: "Unknown API route." });
      return;
    }
    if (serveStatic && request.method === "GET") {
      await serveFile(url.pathname, response);
      return;
    }
    sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = /already active/i.test(message) ? 409 : /JSON|characters|KB|MB|Describe/i.test(message) ? 400 : 500;
    sendJson(response, status, { error: message });
  }
});

server.listen(port, host, () => {
  console.log(`Agent Blueprint Designer ${serveStatic ? "app" : "planner"} listening on http://${host}:${port}`);
});
