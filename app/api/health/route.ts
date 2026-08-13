import packageInfo from "../../../package.json";

export function GET() {
  return Response.json(
    {
      status: "ok",
      service: "recursopus",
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
