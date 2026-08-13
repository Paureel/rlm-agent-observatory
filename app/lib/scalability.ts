export const DENSE_TOPOLOGY_THRESHOLD = 450;
export const TIMELINE_ROW_HEIGHT = 42;
export const TIMELINE_RULER_HEIGHT = 32;
export const TIMELINE_VIRTUALIZE_AFTER = 80;
export const TIMELINE_OVERSCAN_ROWS = 8;

export interface VirtualWindow {
  first: number;
  last: number;
  topSpace: number;
  bottomSpace: number;
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function isDenseTopology(agentCount: number) {
  return agentCount > DENSE_TOPOLOGY_THRESHOLD;
}

export function calculateTimelineVirtualWindow(
  agentCount: number,
  scrollTop: number,
  viewportHeight: number,
): VirtualWindow {
  if (agentCount <= TIMELINE_VIRTUALIZE_AFTER) {
    return { first: 0, last: agentCount, topSpace: 0, bottomSpace: 0 };
  }
  const rowScrollTop = Math.max(0, scrollTop - TIMELINE_RULER_HEIGHT);
  const first = clamp(
    Math.floor(rowScrollTop / TIMELINE_ROW_HEIGHT) - TIMELINE_OVERSCAN_ROWS,
    0,
    agentCount,
  );
  const last = clamp(
    Math.ceil((rowScrollTop + viewportHeight) / TIMELINE_ROW_HEIGHT) +
      TIMELINE_OVERSCAN_ROWS,
    first,
    agentCount,
  );
  return {
    first,
    last,
    topSpace: first * TIMELINE_ROW_HEIGHT,
    bottomSpace: (agentCount - last) * TIMELINE_ROW_HEIGHT,
  };
}
