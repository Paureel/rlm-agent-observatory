"use client";

import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import styles from "./ExecutionTimeline.module.css";
import {
  calculateTimelineVirtualWindow,
  TIMELINE_ROW_HEIGHT,
  TIMELINE_RULER_HEIGHT,
} from "../lib/scalability";

export const EXECUTION_ACTIVITY_TYPES = [
  "coding",
  "reading",
  "testing",
  "reviewing",
  "waiting",
  "blocked",
  "completed",
] as const;


export type ExecutionActivityType =
  (typeof EXECUTION_ACTIVITY_TYPES)[number];

export type ExecutionAgentStatus =
  | "active"
  | "idle"
  | "waiting"
  | "blocked"
  | "completed"
  | "offline";

export type ExecutionTimelineTimestamp = number | string | Date;

export interface ExecutionTimelineAgent {
  id: string;
  name: string;
  role?: string;
  status?: ExecutionAgentStatus;
  /** Optional initials or compact identifier rendered beside the agent name. */
  shortLabel?: string;
}

export interface ExecutionTimelineEvent {
  id: string;
  agentId: string;
  type: ExecutionActivityType;
  label: string;
  startTime: ExecutionTimelineTimestamp;
  /** Omit for an in-progress span. */
  endTime?: ExecutionTimelineTimestamp | null;
  description?: string;
  attributes?: Readonly<
    Record<string, string | number | boolean | null | undefined>
  >;
}

export interface ExecutionTimelineWindowPreset {
  label: string;
  durationMs: number;
}

export interface ExecutionTimelineProps {
  agents: readonly ExecutionTimelineAgent[];
  events: readonly ExecutionTimelineEvent[];
  /** Optional ungrouped observations for inspecting the summarized timeline. */
  detailedEvents?: readonly ExecutionTimelineEvent[];
  summaryDescription?: string;
  /** Supply an epoch, ISO string, or Date to drive the live edge externally. */
  now?: ExecutionTimelineTimestamp;
  live?: boolean;
  updateIntervalMs?: number;
  /**
   * Controlled investigation playhead. Use null for the live edge and undefined
   * for internal state.
   */
  cursorTime?: ExecutionTimelineTimestamp | null;
  defaultCursorTime?: ExecutionTimelineTimestamp | null;
  onCursorTimeChange?: (time: number | null) => void;
  timeWindowMs?: number;
  defaultTimeWindowMs?: number;
  timeWindowPresets?: readonly ExecutionTimelineWindowPreset[];
  onTimeWindowChange?: (durationMs: number) => void;
  visibleActivityTypes?: readonly ExecutionActivityType[];
  defaultVisibleActivityTypes?: readonly ExecutionActivityType[];
  onVisibleActivityTypesChange?: (
    activityTypes: readonly ExecutionActivityType[],
  ) => void;
  selectedAgentId?: string | null;
  defaultSelectedAgentId?: string | null;
  onSelectedAgentChange?: (agentId: string) => void;
  onEventActivate?: (event: ExecutionTimelineEvent) => void;
  timeZone?: "utc" | "local";
  maxHeight?: number | string;
  className?: string;
  ariaLabel?: string;
  emptyMessage?: string;
}

interface NormalizedEvent {
  event: ExecutionTimelineEvent;
  start: number;
  end: number;
  ongoing: boolean;
}

const DEFAULT_WINDOW_PRESETS: readonly ExecutionTimelineWindowPreset[] = [
  { label: "5m", durationMs: 5 * 60_000 },
  { label: "15m", durationMs: 15 * 60_000 },
  { label: "30m", durationMs: 30 * 60_000 },
  { label: "1h", durationMs: 60 * 60_000 },
];

const ACTIVITY_LABELS: Record<ExecutionActivityType, string> = {
  coding: "Coding",
  reading: "Reading",
  testing: "Testing",
  reviewing: "Reviewing",
  waiting: "Waiting",
  blocked: "Blocked",
  completed: "Completed",
};

const TICK_COUNT = 6;

function toTimestamp(value: ExecutionTimelineTimestamp | null | undefined) {
  if (value === undefined || value === null) return undefined;
  const timestamp =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function formatClock(
  timestamp: number,
  windowMs: number,
  timeZone: "utc" | "local",
) {
  const date = new Date(timestamp);
  const get = (utc: number, local: number) =>
    timeZone === "utc" ? utc : local;
  const month = get(date.getUTCMonth(), date.getMonth()) + 1;
  const day = get(date.getUTCDate(), date.getDate());
  const hours = get(date.getUTCHours(), date.getHours());
  const minutes = get(date.getUTCMinutes(), date.getMinutes());
  const seconds = get(date.getUTCSeconds(), date.getSeconds());

  if (windowMs >= 24 * 60 * 60_000) {
    return `${pad(month)}-${pad(day)} ${pad(hours)}:${pad(minutes)}`;
  }

  if (windowMs >= 60 * 60_000) {
    return `${pad(hours)}:${pad(minutes)}`;
  }

  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function formatDuration(milliseconds: number) {
  const duration = Math.max(0, milliseconds);
  if (duration < 1_000) return `${Math.round(duration)}ms`;
  if (duration < 60_000) return `${(duration / 1_000).toFixed(1)}s`;
  if (duration < 60 * 60_000) {
    const minutes = Math.floor(duration / 60_000);
    const seconds = Math.floor((duration % 60_000) / 1_000);
    return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(duration / (60 * 60_000));
  const minutes = Math.floor((duration % (60 * 60_000)) / 60_000);
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

function joinClassNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

function focusAgentButton(
  source: HTMLElement,
  agentIndex: number,
  agentCount: number,
) {
  const container = source.closest<HTMLElement>("[data-timeline-viewport]");
  const boundedIndex = clamp(agentIndex, 0, Math.max(0, agentCount - 1));
  const focus = () => container
    ?.querySelector<HTMLButtonElement>(
      `[data-agent-button="${boundedIndex}"]`,
    )
    ?.focus();
  if (container && !container.querySelector(`[data-agent-button="${boundedIndex}"]`)) {
    container.scrollTop = TIMELINE_RULER_HEIGHT + boundedIndex * TIMELINE_ROW_HEIGHT;
    window.requestAnimationFrame(focus);
  } else {
    focus();
  }
}

export function ExecutionTimeline({
  agents,
  events: summaryEvents,
  detailedEvents,
  summaryDescription,
  now,
  live = true,
  updateIntervalMs = 1_000,
  cursorTime,
  defaultCursorTime = null,
  onCursorTimeChange,
  timeWindowMs,
  defaultTimeWindowMs = 15 * 60_000,
  timeWindowPresets = DEFAULT_WINDOW_PRESETS,
  onTimeWindowChange,
  visibleActivityTypes,
  defaultVisibleActivityTypes = EXECUTION_ACTIVITY_TYPES,
  onVisibleActivityTypesChange,
  selectedAgentId,
  defaultSelectedAgentId = null,
  onSelectedAgentChange,
  onEventActivate,
  timeZone = "utc",
  maxHeight = 560,
  className,
  ariaLabel = "Prime Agent execution timeline",
  emptyMessage = "No execution spans in this time window",
}: ExecutionTimelineProps) {
  const [showDetails, setShowDetails] = useState(false);
  const events = showDetails && detailedEvents ? detailedEvents : summaryEvents;
  const [clockNow, setClockNow] = useState(0);
  const [internalWindowMs, setInternalWindowMs] = useState(
    defaultTimeWindowMs,
  );
  const [internalVisibleTypes, setInternalVisibleTypes] = useState<
    readonly ExecutionActivityType[]
  >(defaultVisibleActivityTypes);
  const [internalSelectedAgent, setInternalSelectedAgent] = useState<
    string | null
  >(defaultSelectedAgentId);
  const [internalCursorTime, setInternalCursorTime] = useState<number | null>(
    () => toTimestamp(defaultCursorTime) ?? null,
  );
  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportMetrics, setViewportMetrics] = useState({
    height: typeof maxHeight === "number" ? maxHeight : 560,
    scrollTop: 0,
  });
  const inspectorId = useId();

  useEffect(() => {
    const viewportElement = viewportRef.current;
    if (!viewportElement) return;
    const publish = () => {
      const next = {
        height: viewportElement.clientHeight,
        scrollTop: viewportElement.scrollTop,
      };
      setViewportMetrics((current) =>
        current.height === next.height && current.scrollTop === next.scrollTop
          ? current
          : next,
      );
    };
    publish();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(publish);
    observer.observe(viewportElement);
    return () => observer.disconnect();
  }, [maxHeight]);

  useEffect(() => {
    if (!live || now !== undefined) return;

    const updateClock = () => setClockNow(Date.now());
    const initialUpdate = window.setTimeout(updateClock, 0);
    const interval = window.setInterval(
      updateClock,
      Math.max(250, updateIntervalMs),
    );

    return () => {
      window.clearTimeout(initialUpdate);
      window.clearInterval(interval);
    };
  }, [live, now, updateIntervalMs]);

  const resolvedWindowMs = Math.max(
    1_000,
    timeWindowMs ?? internalWindowMs,
  );
  const resolvedVisibleTypes = visibleActivityTypes ?? internalVisibleTypes;
  const visibleTypeSet = useMemo(
    () => new Set(resolvedVisibleTypes),
    [resolvedVisibleTypes],
  );
  const resolvedSelectedAgent =
    selectedAgentId === undefined
      ? internalSelectedAgent
      : selectedAgentId;
  const resolvedCursorTime =
    cursorTime === undefined
      ? internalCursorTime
      : cursorTime === null
        ? null
        : (toTimestamp(cursorTime) ?? null);

  const parsedNow = toTimestamp(now);
  const latestEventTime = useMemo(() => {
    let latest = 0;
    for (const event of events) {
      latest = Math.max(
        latest,
        toTimestamp(event.endTime) ?? toTimestamp(event.startTime) ?? 0,
      );
    }
    return latest;
  }, [events]);
  const referenceTime = parsedNow ?? (clockNow || latestEventTime);
  const liveEdgePadding = live ? resolvedWindowMs * 0.035 : 0;
  const windowEnd = referenceTime + liveEdgePadding;
  const windowStart = windowEnd - resolvedWindowMs;

  const normalizedEvents = useMemo(() => {
    const result: NormalizedEvent[] = [];
    for (const event of events) {
      const start = toTimestamp(event.startTime);
      if (start === undefined) continue;
      const parsedEnd = toTimestamp(event.endTime);
      const ongoing = parsedEnd === undefined;
      const end = Math.max(start, parsedEnd ?? referenceTime);
      if (
        visibleTypeSet.has(event.type) &&
        end >= windowStart &&
        start <= windowEnd
      ) {
        result.push({ event, start, end, ongoing });
      }
    }
    return result.sort((left, right) => left.start - right.start);
  }, [events, referenceTime, visibleTypeSet, windowEnd, windowStart]);

  const eventsByAgent = useMemo(() => {
    const grouped = new Map<string, NormalizedEvent[]>();
    for (const normalizedEvent of normalizedEvents) {
      const agentEvents = grouped.get(normalizedEvent.event.agentId) ?? [];
      agentEvents.push(normalizedEvent);
      grouped.set(normalizedEvent.event.agentId, agentEvents);
    }
    return grouped;
  }, [normalizedEvents]);

  const activeNormalizedEvent = useMemo(
    () =>
      normalizedEvents.find(({ event }) => event.id === activeEventId) ?? null,
    [activeEventId, normalizedEvents],
  );
  const activeAgent = activeNormalizedEvent
    ? agents.find(
        (agent) => agent.id === activeNormalizedEvent.event.agentId,
      )
    : undefined;

  const rulerTicks = useMemo(
    () =>
      Array.from({ length: TICK_COUNT + 1 }, (_, index) => {
        const position = (index / TICK_COUNT) * 100;
        const timestamp =
          windowStart + (resolvedWindowMs * index) / TICK_COUNT;
        return { position, timestamp };
      }),
    [resolvedWindowMs, windowStart],
  );

  const cursorPosition = clamp(
    ((referenceTime - windowStart) / resolvedWindowMs) * 100,
    0,
    100,
  );
  const investigationCursorPosition =
    resolvedCursorTime === null
      ? null
      : clamp(
          ((resolvedCursorTime - windowStart) / resolvedWindowMs) * 100,
          0,
          100,
        );
  const investigationCursorOutOfWindow =
    resolvedCursorTime !== null &&
    (resolvedCursorTime < windowStart || resolvedCursorTime > referenceTime);
  const ongoingCount = normalizedEvents.filter((event) => event.ongoing).length;

  const setWindow = (durationMs: number) => {
    if (timeWindowMs === undefined) setInternalWindowMs(durationMs);
    onTimeWindowChange?.(durationMs);
  };

  const toggleActivityType = (activityType: ExecutionActivityType) => {
    const nextTypes = visibleTypeSet.has(activityType)
      ? EXECUTION_ACTIVITY_TYPES.filter(
          (candidate) =>
            candidate !== activityType && visibleTypeSet.has(candidate),
        )
      : EXECUTION_ACTIVITY_TYPES.filter(
          (candidate) =>
            candidate === activityType || visibleTypeSet.has(candidate),
        );
    if (visibleActivityTypes === undefined) setInternalVisibleTypes(nextTypes);
    onVisibleActivityTypesChange?.(nextTypes);
  };

  const selectAgent = (agentId: string) => {
    if (selectedAgentId === undefined) setInternalSelectedAgent(agentId);
    onSelectedAgentChange?.(agentId);
  };

  const setInvestigationCursor = (time: number | null) => {
    const normalizedTime = time === null ? null : Math.round(time);
    if (normalizedTime === resolvedCursorTime) return;
    if (cursorTime === undefined) setInternalCursorTime(normalizedTime);
    onCursorTimeChange?.(normalizedTime);
  };

  const setCursorFromClientX = (element: HTMLElement, clientX: number) => {
    const bounds = element.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const ratio = clamp((clientX - bounds.left) / bounds.width, 0, 1);
    const sampledTime = windowStart + ratio * resolvedWindowMs;
    setInvestigationCursor(clamp(sampledTime, windowStart, referenceTime));
  };

  const handleCursorPointerDown = (
    pointerEvent: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (pointerEvent.button !== 0) return;
    if (
      (pointerEvent.target as HTMLElement).closest("[data-event-button]")
    ) {
      return;
    }
    pointerEvent.preventDefault();
    pointerEvent.currentTarget.focus({ preventScroll: true });
    pointerEvent.currentTarget.setPointerCapture(pointerEvent.pointerId);
    setCursorFromClientX(pointerEvent.currentTarget, pointerEvent.clientX);
  };

  const handleCursorPointerMove = (
    pointerEvent: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!pointerEvent.currentTarget.hasPointerCapture(pointerEvent.pointerId)) {
      return;
    }
    setCursorFromClientX(pointerEvent.currentTarget, pointerEvent.clientX);
  };

  const handleCursorPointerEnd = (
    pointerEvent: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!pointerEvent.currentTarget.hasPointerCapture(pointerEvent.pointerId)) {
      return;
    }
    setCursorFromClientX(pointerEvent.currentTarget, pointerEvent.clientX);
    pointerEvent.currentTarget.releasePointerCapture(pointerEvent.pointerId);
  };

  const handleCursorKeyDown = (
    keyboardEvent: ReactKeyboardEvent<HTMLElement>,
  ) => {
    if (keyboardEvent.key === "Escape" || keyboardEvent.key === "End") {
      keyboardEvent.preventDefault();
      setInvestigationCursor(null);
      return;
    }

    let direction = 0;
    if (keyboardEvent.key === "ArrowLeft") direction = -1;
    if (keyboardEvent.key === "ArrowRight") direction = 1;
    if (keyboardEvent.key === "PageUp") direction = -10;
    if (keyboardEvent.key === "PageDown") direction = 10;
    if (keyboardEvent.key === "Home") {
      keyboardEvent.preventDefault();
      setInvestigationCursor(windowStart);
      return;
    }
    if (direction === 0) return;

    keyboardEvent.preventDefault();
    const baseTime = resolvedCursorTime ?? referenceTime;
    const step = Math.max(1_000, Math.round(resolvedWindowMs / 120));
    setInvestigationCursor(
      clamp(baseTime + step * direction, windowStart, referenceTime),
    );
  };

  const handleAgentKeyDown = (
    keyboardEvent: ReactKeyboardEvent<HTMLButtonElement>,
    agentIndex: number,
  ) => {
    let destination: number | undefined;
    if (keyboardEvent.key === "ArrowDown") destination = agentIndex + 1;
    if (keyboardEvent.key === "ArrowUp") destination = agentIndex - 1;
    if (keyboardEvent.key === "Home") destination = 0;
    if (keyboardEvent.key === "End") destination = agents.length - 1;
    if (destination === undefined) return;

    keyboardEvent.preventDefault();
    const boundedDestination = clamp(destination, 0, agents.length - 1);
    const destinationAgent = agents[boundedDestination];
    if (destinationAgent) selectAgent(destinationAgent.id);
    focusAgentButton(
      keyboardEvent.currentTarget,
      boundedDestination,
      agents.length,
    );
  };

  const handleEventKeyDown = (
    keyboardEvent: ReactKeyboardEvent<HTMLButtonElement>,
    agentIndex: number,
  ) => {
    if (
      keyboardEvent.key === "ArrowUp" ||
      keyboardEvent.key === "ArrowDown"
    ) {
      keyboardEvent.preventDefault();
      const destination =
        agentIndex + (keyboardEvent.key === "ArrowDown" ? 1 : -1);
      const boundedDestination = clamp(destination, 0, agents.length - 1);
      const destinationAgent = agents[boundedDestination];
      if (destinationAgent) selectAgent(destinationAgent.id);
      focusAgentButton(
        keyboardEvent.currentTarget,
        boundedDestination,
        agents.length,
      );
      return;
    }

    if (
      keyboardEvent.key !== "ArrowLeft" &&
      keyboardEvent.key !== "ArrowRight"
    ) {
      return;
    }

    const row = keyboardEvent.currentTarget.closest<HTMLElement>(
      "[data-agent-row]",
    );
    const eventButtons = Array.from(
      row?.querySelectorAll<HTMLButtonElement>("[data-event-button]") ?? [],
    );
    const currentIndex = eventButtons.indexOf(keyboardEvent.currentTarget);
    const nextIndex = clamp(
      currentIndex + (keyboardEvent.key === "ArrowRight" ? 1 : -1),
      0,
      Math.max(0, eventButtons.length - 1),
    );
    if (eventButtons[nextIndex] && nextIndex !== currentIndex) {
      keyboardEvent.preventDefault();
      eventButtons[nextIndex].focus();
    }
  };

  const maxHeightStyle: CSSProperties = {
    maxHeight:
      typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight,
  };
  const virtualWindow = calculateTimelineVirtualWindow(
    agents.length,
    viewportMetrics.scrollTop,
    viewportMetrics.height,
  );
  const firstVisibleAgent = virtualWindow.first;
  const lastVisibleAgent = virtualWindow.last;
  const visibleAgents = agents.slice(firstVisibleAgent, lastVisibleAgent);
  const topVirtualSpace = virtualWindow.topSpace;
  const bottomVirtualSpace = virtualWindow.bottomSpace;

  return (
    <section
      className={joinClassNames(styles.timeline, className)}
      aria-label={ariaLabel}
    >
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <div className={styles.eyebrow}>{!showDetails && summaryDescription ? summaryDescription : "SOURCE: PRIME AGENT / RUN ACTIVITY"}</div>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>Execution timeline</h2>
            <span
              className={joinClassNames(
                styles.streamState,
                live && styles.streamStateLive,
              )}
              role="status"
              aria-label={live ? "Live telemetry stream" : "Historical telemetry"}
            >
              <span className={styles.streamDot} aria-hidden="true" />
              {live ? "LIVE" : "HISTORICAL"}
            </span>
          </div>
        </div>

        <div className={styles.summary} aria-label="Timeline summary">
          <span>
            <strong>{agents.length}</strong> agents
          </span>
          <span>
            <strong>{normalizedEvents.length}</strong> spans
          </span>
          <span>
            <strong>{ongoingCount}</strong> open
          </span>
        </div>

        {resolvedCursorTime !== null && (
          <button
            className={styles.cursorLiveButton}
            type="button"
            onClick={() => setInvestigationCursor(null)}
            title="Clear investigation cursor and return to the live edge"
          >
            <span className={styles.cursorLiveDot} aria-hidden="true" />
            <span>
              <b>CURSOR</b>
              {formatClock(resolvedCursorTime, 0, timeZone)}
            </span>
            <strong>CLEAR / LIVE</strong>
          </button>
        )}

        <div className={styles.windowControl}>
          {detailedEvents && <button type="button" className={styles.windowButton}
            aria-pressed={showDetails} aria-label="Show detailed timeline observations"
            title="Expand repeated state observations; individual tool calls remain visible in both views"
            onClick={() => setShowDetails((value) => !value)}>{showDetails ? "Detailed" : "Summary"}</button>}
          <span className={styles.controlLabel}>Window</span>
          <div className={styles.segmentedControl} role="group" aria-label="Time window">
            {timeWindowPresets.map((preset) => (
              <button
                className={joinClassNames(
                  styles.windowButton,
                  resolvedWindowMs === preset.durationMs &&
                    styles.windowButtonActive,
                )}
                type="button"
                key={`${preset.label}-${preset.durationMs}`}
                aria-pressed={resolvedWindowMs === preset.durationMs}
                onClick={() => setWindow(preset.durationMs)}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className={styles.filterBar}>
        <div className={styles.filterScroller} aria-label="Activity filters">
          {EXECUTION_ACTIVITY_TYPES.map((activityType) => {
            const visible = visibleTypeSet.has(activityType);
            return (
              <button
                key={activityType}
                type="button"
                className={joinClassNames(
                  styles.filterButton,
                  styles[`activity_${activityType}`],
                  visible && styles.filterButtonActive,
                )}
                aria-pressed={visible}
                onClick={() => toggleActivityType(activityType)}
              >
                <span className={styles.legendSwatch} aria-hidden="true" />
                {ACTIVITY_LABELS[activityType]}
              </button>
            );
          })}
        </div>
        <div className={styles.timeZoneLabel}>{timeZone.toUpperCase()}</div>
      </div>

      <div
        ref={viewportRef}
        className={styles.viewport}
        style={maxHeightStyle}
        data-timeline-viewport
        onScroll={(event) => {
          const element = event.currentTarget;
          setViewportMetrics((current) => {
            const scrollTop = element.scrollTop;
            const currentRow = Math.floor(current.scrollTop / TIMELINE_ROW_HEIGHT);
            const nextRow = Math.floor(scrollTop / TIMELINE_ROW_HEIGHT);
            return currentRow === nextRow && current.height === element.clientHeight
              ? current
              : { height: element.clientHeight, scrollTop };
          });
        }}
      >
        <div className={styles.timelineTable}>
          <div className={styles.rulerRow}>
            <div className={styles.rulerCorner} aria-hidden="true">
              <span>Agent</span>
              <span>State</span>
            </div>
            <div
              className={styles.rulerTrack}
              role="slider"
              tabIndex={0}
              aria-label="Investigation time cursor"
              aria-orientation="horizontal"
              aria-valuemin={Math.round(windowStart)}
              aria-valuemax={Math.round(referenceTime)}
              aria-valuenow={Math.round(resolvedCursorTime ?? referenceTime)}
              aria-valuetext={
                resolvedCursorTime === null
                  ? `Live edge, ${formatClock(referenceTime, 0, timeZone)}`
                  : `Historical cursor, ${formatClock(resolvedCursorTime, 0, timeZone)}`
              }
              title="Scrub to investigate · Arrow keys refine · End or Escape returns live"
              onKeyDown={handleCursorKeyDown}
              onPointerDown={handleCursorPointerDown}
              onPointerMove={handleCursorPointerMove}
              onPointerUp={handleCursorPointerEnd}
              onPointerCancel={(pointerEvent) => {
                if (
                  pointerEvent.currentTarget.hasPointerCapture(
                    pointerEvent.pointerId,
                  )
                ) {
                  pointerEvent.currentTarget.releasePointerCapture(
                    pointerEvent.pointerId,
                  );
                }
              }}
            >
              {rulerTicks.map((tick, index) => (
                <div
                  className={styles.rulerTick}
                  key={tick.timestamp}
                  style={{ left: `${tick.position}%` }}
                  aria-hidden="true"
                >
                  <span
                    className={joinClassNames(
                      styles.rulerLabel,
                      index === 0 && styles.rulerLabelStart,
                      index === rulerTicks.length - 1 && styles.rulerLabelEnd,
                    )}
                  >
                    {formatClock(tick.timestamp, resolvedWindowMs, timeZone)}
                  </span>
                </div>
              ))}
              <div
                className={joinClassNames(
                  styles.rulerCursor,
                  live && styles.rulerCursorLive,
                )}
                style={{ left: `${cursorPosition}%` }}
              >
                <span>{live ? "NOW" : "EDGE"}</span>
              </div>
              {resolvedCursorTime !== null &&
                investigationCursorPosition !== null && (
                  <div
                    className={joinClassNames(
                      styles.investigationCursor,
                      investigationCursorPosition > 72 &&
                        styles.investigationCursorEnd,
                      investigationCursorOutOfWindow &&
                        styles.investigationCursorOutOfWindow,
                    )}
                    style={{ left: `${investigationCursorPosition}%` }}
                    aria-hidden="true"
                  >
                    <span>
                      <b>CURSOR</b>
                      {formatClock(resolvedCursorTime, 0, timeZone)}
                    </span>
                  </div>
                )}
            </div>
          </div>

          <div className={styles.agentRows} role="list">
            {topVirtualSpace > 0 && (
              <div
                className={styles.virtualSpacer}
                style={{ height: `${topVirtualSpace}px` }}
                aria-hidden="true"
              />
            )}
            {visibleAgents.map((agent, visibleAgentIndex) => {
              const agentIndex = firstVisibleAgent + visibleAgentIndex;
              const agentEvents = eventsByAgent.get(agent.id) ?? [];
              const isSelected = resolvedSelectedAgent === agent.id;
              const hasSelection = resolvedSelectedAgent !== null;
              return (
                <div
                  className={joinClassNames(
                    styles.agentRow,
                    isSelected && styles.agentRowSelected,
                    hasSelection && !isSelected && styles.agentRowDeemphasized,
                  )}
                  key={agent.id}
                  data-agent-row
                  role="listitem"
                >
                  <button
                    type="button"
                    className={styles.agentIdentity}
                    data-agent-button={agentIndex}
                    aria-pressed={isSelected}
                    aria-label={`Select ${agent.name}${agent.role ? `, ${agent.role}` : ""}`}
                    onClick={() => selectAgent(agent.id)}
                    onKeyDown={(keyboardEvent) =>
                      handleAgentKeyDown(keyboardEvent, agentIndex)
                    }
                  >
                    <span className={styles.agentGlyph} aria-hidden="true">
                      {agent.shortLabel ??
                        agent.name
                          .split(/\s+/)
                          .slice(0, 2)
                          .map((part) => part[0])
                          .join("")
                          .toUpperCase()}
                    </span>
                    <span className={styles.agentText}>
                      <span className={styles.agentName}>{agent.name}</span>
                      <span className={styles.agentRole}>
                        {agent.role ?? agent.id}
                      </span>
                    </span>
                    <span
                      className={joinClassNames(
                        styles.agentStatus,
                        styles[`status_${agent.status ?? "idle"}`],
                      )}
                      title={agent.status ?? "idle"}
                      aria-label={`Status: ${agent.status ?? "idle"}`}
                    />
                  </button>

                  <div
                    className={styles.agentTrack}
                    aria-label={`${agent.name} activity, ${agentEvents.length} visible spans`}
                    onPointerDown={handleCursorPointerDown}
                    onPointerMove={handleCursorPointerMove}
                    onPointerUp={handleCursorPointerEnd}
                    onPointerCancel={(pointerEvent) => {
                      if (
                        pointerEvent.currentTarget.hasPointerCapture(
                          pointerEvent.pointerId,
                        )
                      ) {
                        pointerEvent.currentTarget.releasePointerCapture(
                          pointerEvent.pointerId,
                        );
                      }
                    }}
                  >
                    {rulerTicks.map((tick) => (
                      <span
                        className={styles.gridLine}
                        key={tick.timestamp}
                        style={{ left: `${tick.position}%` }}
                        aria-hidden="true"
                      />
                    ))}
                    <span
                      className={joinClassNames(
                        styles.cursorLine,
                        live && styles.cursorLineLive,
                      )}
                      style={{ left: `${cursorPosition}%` }}
                      aria-hidden="true"
                    />
                    {investigationCursorPosition !== null && (
                      <span
                        className={joinClassNames(
                          styles.investigationLine,
                          investigationCursorOutOfWindow &&
                            styles.investigationCursorOutOfWindow,
                        )}
                        style={{ left: `${investigationCursorPosition}%` }}
                        aria-hidden="true"
                      />
                    )}
                    {agentEvents.map((normalizedEvent) => {
                      const { event, start, end, ongoing } = normalizedEvent;
                      const clippedStart = clamp(start, windowStart, windowEnd);
                      const clippedEnd = clamp(end, windowStart, windowEnd);
                      const left =
                        ((clippedStart - windowStart) / resolvedWindowMs) * 100;
                      const width = Math.max(
                        0.16,
                        ((clippedEnd - clippedStart) / resolvedWindowMs) * 100,
                      );
                      const isActive = event.id === activeEventId;
                      const eventTitle = `${event.label} · ${ACTIVITY_LABELS[event.type]} · ${formatDuration(end - start)}${ongoing ? " · in progress" : ""}`;
                      return (
                        <button
                          key={event.id}
                          type="button"
                          className={joinClassNames(
                            styles.eventSpan,
                            styles[`activity_${event.type}`],
                            ongoing && styles.eventSpanOngoing,
                            isActive && styles.eventSpanActive,
                          )}
                          style={{ left: `${left}%`, width: `${width}%` }}
                          title={eventTitle}
                          aria-label={eventTitle}
                          aria-describedby={isActive ? inspectorId : undefined}
                          data-event-button
                          onPointerDown={(pointerEvent) =>
                            pointerEvent.stopPropagation()
                          }
                          onMouseEnter={() => setActiveEventId(event.id)}
                          onMouseLeave={(mouseEvent) => {
                            if (document.activeElement !== mouseEvent.currentTarget) {
                              setActiveEventId(null);
                            }
                          }}
                          onFocus={() => setActiveEventId(event.id)}
                          onBlur={() => setActiveEventId(null)}
                          onClick={() => {
                            setActiveEventId(event.id);
                            selectAgent(event.agentId);
                            setInvestigationCursor(start);
                            onEventActivate?.(event);
                          }}
                          onKeyDown={(keyboardEvent) =>
                            handleEventKeyDown(keyboardEvent, agentIndex)
                          }
                        >
                          <span className={styles.eventLabel}>{event.label}</span>
                          {ongoing && (
                            <span className={styles.openMarker} aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                    {agentEvents.length === 0 && (
                      <span className={styles.noActivity}>no visible spans</span>
                    )}
                  </div>
                </div>
              );
            })}
            {bottomVirtualSpace > 0 && (
              <div
                className={styles.virtualSpacer}
                style={{ height: `${bottomVirtualSpace}px` }}
                aria-hidden="true"
              />
            )}
          </div>

          {agents.length === 0 && (
            <div className={styles.emptyState}>{emptyMessage}</div>
          )}
        </div>
      </div>

      <footer className={styles.inspector} id={inspectorId} aria-live="polite">
        {activeNormalizedEvent ? (
          <>
            <div className={styles.inspectorPrimary}>
              <span
                className={joinClassNames(
                  styles.inspectorType,
                  styles[`activity_${activeNormalizedEvent.event.type}`],
                )}
              >
                <span className={styles.legendSwatch} aria-hidden="true" />
                {ACTIVITY_LABELS[activeNormalizedEvent.event.type]}
              </span>
              <strong>{activeNormalizedEvent.event.label}</strong>
              <span className={styles.inspectorAgent}>
                {activeAgent?.name ?? activeNormalizedEvent.event.agentId}
              </span>
            </div>
            <div className={styles.inspectorTiming}>
              <span>
                {formatClock(
                  activeNormalizedEvent.start,
                  0,
                  timeZone,
                )}
              </span>
              <span aria-hidden="true">→</span>
              <span>
                {activeNormalizedEvent.ongoing
                  ? "running"
                  : formatClock(activeNormalizedEvent.end, 0, timeZone)}
              </span>
              <strong>
                {formatDuration(
                  activeNormalizedEvent.end - activeNormalizedEvent.start,
                )}
              </strong>
            </div>
            {activeNormalizedEvent.event.description && (
              <p className={styles.inspectorDescription}>
                {activeNormalizedEvent.event.description}
              </p>
            )}
            {activeNormalizedEvent.event.attributes && (
              <dl className={styles.attributes}>
                {Object.entries(activeNormalizedEvent.event.attributes).map(
                  ([key, value]) =>
                    value !== undefined && (
                      <div key={key}>
                        <dt>{key}</dt>
                        <dd>{String(value)}</dd>
                      </div>
                    ),
                )}
              </dl>
            )}
          </>
        ) : (
          <div className={styles.inspectorHint}>
            <span>Span detail</span>
            Hover or focus a span to inspect it. Scrub the ruler or an empty track;
            use ruler arrow keys to refine the cursor and End or Escape for live.
          </div>
        )}
      </footer>
    </section>
  );
}

export default ExecutionTimeline;
