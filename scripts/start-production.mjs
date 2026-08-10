import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const server = resolve("dist/standalone/server.js");

if (!existsSync(server)) {
  throw new Error("Production output is missing. Run `npm run build` before `npm start`.");
}

process.env.HOST ??= "127.0.0.1";
process.env.PORT ??= "3000";

await import(pathToFileURL(server).href);
