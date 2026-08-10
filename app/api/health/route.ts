import packageInfo from "../../../package.json";

export function GET() {
  return Response.json(
    {
      status: "ok",
      service: "rlm-agent-observatory",
      version: packageInfo.version,
      persistence: "browser-indexeddb",
    },
    {
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}
