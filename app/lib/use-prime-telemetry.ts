"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import {
  createPrimeTelemetryState,
  decodeDashboardEnvelope,
  reducePrimeTelemetry,
  type DashboardSnapshot,
  type PrimeTelemetryState,
} from "./prime-telemetry";

export type PrimeTelemetryConnectionStatus =
  | "connecting"
  | "live"
  | "resyncing"
  | "offline"
  | "simulated";

export type PrimeTelemetryStreamErrorKind =
  | "configuration"
  | "transport"
  | "validation"
  | "resync";

export interface PrimeTelemetryStreamError {
  kind: PrimeTelemetryStreamErrorKind;
  message: string;
  at: string;
  eventId?: string;
}

export interface PrimeTelemetryEventSource {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export type PrimeTelemetryEventSourceFactory = (
  url: string,
  init: EventSourceInit,
) => PrimeTelemetryEventSource;

export interface UsePrimeTelemetryOptions {
  /** An HTTP(S) SSE endpoint hosted on localhost, 127.0.0.0/8, or ::1. */
  url?: string | null;
  enabled?: boolean;
  withCredentials?: boolean;
  /** Used only when no live URL is configured. Every envelope must be simulated. */
  simulatedEnvelopes?: readonly unknown[];
  maxReconnects?: number;
  maxErrors?: number;
  maxValidationErrors?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Maximum visual publish cadence. Incoming envelopes are still reduced losslessly. */
  renderIntervalMs?: number;
  /** Useful for SSR URL resolution and deterministic tests. */
  baseUrl?: string;
  /** Test seam; production callers normally use the browser EventSource. */
  eventSourceFactory?: PrimeTelemetryEventSourceFactory;
}

export interface UsePrimeTelemetryResult {
  state: PrimeTelemetryState;
  snapshot: DashboardSnapshot | null;
  status: PrimeTelemetryConnectionStatus;
  connectionStatus: PrimeTelemetryConnectionStatus;
  errors: PrimeTelemetryStreamError[];
  error: PrimeTelemetryStreamError | null;
  reconnectCount: number;
  isDaemonData: boolean;
  reconnect(): void;
}

export interface PrimeTelemetryUrlSuccess {
  ok: true;
  url: string;
}

export interface PrimeTelemetryUrlFailure {
  ok: false;
  error: string;
}

export type PrimeTelemetryUrlResult =
  | PrimeTelemetryUrlSuccess
  | PrimeTelemetryUrlFailure;

export const DEFAULT_PRIME_TELEMETRY_MAX_RECONNECTS = 5;
export const DEFAULT_PRIME_TELEMETRY_MAX_ERRORS = 8;
export const DEFAULT_PRIME_TELEMETRY_MAX_VALIDATION_ERRORS = 3;
export const DEFAULT_PRIME_TELEMETRY_RECONNECT_BASE_MS = 500;
export const DEFAULT_PRIME_TELEMETRY_RECONNECT_MAX_MS = 10_000;
export const DEFAULT_PRIME_TELEMETRY_RENDER_INTERVAL_MS = 160;

const HARD_MAX_RECONNECTS = 20;
const HARD_MAX_ERRORS = 50;
const HARD_MAX_VALIDATION_ERRORS = 10;
const HARD_MAX_RECONNECT_DELAY_MS = 60_000;
const HARD_MAX_RENDER_INTERVAL_MS = 2_000;

function boundedInteger(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(value as number)));
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost" || normalized === "::1") return true;
  if (!/^127(?:\.\d{1,3}){3}$/.test(normalized)) return false;
  return normalized
    .split(".")
    .every((part) => Number(part) >= 0 && Number(part) <= 255);
}

export function resolvePrimeTelemetryUrl(
  input: string,
  baseUrl?: string,
): PrimeTelemetryUrlResult {
  const base =
    baseUrl ??
    (typeof window === "undefined" ? undefined : window.location.href);

  try {
    const url = base ? new URL(input, base) : new URL(input);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { ok: false, error: "Telemetry SSE must use HTTP or HTTPS." };
    }
    if (url.username || url.password) {
      return { ok: false, error: "Telemetry SSE URLs cannot contain user info." };
    }
    if (!isLoopbackHostname(url.hostname)) {
      return { ok: false, error: "Telemetry SSE must resolve to a loopback host." };
    }
    return { ok: true, url: url.href };
  } catch {
    return { ok: false, error: "Telemetry SSE URL is invalid." };
  }
}

export function isLoopbackPrimeTelemetryUrl(
  input: string,
  baseUrl?: string,
): boolean {
  return resolvePrimeTelemetryUrl(input, baseUrl).ok;
}

export function telemetryUrlForRoot(input: string, rootSessionId: string): string {
  const url = new URL(input);
  if (url.searchParams.get("root") === rootSessionId) return url.href;
  url.searchParams.set("root", rootSessionId);
  return url.href;
}

interface SimulationProjection {
  state: PrimeTelemetryState;
  errors: string[];
}

export function createSimulatedPrimeTelemetryState(
  inputs: readonly unknown[],
): SimulationProjection {
  let state = createPrimeTelemetryState();
  const errors: string[] = [];

  for (const input of inputs) {
    const decoded = decodeDashboardEnvelope(input);
    if (!decoded.ok) {
      errors.push(decoded.error);
      continue;
    }
    if (decoded.value.source !== "simulated") {
      errors.push("The local simulation feed contained a non-simulated envelope.");
      continue;
    }
    state = reducePrimeTelemetry(state, decoded.value);
  }

  if (
    inputs.length > 0 &&
    (state.projectionSource !== "simulated" || state.snapshot === null)
  ) {
    errors.push("The local simulation feed must begin with a simulated snapshot.");
  }

  return { state, errors };
}

interface ConnectionState {
  status: PrimeTelemetryConnectionStatus;
  errors: PrimeTelemetryStreamError[];
  reconnectCount: number;
}

function initialTelemetry(
  options: UsePrimeTelemetryOptions,
): { telemetry: PrimeTelemetryState; connection: ConnectionState } {
  const enabled = options.enabled ?? true;
  if (!enabled) {
    return {
      telemetry: createPrimeTelemetryState(),
      connection: { status: "offline", errors: [], reconnectCount: 0 },
    };
  }

  if (options.url) {
    return {
      telemetry: createPrimeTelemetryState(),
      connection: { status: "connecting", errors: [], reconnectCount: 0 },
    };
  }

  const simulation = createSimulatedPrimeTelemetryState(
    options.simulatedEnvelopes ?? [],
  );
  const isSimulated =
    simulation.state.projectionSource === "simulated" &&
    simulation.state.snapshot !== null;

  return {
    telemetry: isSimulated ? simulation.state : createPrimeTelemetryState(),
    connection: {
      status: isSimulated ? "simulated" : "offline",
      errors: [],
      reconnectCount: 0,
    },
  };
}

function appendError(
  errors: readonly PrimeTelemetryStreamError[],
  error: PrimeTelemetryStreamError,
  limit: number,
): PrimeTelemetryStreamError[] {
  if (limit === 0) return [];
  return [...errors, error].slice(-limit);
}

export function usePrimeTelemetry(
  options: UsePrimeTelemetryOptions = {},
): UsePrimeTelemetryResult {
  const [initial] = useState(() => initialTelemetry(options));

  const [telemetry, setTelemetry] = useState<PrimeTelemetryState>(
    initial.telemetry,
  );
  const telemetryRef = useRef(telemetry);
  const [connection, setConnection] = useState<ConnectionState>(
    initial.connection,
  );
  const activeEndpointRef = useRef<string | null>(null);
  const [restartToken, requestReconnect] = useReducer(
    (value: number) => value + 1,
    0,
  );

  const {
    url,
    enabled = true,
    withCredentials = false,
    simulatedEnvelopes,
    eventSourceFactory,
    baseUrl,
  } = options;
  const maxReconnects = boundedInteger(
    options.maxReconnects,
    DEFAULT_PRIME_TELEMETRY_MAX_RECONNECTS,
    0,
    HARD_MAX_RECONNECTS,
  );
  const maxErrors = boundedInteger(
    options.maxErrors,
    DEFAULT_PRIME_TELEMETRY_MAX_ERRORS,
    0,
    HARD_MAX_ERRORS,
  );
  const maxValidationErrors = boundedInteger(
    options.maxValidationErrors,
    DEFAULT_PRIME_TELEMETRY_MAX_VALIDATION_ERRORS,
    1,
    HARD_MAX_VALIDATION_ERRORS,
  );
  const reconnectBaseMs = boundedInteger(
    options.reconnectBaseMs,
    DEFAULT_PRIME_TELEMETRY_RECONNECT_BASE_MS,
    0,
    HARD_MAX_RECONNECT_DELAY_MS,
  );
  const reconnectMaxMs = boundedInteger(
    options.reconnectMaxMs,
    DEFAULT_PRIME_TELEMETRY_RECONNECT_MAX_MS,
    reconnectBaseMs,
    HARD_MAX_RECONNECT_DELAY_MS,
  );
  const renderIntervalMs = boundedInteger(
    options.renderIntervalMs,
    DEFAULT_PRIME_TELEMETRY_RENDER_INTERVAL_MS,
    0,
    HARD_MAX_RENDER_INTERVAL_MS,
  );

  useEffect(() => {
    let disposed = false;
    let source: PrimeTelemetryEventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingTelemetry: PrimeTelemetryState | null = null;
    let reconnects = 0;
    let consecutiveValidationErrors = 0;
    let retryPending = false;

    const flushTelemetry = () => {
      publishTimer = undefined;
      const next = pendingTelemetry;
      pendingTelemetry = null;
      if (!disposed && next) setTelemetry(next);
    };

    const publishTelemetry = (next: PrimeTelemetryState, immediate = false) => {
      if (disposed) return;
      // Reduce every envelope against the newest state immediately, but coalesce
      // visual commits so bursts do not turn into layout/repaint storms.
      telemetryRef.current = next;
      pendingTelemetry = next;
      if (immediate || renderIntervalMs === 0) {
        if (publishTimer !== undefined) clearTimeout(publishTimer);
        flushTelemetry();
      } else if (publishTimer === undefined) {
        publishTimer = setTimeout(flushTelemetry, renderIntervalMs);
      }
    };

    const setStatus = (status: PrimeTelemetryConnectionStatus) => {
      if (disposed) return;
      setConnection((current) => current.status === status ? current : { ...current, status });
    };

    const reportError = (
      kind: PrimeTelemetryStreamErrorKind,
      message: string,
      eventId?: string,
    ) => {
      if (disposed) return;
      const error: PrimeTelemetryStreamError = {
        kind,
        message,
        at: new Date().toISOString(),
        eventId,
      };
      setConnection((current) => ({
        ...current,
        errors: appendError(current.errors, error, maxErrors),
      }));
    };

    const closeSource = () => {
      const current = source;
      source = null;
      if (!current) return;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.close();
    };

    const resolved = url ? resolvePrimeTelemetryUrl(url, baseUrl) : null;
    const followCampaign = resolved?.ok &&
      new URL(resolved.url).searchParams.get("follow") === "1";

    const connect = (resyncing: boolean) => {
      if (disposed || !resolved?.ok) return;
      retryPending = false;
      setStatus(resyncing ? "resyncing" : "connecting");

      const factory: PrimeTelemetryEventSourceFactory | undefined =
        eventSourceFactory ??
        (typeof EventSource === "undefined"
          ? undefined
          : (endpoint, init) => new EventSource(endpoint, init));

      if (!factory) {
        reportError(
          "configuration",
          "This browser does not provide EventSource for the telemetry stream.",
        );
        setStatus("offline");
        return;
      }

      let current: PrimeTelemetryEventSource;
      try {
        current = factory(resolved.url, { withCredentials });
      } catch {
        reportError("transport", "The telemetry stream could not be opened.");
        scheduleReconnect(resyncing);
        return;
      }
      source = current;

      current.onopen = () => {
        // A transport open is not enough to call the data live. The first valid
        // daemon snapshot/delta below establishes that state.
      };

      current.onmessage = (event) => {
        if (disposed || source !== current) return;
        const decoded =
          typeof event.data === "string"
            ? (() => {
                try {
                  return decodeDashboardEnvelope(JSON.parse(event.data) as unknown);
                } catch {
                  return { ok: false as const, error: "Telemetry event is not valid JSON." };
                }
              })()
            : { ok: false as const, error: "Telemetry event data must be text." };

        if (!decoded.ok || decoded.value.source === "simulated") {
          consecutiveValidationErrors += 1;
          reportError(
            "validation",
            !decoded.ok
              ? decoded.error
              : "A live SSE stream cannot publish simulated telemetry.",
            decoded.ok ? decoded.value.eventId : undefined,
          );
          if (consecutiveValidationErrors >= maxValidationErrors) {
            scheduleReconnect(true);
          }
          return;
        }

        if (typeof window !== "undefined") {
          const correctedTelemetryUrl = telemetryUrlForRoot(resolved.url, decoded.value.rootSessionId);
          if (correctedTelemetryUrl !== resolved.url) {
            const page = new URL(window.location.href);
            page.searchParams.set("telemetry", correctedTelemetryUrl);
            window.history.replaceState(window.history.state, "", page);
          }
        }

        consecutiveValidationErrors = 0;
        const previous = telemetryRef.current;
        const next = reducePrimeTelemetry(previous, decoded.value);
        publishTelemetry(
          next,
          decoded.value.payload.type === "snapshot.replace" || next.sync !== "ready",
        );

        if (next.sync === "resync_required") {
          reportError(
            "resync",
            next.issue?.message ?? "The telemetry stream requires a fresh snapshot.",
            decoded.value.eventId,
          );
          scheduleReconnect(true);
          return;
        }

        if (next.sync === "closed") {
          // Sequential campaigns can replace the root at the same endpoint.
          // Opt in explicitly; ordinary single-run views remain historical.
          if (followCampaign) {
            scheduleReconnect(false);
            return;
          }
          closeSource();
          setStatus("offline");
          return;
        }

        if (
          next.sync === "ready" &&
          next.projectionSource === "daemon" &&
          next.snapshot !== null
        ) {
          // Retry limits are consecutive-failure limits, not lifetime limits.
          // A busy run can legitimately cross transient local transport drops;
          // once a validated daemon envelope arrives, the connection is healthy
          // again and must regain its full automatic-recovery budget.
          reconnects = 0;
          setConnection((currentConnection) =>
            currentConnection.status === "live" &&
            currentConnection.reconnectCount === 0
              ? currentConnection
              : {
                  ...currentConnection,
                  status: "live",
                  reconnectCount: 0,
                },
          );
        }
      };

      current.onerror = () => {
        if (disposed || source !== current) return;
        reportError("transport", "The telemetry stream disconnected.");
        scheduleReconnect(false);
      };
    };

    const scheduleReconnect = (resyncing: boolean) => {
      if (disposed || retryPending) return;
      retryPending = true;
      closeSource();

      // An opted-in campaign may spend longer than the usual retry budget
      // archiving a batch and starting its next daemon. Keep the capped
      // backoff while waiting; malformed streams still exhaust their budget.
      if (reconnects >= maxReconnects && (!followCampaign || resyncing)) {
        setStatus("offline");
        return;
      }

      reconnects += 1;
      setConnection((current) => ({
        ...current,
        status: resyncing ? "resyncing" : "connecting",
        reconnectCount: reconnects,
      }));
      const delay = Math.min(
        reconnectMaxMs,
        reconnectBaseMs * 2 ** Math.min(reconnects - 1, 16),
      );
      reconnectTimer = setTimeout(() => connect(resyncing), delay);
    };

    const resetConnection = (
      nextTelemetry: PrimeTelemetryState,
      status: PrimeTelemetryConnectionStatus,
    ) => {
      publishTelemetry(nextTelemetry, true);
      setConnection({ status, errors: [], reconnectCount: 0 });
    };

    if (!enabled) {
      activeEndpointRef.current = null;
      resetConnection(createPrimeTelemetryState(), "offline");
    } else if (!url) {
      activeEndpointRef.current = null;
      const simulation = createSimulatedPrimeTelemetryState(
        simulatedEnvelopes ?? [],
      );
      const validSimulation =
        simulation.state.projectionSource === "simulated" &&
        simulation.state.snapshot !== null;
      resetConnection(
        validSimulation ? simulation.state : createPrimeTelemetryState(),
        validSimulation ? "simulated" : "offline",
      );
      for (const message of simulation.errors.slice(-maxErrors)) {
        reportError("validation", message);
      }
    } else if (!resolved?.ok) {
      activeEndpointRef.current = null;
      resetConnection(createPrimeTelemetryState(), "offline");
      reportError("configuration", resolved?.error ?? "Telemetry SSE URL is invalid.");
    } else {
      const sameEndpoint = activeEndpointRef.current === resolved.url;
      activeEndpointRef.current = resolved.url;
      // A manual reconnect to the same endpoint must not blank the last exact
      // snapshot. Keep it visible until the replacement attach arrives.
      resetConnection(
        sameEndpoint && telemetryRef.current.snapshot
          ? telemetryRef.current
          : createPrimeTelemetryState(),
        "connecting",
      );
      connect(false);
    }

    return () => {
      disposed = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      if (publishTimer !== undefined) clearTimeout(publishTimer);
      pendingTelemetry = null;
      closeSource();
    };
  }, [
    baseUrl,
    enabled,
    eventSourceFactory,
    maxErrors,
    maxReconnects,
    maxValidationErrors,
    reconnectBaseMs,
    reconnectMaxMs,
    renderIntervalMs,
    restartToken,
    simulatedEnvelopes,
    url,
    withCredentials,
  ]);

  return {
    state: telemetry,
    snapshot: telemetry.snapshot,
    status: connection.status,
    connectionStatus: connection.status,
    errors: connection.errors,
    // Keep recovered transport events in `errors` for diagnostics, but do not
    // present an old disconnect as the active stream error after resync.
    error:
      connection.status === "live"
        ? null
        : connection.errors.at(-1) ?? null,
    reconnectCount: connection.reconnectCount,
    isDaemonData: telemetry.projectionSource === "daemon",
    reconnect: requestReconnect,
  };
}
