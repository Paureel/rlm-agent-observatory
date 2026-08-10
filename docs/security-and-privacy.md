# Security and privacy

The observatory is designed for a trusted local operator, not as a public telemetry service.

## Controls

- The bridge listens on `127.0.0.1` only.
- Browser requests with an Origin are accepted only from `http://localhost:3000`.
- `/events` requires a random token of at least 24 characters.
- Slow consumers are disconnected before buffers become unbounded.
- Attachments declare no extension UI, no client ownership, and no client environment.
- Prime authentication remains inside Prime Agent.
- The upstream checkout is pinned to a full commit and installed with lifecycle scripts disabled.
- Saved projects are written only to browser IndexedDB; the application exposes no server-side project write API.
- Production responses deny framing, restrict content sources, disable sensitive browser capabilities, and suppress referrers.

## Sensitive data

The authenticated local stream can contain full prompts and bounded, credential-filtered tool arguments/results. Filtering reduces accidental credential exposure but is not a guarantee that arbitrary private data is absent. A model may read proprietary source, medical data, local paths, or secrets not shaped like credentials.

Treat these as secrets:

- The complete dashboard URL while the bridge is running.
- Saved project files and local persistence storage.
- Screenshots, recordings, and exported workbooks.
- Bridge logs and raw test fixtures.

Raw hidden chain-of-thought is not requested and cannot be displayed. The transcript may show a clearly labelled protected marker and available concise model summaries, but it must not imply access to private reasoning.

The project serializer strips credential-shaped telemetry URL parameters and validates imported shape, version, string bounds, collection sizes, and total bytes. These controls reduce accidental exposure and resource abuse; they do not make an exported project safe to publish.

## Safe sharing checklist

1. Reproduce with synthetic data.
2. Remove the telemetry query string from screenshots.
3. Inspect prompts, tool payloads, paths, tags, and project names.
4. Do not attach saved projects to public issues.
5. Stop the bridge to invalidate its ephemeral token.
