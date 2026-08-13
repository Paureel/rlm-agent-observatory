"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import styles from "./AgentTopology.module.css";
import { isDenseTopology } from "../lib/scalability";

export type AgentStatus =
  | "working"
  | "testing"
  | "waiting"
  | "blocked"
  | "complete"
  | "idle";

export type AgentNode = {
  id: string;
  parentId?: string | null;
  name: string;
  role?: string;
  status: AgentStatus;
  activity?: string;
  model?: string;
  tokens?: number;
  started?: string;
};

export type AgentTopologyProps = {
  agents: readonly AgentNode[];
  selectedId?: string | null;
  rootId?: string;
  onSelect?: (agentId: string) => void;
  className?: string;
  ariaLabel?: string;
};

type Point = {
  x: number;
  y: number;
};

type PlacedAgent = Point & {
  agent: AgentNode;
  angle: number;
  depth: number;
  labelVisible: boolean;
  parentId: string | null;
  radius: number;
};

type TopologyLayout = {
  byId: Map<string, PlacedAgent>;
  childrenById: Map<string, string[]>;
  horizontalScale: number;
  layers: number[];
  maxDepth: number;
  nodes: PlacedAgent[];
  parentById: Map<string, string | null>;
  root: AgentNode | null;
};

const STATUS_ORDER: AgentStatus[] = [
  "working",
  "testing",
  "waiting",
  "blocked",
  "complete",
  "idle",
];

const STATUS_LABEL: Record<AgentStatus, string> = {
  working: "Working",
  testing: "Testing",
  waiting: "Waiting",
  blocked: "Blocked",
  complete: "Complete",
  idle: "Idle",
};

const ZOOM_MIN = 0.025;
const ZOOM_MAX = 8;
const ZOOM_STEP = 0.15;
const WHEEL_ZOOM_SENSITIVITY = 0.0015;
const FALLBACK_VIEWPORT = { width: 960, height: 560 };
const CANVAS_STATUS_COLOR: Record<AgentStatus, string> = {
  working: "#2de2b4",
  testing: "#9c7cff",
  waiting: "#ffb454",
  blocked: "#ff6b6b",
  complete: "#d4ff37",
  idle: "#6c767c",
};

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

function polarPoint(
  centerX: number,
  centerY: number,
  radius: number,
  angle: number,
  horizontalScale = 1,
): Point {
  const stable = (value: number) => Math.round(value * 1000) / 1000;
  return {
    x: stable(centerX + Math.cos(angle) * radius * horizontalScale),
    y: stable(centerY + Math.sin(angle) * radius),
  };
}

function compactNumber(value: number) {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  }

  return String(value);
}

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);

  if (words.length > 1) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }

  return name.slice(0, 2).toUpperCase();
}

function shorten(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}\u2026` : value;
}

function statusClass(status: AgentStatus) {
  const classes: Record<AgentStatus, string> = {
    working: styles.statusWorking,
    testing: styles.statusTesting,
    waiting: styles.statusWaiting,
    blocked: styles.statusBlocked,
    complete: styles.statusComplete,
    idle: styles.statusIdle,
  };

  return classes[status] ?? styles.statusIdle;
}

function buildLayout(
  sourceAgents: readonly AgentNode[],
  preferredRootId: string | undefined,
  width: number,
  height: number,
): TopologyLayout {
  const seenIds = new Set<string>();
  const agents = sourceAgents.filter((agent) => {
    if (!agent.id || seenIds.has(agent.id)) return false;
    seenIds.add(agent.id);
    return true;
  });

  if (agents.length === 0) {
    return {
      byId: new Map(),
      childrenById: new Map(),
      horizontalScale: 1,
      layers: [],
      maxDepth: 0,
      nodes: [],
      parentById: new Map(),
      root: null,
    };
  }

  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const inferredRoot = agents.find(
    (agent) => !agent.parentId || !agentById.has(agent.parentId),
  );
  const root =
    (preferredRootId ? agentById.get(preferredRootId) : undefined) ??
    inferredRoot ??
    agents[0];
  const parentById = new Map<string, string | null>([[root.id, null]]);

  for (const agent of agents) {
    if (agent.id === root.id) continue;

    const requestedParent = agent.parentId;
    parentById.set(
      agent.id,
      requestedParent &&
        requestedParent !== agent.id &&
        agentById.has(requestedParent)
        ? requestedParent
        : root.id,
    );
  }

  // Resolve every parent chain once. This stays linear for very deep trees and
  // avoids both recursive stack growth and repeated ancestor walks.
  const resolvedParentChains = new Set<string>([root.id]);
  for (const agent of agents) {
    if (resolvedParentChains.has(agent.id)) continue;

    const trail: string[] = [];
    const trailSet = new Set<string>();
    let cursor = agent.id;

    while (!resolvedParentChains.has(cursor)) {
      if (trailSet.has(cursor)) {
        parentById.set(cursor, root.id);
        break;
      }
      trail.push(cursor);
      trailSet.add(cursor);
      const parentId = parentById.get(cursor);

      if (!parentId || parentId === cursor) {
        parentById.set(cursor, root.id);
        break;
      }
      cursor = parentId;
    }
    for (const id of trail) resolvedParentChains.add(id);
  }

  const childrenById = new Map<string, string[]>(
    agents.map((agent) => [agent.id, []]),
  );

  for (const agent of agents) {
    const parentId = parentById.get(agent.id);
    if (parentId) childrenById.get(parentId)?.push(agent.id);
  }

  const depthById = new Map<string, number>([[root.id, 0]]);
  const queue = [root.id];
  let queueIndex = 0;

  while (queueIndex < queue.length) {
    const parentId = queue[queueIndex];
    queueIndex += 1;
    if (!parentId) continue;

    const nextDepth = (depthById.get(parentId) ?? 0) + 1;
    for (const childId of childrenById.get(parentId) ?? []) {
      depthById.set(childId, nextDepth);
      queue.push(childId);
    }
  }

  const maxDepth = Math.max(...depthById.values());
  const weightById = new Map<string, number>();
  const deepestFirst = [...agents].sort(
    (left, right) =>
      (depthById.get(right.id) ?? 0) - (depthById.get(left.id) ?? 0),
  );
  for (const agent of deepestFirst) {
    let weight = 0;
    for (const childId of childrenById.get(agent.id) ?? []) {
      weight += weightById.get(childId) ?? 1;
    }
    weightById.set(agent.id, Math.max(1, weight));
  }

  const centerX = width / 2;
  const centerY = height / 2 - 2;
  const availableVerticalRadius = (height - 132) / 2;
  const availableHorizontalRadius = (width - 210) / 2;
  const denseLayout = isDenseTopology(agents.length);
  const fittedOuterRadius = clamp(availableVerticalRadius, 104, 286);
  const outerRadius = denseLayout
    ? clamp(
        Math.max(
          fittedOuterRadius,
          maxDepth * 14,
          Math.sqrt(agents.length) * 20,
        ),
        104,
        8_000,
      )
    : fittedOuterRadius;
  const horizontalScale = denseLayout
    ? 1
    : clamp(availableHorizontalRadius / outerRadius, 0.78, 3.35);
  const firstRadius =
    maxDepth <= 1
      ? outerRadius
      : denseLayout
        ? Math.max(14, Math.min(48, outerRadius / maxDepth))
        : Math.min(82, Math.max(60, outerRadius * 0.38));
  const radiusAtDepth = (depth: number) => {
    if (depth === 0) return 0;
    if (maxDepth <= 1) return outerRadius;
    return (
      firstRadius +
      ((outerRadius - firstRadius) * (depth - 1)) / (maxDepth - 1)
    );
  };

  const positions = new Map<string, { angle: number; radius: number }>([
    [root.id, { angle: 0, radius: 0 }],
  ]);

  const branchWeight = (agentId: string) => weightById.get(agentId) ?? 1;
  const placementStack: Array<{
    parentId: string;
    sectorEnd: number;
    sectorStart: number;
  }> = [];
  const placeChildren = (parentId: string, sectorStart: number, sectorEnd: number) => {
    const childIds = childrenById.get(parentId) ?? [];
    if (childIds.length === 0) return;

    const totalWeight = childIds.reduce(
      (total, childId) => total + branchWeight(childId),
      0,
    );
    let cursor = sectorStart;

    const childPlacements: Array<{
      childId: string;
      childEnd: number;
      childStart: number;
    }> = [];
    for (const childId of childIds) {
      const sectorSpan =
        ((sectorEnd - sectorStart) * branchWeight(childId)) / totalWeight;
      const gap = Math.min(0.038, sectorSpan * 0.075);
      const childStart = cursor + gap;
      const childEnd = cursor + sectorSpan - gap;
      const angle = (childStart + childEnd) / 2;
      const depth = depthById.get(childId) ?? 1;

      positions.set(childId, { angle, radius: radiusAtDepth(depth) });
      childPlacements.push({ childId, childEnd, childStart });
      cursor += sectorSpan;
    }
    for (let index = childPlacements.length - 1; index >= 0; index -= 1) {
      const child = childPlacements[index];
      placementStack.push({
        parentId: child.childId,
        sectorEnd: child.childEnd,
        sectorStart: child.childStart,
      });
    }
  };

  const rootChildren = childrenById.get(root.id) ?? [];
  const rootWeight = rootChildren.reduce(
    (total, childId) => total + branchWeight(childId),
    0,
  );
  const firstSector = rootChildren[0]
    ? (Math.PI * 2 * branchWeight(rootChildren[0])) / rootWeight
    : 0;
  const radialStart = -firstSector / 2;
  placeChildren(root.id, radialStart, radialStart + Math.PI * 2);
  while (placementStack.length > 0) {
    const placement = placementStack.pop();
    if (placement) {
      placeChildren(
        placement.parentId,
        placement.sectorStart,
        placement.sectorEnd,
      );
    }
  }

  const nodes: PlacedAgent[] = agents.map((agent) => {
    const depth = depthById.get(agent.id) ?? 0;
    const position = positions.get(agent.id) ?? { angle: 0, radius: 0 };
    const point = polarPoint(
      centerX,
      centerY,
      position.radius,
      position.angle,
      horizontalScale,
    );

    return {
      ...point,
      agent,
      angle: position.angle,
      depth,
      labelVisible: false,
      parentId: parentById.get(agent.id) ?? null,
      radius: position.radius,
    };
  });

  const nodesByDepth = new Map<number, PlacedAgent[]>();
  for (const node of nodes) {
    const layer = nodesByDepth.get(node.depth) ?? [];
    layer.push(node);
    nodesByDepth.set(node.depth, layer);
  }

  for (const [depth, layerNodes] of nodesByDepth) {
    if (depth === 0) {
      continue;
    }

    layerNodes.sort((a, b) => a.angle - b.angle);
    const circumference = Math.PI * 2 * radiusAtDepth(depth);
    const minimumArc = width < 700 ? 92 : 64;
    const capacity = Math.max(3, Math.floor(circumference / minimumArc));
    const stride =
      layerNodes.length <= capacity + 2
        ? 1
        : Math.ceil(layerNodes.length / capacity);

    layerNodes.forEach((node, index) => {
      node.labelVisible = !denseLayout && index % stride === 0;
    });
  }

  type LabelBounds = { bottom: number; left: number; right: number; top: number };
  const acceptedLabels: LabelBounds[] = [];
  const labelCandidates = denseLayout ? [] : nodes
    .filter((node) => node.depth > 0 && node.labelVisible)
    .sort((a, b) => a.depth - b.depth || a.angle - b.angle);

  const overlaps = (a: LabelBounds, b: LabelBounds, gap = 0) =>
    a.left < b.right + gap &&
    a.right > b.left - gap &&
    a.top < b.bottom + gap &&
    a.bottom > b.top - gap;

  for (const node of labelCandidates) {
    const placement = labelPlacement(node.angle, node.depth);
    const labelWidth = Math.min(node.agent.name.length, 19) * 6.2 + 6;
    const labelX = node.x + placement.x;
    const labelY = node.y + placement.y;
    const left =
      placement.anchor === "start"
        ? labelX
        : placement.anchor === "end"
          ? labelX - labelWidth
          : labelX - labelWidth / 2;
    const bounds = {
      bottom: labelY + 20,
      left,
      right: left + labelWidth,
      top: labelY - 12,
    };
    const touchesNode = nodes.some((other) => {
      if (other.agent.id === node.agent.id) return false;
      const clearance = other.depth === 0 ? 31 : 15;
      const nearestX = clamp(other.x, bounds.left, bounds.right);
      const nearestY = clamp(other.y, bounds.top, bounds.bottom);
      return Math.hypot(other.x - nearestX, other.y - nearestY) < clearance;
    });
    const touchesLabel = acceptedLabels.some((accepted) =>
      overlaps(bounds, accepted, 1),
    );
    const outsideStage =
      bounds.left < 8 ||
      bounds.right > width - 8 ||
      bounds.top < 36 ||
      bounds.bottom > height - 8;

    if (touchesNode || touchesLabel || outsideStage) {
      node.labelVisible = false;
    } else {
      acceptedLabels.push(bounds);
    }
  }

  return {
    byId: new Map(nodes.map((node) => [node.agent.id, node])),
    childrenById,
    horizontalScale,
    layers: Array.from({ length: maxDepth }, (_, index) =>
      radiusAtDepth(index + 1),
    ),
    maxDepth,
    nodes,
    parentById,
    root,
  };
}

function edgePath(
  source: PlacedAgent,
  target: PlacedAgent,
  centerX: number,
  centerY: number,
  horizontalScale: number,
) {
  const middleRadius = (source.radius + target.radius) / 2;
  const sourceAngle = source.depth === 0 ? target.angle : source.angle;
  const sourceControl = polarPoint(
    centerX,
    centerY,
    middleRadius,
    sourceAngle,
    horizontalScale,
  );
  const targetControl = polarPoint(
    centerX,
    centerY,
    middleRadius,
    target.angle,
    horizontalScale,
  );

  return [
    `M ${source.x.toFixed(2)} ${source.y.toFixed(2)}`,
    `C ${sourceControl.x.toFixed(2)} ${sourceControl.y.toFixed(2)}`,
    `${targetControl.x.toFixed(2)} ${targetControl.y.toFixed(2)}`,
    `${target.x.toFixed(2)} ${target.y.toFixed(2)}`,
  ].join(" ");
}

function labelPlacement(angle: number, depth: number) {
  const alternatingSide = depth % 2 === 0 ? -1 : 1;
  const normalX = -Math.sin(angle) * alternatingSide;
  const normalY = Math.cos(angle) * alternatingSide;

  if (Math.abs(normalX) > 0.55) {
    return {
      anchor: normalX > 0 ? ("start" as const) : ("end" as const),
      x: normalX > 0 ? 24 : -24,
      y: -4,
    };
  }

  return {
    anchor: "middle" as const,
    x: 0,
    y: normalY > 0 ? 29 : -40,
  };
}

function StatusGlyph({ status }: { status: AgentStatus }) {
  if (status === "complete") {
    return <path d="m-2.8 0 1.8 1.9 3.9-4" />;
  }

  if (status === "blocked") {
    return <path d="m-2.2-2.2 4.4 4.4m0-4.4-4.4 4.4" />;
  }

  if (status === "waiting") {
    return <path d="M-1.8-2.5v5m3.6-5v5" />;
  }

  if (status === "testing") {
    return <path d="M0-3v6M-3 0h6" />;
  }

  if (status === "idle") {
    return <path d="M-2.7 0h5.4" />;
  }

  return <circle r="1.8" />;
}

export function AgentTopology({
  agents,
  selectedId,
  rootId,
  onSelect,
  className,
  ariaLabel = "Live agent topology",
}: AgentTopologyProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const denseCanvasRef = useRef<HTMLCanvasElement>(null);
  const nodeRefs = useRef(new Map<string, SVGGElement>());
  const [viewport, setViewport] = useState(FALLBACK_VIEWPORT);
  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    null,
  );
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panGestureRef = useRef<{
    moved: boolean;
    pointerId: number;
    startPan: Point;
    startPointer: Point;
  } | null>(null);
  const denseFitInitializedRef = useRef(false);
  const accessibleId = useId().replace(/:/g, "");

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const nextWidth = Math.max(280, Math.round(entry.contentRect.width));
      const nextHeight = Math.max(360, Math.round(entry.contentRect.height));

      setViewport((current) =>
        current.width === nextWidth && current.height === nextHeight
          ? current
          : { width: nextWidth, height: nextHeight },
      );
    });

    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(
    () =>
      buildLayout(
        agents,
        rootId,
        viewport.width,
        viewport.height,
      ),
    [agents, rootId, viewport.height, viewport.width],
  );
  const effectiveSelectedId =
    selectedId !== undefined
      ? selectedId
      : internalSelectedId ?? layout.root?.id ?? null;
  const useDenseCanvas = isDenseTopology(layout.nodes.length);
  const detailId = focusedId ?? hoveredId;
  const detailNode = detailId ? layout.byId.get(detailId) : undefined;
  const presentStatuses = STATUS_ORDER.filter((status) =>
    layout.nodes.some((node) => node.agent.status === status),
  );

  const highlightedPath = useMemo(() => {
    const path = new Set<string>();
    let cursor = detailId ?? effectiveSelectedId;

    while (cursor) {
      if (path.has(cursor)) break;
      path.add(cursor);
      cursor = layout.parentById.get(cursor) ?? null;
    }

    return path;
  }, [detailId, effectiveSelectedId, layout.parentById]);

  const selectAgent = (agentId: string) => {
    setInternalSelectedId(agentId);
    onSelect?.(agentId);
  };

  const focusRelativeNode = (agentId: string, direction: "parent" | "child") => {
    const targetId =
      direction === "parent"
        ? layout.parentById.get(agentId)
        : layout.childrenById.get(agentId)?.[0];

    if (targetId) nodeRefs.current.get(targetId)?.focus();
  };

  const handleNodeKeyDown = (
    event: KeyboardEvent<SVGGElement>,
    agentId: string,
  ) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectAgent(agentId);
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusRelativeNode(agentId, "parent");
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      focusRelativeNode(agentId, "child");
    }
  };

  const layoutRoot = layout.root ? layout.byId.get(layout.root.id) : undefined;
  const rootX = layoutRoot?.x ?? viewport.width / 2;
  const rootY = layoutRoot?.y ?? viewport.height / 2;
  const layoutOuterRadius = layout.layers.at(-1) ?? 0;
  const fitZoom = layoutOuterRadius > 0
    ? clamp(
        Math.min(
          (viewport.width - 72) /
            (layoutOuterRadius * layout.horizontalScale * 2),
          (viewport.height - 84) / (layoutOuterRadius * 2),
          1,
        ),
        ZOOM_MIN,
        1,
      )
    : 1;
  const minimumZoom = useDenseCanvas
    ? Math.max(ZOOM_MIN, fitZoom * 0.5)
    : 0.65;
  const maximumZoom = useDenseCanvas ? ZOOM_MAX : 2.4;
  const worldTransform = `translate(${rootX + pan.x} ${rootY + pan.y}) scale(${zoom}) translate(${-rootX} ${-rootY})`;

  const resetView = () => {
    setZoom(useDenseCanvas ? fitZoom : 1);
    setPan({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (!useDenseCanvas) {
      denseFitInitializedRef.current = false;
      return;
    }
    if (denseFitInitializedRef.current) return;
    denseFitInitializedRef.current = true;
    setZoom(fitZoom);
    setPan({ x: 0, y: 0 });
  }, [fitZoom, useDenseCanvas]);

  const handleWheel = (event: ReactWheelEvent<Element>) => {
    event.preventDefault();

    const bounds = event.currentTarget.getBoundingClientRect();
    const pointer = {
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    };
    const nextZoom = clamp(
      Number(
        (zoom * Math.exp(-event.deltaY * WHEEL_ZOOM_SENSITIVITY)).toFixed(3),
      ),
      minimumZoom,
      maximumZoom,
    );

    if (nextZoom === zoom) return;

    const worldX = (pointer.x - rootX - pan.x) / zoom;
    const worldY = (pointer.y - rootY - pan.y) / zoom;
    setPan({
      x: pointer.x - rootX - worldX * nextZoom,
      y: pointer.y - rootY - worldY * nextZoom,
    });
    setZoom(nextZoom);
  };

  const handlePanStart = (event: ReactPointerEvent<Element>) => {
    if (event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest("[data-agent-node]")) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    panGestureRef.current = {
      moved: false,
      pointerId: event.pointerId,
      startPan: pan,
      startPointer: { x: event.clientX, y: event.clientY },
    };
    setIsPanning(true);
  };

  const pointerNode = (element: Element, clientX: number, clientY: number) => {
    const bounds = element.getBoundingClientRect();
    const screenX = clientX - bounds.left;
    const screenY = clientY - bounds.top;
    const worldX = rootX + (screenX - rootX - pan.x) / zoom;
    const worldY = rootY + (screenY - rootY - pan.y) / zoom;
    let nearest: PlacedAgent | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const node of layout.nodes) {
      const distance = Math.hypot(node.x - worldX, node.y - worldY);
      const hitRadius = node.depth === 0 ? 24 : Math.max(7 / zoom, 3.5);
      if (distance <= hitRadius && distance < nearestDistance) {
        nearest = node;
        nearestDistance = distance;
      }
    }
    return nearest;
  };

  const handlePanMove = (event: ReactPointerEvent<Element>) => {
    const gesture = panGestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      if (useDenseCanvas) {
        setHoveredId(pointerNode(event.currentTarget, event.clientX, event.clientY)?.agent.id ?? null);
      }
      return;
    }

    if (
      Math.abs(event.clientX - gesture.startPointer.x) > 2 ||
      Math.abs(event.clientY - gesture.startPointer.y) > 2
    ) {
      gesture.moved = true;
    }

    setPan({
      x: gesture.startPan.x + event.clientX - gesture.startPointer.x,
      y: gesture.startPan.y + event.clientY - gesture.startPointer.y,
    });
  };

  const handlePanEnd = (event: ReactPointerEvent<Element>) => {
    const gesture = panGestureRef.current;
    if (gesture?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (useDenseCanvas && !gesture.moved) {
      const node = pointerNode(event.currentTarget, event.clientX, event.clientY);
      if (node) selectAgent(node.agent.id);
    }
    panGestureRef.current = null;
    setIsPanning(false);
  };

  const handleDenseKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const selected = effectiveSelectedId ?? layout.root?.id;
    if (!selected) return;
    let target: string | null | undefined;
    if (event.key === "ArrowLeft") target = layout.parentById.get(selected);
    if (event.key === "ArrowRight") target = layout.childrenById.get(selected)?.[0];
    if (event.key === "Home") target = layout.root?.id;
    if (target) {
      event.preventDefault();
      selectAgent(target);
      setFocusedId(target);
    }
  };

  useEffect(() => {
    if (!useDenseCanvas) return;
    const canvas = denseCanvasRef.current;
    if (!canvas) return;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(viewport.width * pixelRatio));
    const height = Math.max(1, Math.round(viewport.height * pixelRatio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) return;

    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, viewport.width, viewport.height);
    context.save();
    context.translate(rootX + pan.x, rootY + pan.y);
    context.scale(zoom, zoom);
    context.translate(-rootX, -rootY);

    const outerRadius = layout.layers.at(-1) ?? 0;
    context.lineWidth = 1 / zoom;
    context.strokeStyle = "rgba(255,255,255,0.035)";
    for (let index = 0; index < 12; index += 1) {
      const angle = (index / 12) * Math.PI * 2;
      const point = polarPoint(rootX, rootY, outerRadius, angle, layout.horizontalScale);
      context.beginPath();
      context.moveTo(rootX, rootY);
      context.lineTo(point.x, point.y);
      context.stroke();
    }

    const ringBudget = Math.max(8, Math.floor(viewport.height / 22));
    const ringStride = Math.max(1, Math.ceil(layout.layers.length / ringBudget));
    for (let index = 0; index < layout.layers.length; index += 1) {
      if (index % ringStride !== 0 && index !== layout.layers.length - 1) continue;
      const radius = layout.layers[index];
      context.beginPath();
      context.setLineDash([4 / zoom, 7 / zoom]);
      context.strokeStyle = index % 2 === 0
        ? "rgba(64,201,255,0.5)"
        : "rgba(212,255,55,0.45)";
      context.ellipse(
        rootX,
        rootY,
        radius * layout.horizontalScale,
        radius,
        0,
        0,
        Math.PI * 2,
      );
      context.stroke();
      context.setLineDash([]);
      context.fillStyle = "#d9e5e7";
      context.font = `${Math.max(7 / zoom, 4)}px ui-monospace, monospace`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(`L${index + 1}`, rootX + 14 / zoom, rootY - radius + 14 / zoom);
    }

    for (const node of layout.nodes) {
      if (!node.parentId) continue;
      const parent = layout.byId.get(node.parentId);
      if (!parent) continue;
      const middleRadius = (parent.radius + node.radius) / 2;
      const sourceAngle = parent.depth === 0 ? node.angle : parent.angle;
      const sourceControl = polarPoint(rootX, rootY, middleRadius, sourceAngle, layout.horizontalScale);
      const targetControl = polarPoint(rootX, rootY, middleRadius, node.angle, layout.horizontalScale);
      const isPath = highlightedPath.has(node.agent.id) && highlightedPath.has(parent.agent.id);
      const isLive = node.agent.status === "working" || node.agent.status === "testing";
      context.beginPath();
      context.moveTo(parent.x, parent.y);
      context.bezierCurveTo(
        sourceControl.x,
        sourceControl.y,
        targetControl.x,
        targetControl.y,
        node.x,
        node.y,
      );
      context.strokeStyle = isPath ? "#d4ff37" : isLive ? "#2de2b4" : "#344149";
      context.globalAlpha = isPath ? 1 : isLive ? 0.72 : 0.48;
      context.lineWidth = (isPath ? 1.8 : 0.8) / zoom;
      context.stroke();
    }
    context.globalAlpha = 1;

    const baseRadius = clamp(5 - Math.log10(Math.max(10, layout.nodes.length)), 1.4, 3.2);
    for (const node of layout.nodes) {
      const isRoot = node.agent.id === layout.root?.id;
      const isSelected = node.agent.id === effectiveSelectedId;
      const isDetailed = node.agent.id === detailId;
      const inverseOverviewZoom = 1 / Math.min(1, zoom);
      const radius = (isRoot ? 18 : isSelected || isDetailed ? 6 : baseRadius) * inverseOverviewZoom;
      context.beginPath();
      context.arc(node.x, node.y, radius, 0, Math.PI * 2);
      context.fillStyle = isRoot ? "#0b1114" : CANVAS_STATUS_COLOR[node.agent.status];
      context.globalAlpha = isRoot ? 1 : node.agent.status === "idle" ? 0.62 : 0.9;
      context.fill();
      context.strokeStyle = isSelected ? "#d4ff37" : CANVAS_STATUS_COLOR[node.agent.status];
      context.lineWidth = (isSelected ? 2 : isRoot ? 1.8 : 0.7) / zoom;
      context.stroke();
      if (isRoot || isSelected || isDetailed) {
        context.globalAlpha = 1;
        context.fillStyle = isRoot ? "#d4ff37" : "#e4eaec";
        context.font = `${(isRoot ? 10 : 9) / zoom}px ui-monospace, monospace`;
        context.textAlign = "center";
        context.textBaseline = "bottom";
        context.fillText(
          isRoot ? "ROOT" : shorten(node.agent.name, 28),
          node.x,
          node.y - radius - 5 / zoom,
        );
      }
    }
    context.globalAlpha = 1;
    context.restore();
  }, [
    detailId,
    effectiveSelectedId,
    highlightedPath,
    layout,
    pan.x,
    pan.y,
    rootX,
    rootY,
    useDenseCanvas,
    viewport.height,
    viewport.width,
    zoom,
  ]);

  const tooltipPosition = detailNode
    ? (() => {
        const screenX = rootX + pan.x + (detailNode.x - rootX) * zoom;
        const screenY = rootY + pan.y + (detailNode.y - rootY) * zoom;
        const popoverWidth = Math.min(276, viewport.width - 24);
        const desiredLeft =
          screenX > viewport.width * 0.62
            ? screenX - popoverWidth - 22
            : screenX + 22;

        return {
          left: clamp(desiredLeft, 12, viewport.width - popoverWidth - 12),
          top: clamp(screenY - 38, 58, viewport.height - 112),
          width: popoverWidth,
        };
      })()
    : null;

  const visibleAgentIds = new Set(layout.nodes.map((node) => node.agent.id));
  const describedBy = `${accessibleId}-instructions`;

  return (
    <section
      className={`${styles.topology}${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
    >
      <p className={styles.srOnly} id={describedBy}>
        Tab between agents. Press Enter or Space to select. Use Left Arrow for
        the parent agent and Right Arrow for the first subagent. Drag the empty
        canvas to pan, use the mouse wheel to zoom, and double-click to reset
        the view.
      </p>

      <div className={styles.stage} ref={stageRef}>
        <div className={styles.legend} aria-label="Agent state legend">
          {presentStatuses.map((status) => (
            <span key={status} className={statusClass(status)}>
              <i />
              {STATUS_LABEL[status]}
            </span>
          ))}
        </div>

        <div className={styles.zoomControls} aria-label="Topology zoom controls">
          <button
            type="button"
            onClick={() =>
              setZoom((value) =>
                clamp(
                  Number((value - ZOOM_STEP).toFixed(3)),
                  minimumZoom,
                  maximumZoom,
                ),
              )
            }
            disabled={zoom <= minimumZoom}
            aria-label="Zoom out"
          >
            &minus;
          </button>
          <button
            type="button"
            className={styles.fitButton}
            onClick={resetView}
            aria-label="Fit topology to view"
          >
            FIT
          </button>
          <button
            type="button"
            onClick={() =>
              setZoom((value) =>
                clamp(
                  Number((value + ZOOM_STEP).toFixed(3)),
                  minimumZoom,
                  maximumZoom,
                ),
              )
            }
            disabled={zoom >= maximumZoom}
            aria-label="Zoom in"
          >
            +
          </button>
          <output aria-label={`Zoom ${Math.round(zoom * 100)} percent`}>
            {Math.round(zoom * 100)}%
          </output>
        </div>

        {layout.root ? (
          useDenseCanvas ? (
          <canvas
            ref={denseCanvasRef}
            className={`${styles.canvas}${isPanning ? ` ${styles.canvasPanning}` : ""}`}
            role="button"
            tabIndex={0}
            aria-pressed={effectiveSelectedId !== null}
            aria-label={`${ariaLabel}: ${layout.nodes.length} agents across ${layout.maxDepth} subagent layers. High-density canvas mode.`}
            aria-describedby={describedBy}
            onWheel={handleWheel}
            onPointerDown={handlePanStart}
            onPointerMove={handlePanMove}
            onPointerUp={handlePanEnd}
            onPointerCancel={handlePanEnd}
            onPointerLeave={() => {
              if (!isPanning) setHoveredId(null);
            }}
            onFocus={() => setFocusedId(effectiveSelectedId)}
            onBlur={() => setFocusedId(null)}
            onKeyDown={handleDenseKeyDown}
            onDoubleClick={resetView}
          >
            Interactive agent topology. Select agents with the pointer or use
            Left Arrow, Right Arrow, and Home from the keyboard.
          </canvas>
          ) : (
          <svg
            className={`${styles.canvas}${isPanning ? ` ${styles.canvasPanning}` : ""}`}
            viewBox={`0 0 ${viewport.width} ${viewport.height}`}
            role="group"
            aria-label={`${ariaLabel}: ${layout.nodes.length} agents across ${layout.maxDepth} subagent layers`}
            aria-describedby={describedBy}
            onWheel={handleWheel}
            onPointerDown={handlePanStart}
            onPointerMove={handlePanMove}
            onPointerUp={handlePanEnd}
            onPointerCancel={handlePanEnd}
            onDoubleClick={resetView}
          >
            <g className={styles.world} transform={worldTransform}>
            <g aria-hidden="true" className={styles.grid}>
              {Array.from({ length: 12 }, (_, index) => {
                const angle = (index / 12) * Math.PI * 2;
                const outerRadius = layout.layers.at(-1) ?? 0;
                const point = polarPoint(
                  rootX,
                  rootY,
                  outerRadius,
                  angle,
                  layout.horizontalScale,
                );
                return (
                  <line
                    key={index}
                    x1={rootX}
                    y1={rootY}
                    x2={point.x}
                    y2={point.y}
                  />
                );
              })}
              {layout.layers.map((radius, index) => (
                <g key={radius}>
                  <ellipse
                    cx={rootX}
                    cy={rootY}
                    rx={radius * layout.horizontalScale}
                    ry={radius}
                  />
                  <circle
                    className={styles.layerBadge}
                    cx={rootX + 14}
                    cy={rootY - radius + 14}
                    r={11}
                  />
                  <text
                    className={styles.layerLabel}
                    x={rootX + 14}
                    y={rootY - radius + 14}
                    textAnchor="middle"
                    dominantBaseline="middle"
                  >
                    L{index + 1}
                  </text>
                </g>
              ))}
            </g>

            <g className={styles.graph}>
              <g className={styles.edges} aria-hidden="true">
                {layout.nodes.map((node) => {
                  if (!node.parentId) return null;
                  const parent = layout.byId.get(node.parentId);
                  if (!parent) return null;
                  const isPathEdge =
                    highlightedPath.has(node.agent.id) &&
                    highlightedPath.has(parent.agent.id);
                  const isLiveEdge =
                    node.agent.status === "working" ||
                    node.agent.status === "testing";

                  return (
                    <path
                      key={`${node.parentId}-${node.agent.id}`}
                      d={edgePath(
                        parent,
                        node,
                        rootX,
                        rootY,
                        layout.horizontalScale,
                      )}
                      className={`${styles.edge}${
                        isLiveEdge ? ` ${styles.liveEdge}` : ""
                      }${isPathEdge ? ` ${styles.pathEdge}` : ""}`}
                    />
                  );
                })}
              </g>

              <g className={styles.nodes}>
                {layout.nodes.map((node) => {
                  const { agent } = node;
                  const isRoot = agent.id === layout.root?.id;
                  const isSelected = agent.id === effectiveSelectedId;
                  const isDetailed = agent.id === detailId;
                  const showLabel =
                    isRoot ||
                    (!isDetailed && (node.labelVisible || isSelected));
                  const label = labelPlacement(node.angle, node.depth);
                  const children = layout.childrenById.get(agent.id) ?? [];
                  const parentExists =
                    !node.parentId || visibleAgentIds.has(node.parentId);
                  const accessibleLabel = [
                    agent.name,
                    isRoot ? "root agent" : `layer ${node.depth}`,
                    STATUS_LABEL[agent.status],
                    agent.role,
                    agent.activity,
                    `${children.length} direct subagent${children.length === 1 ? "" : "s"}`,
                  ]
                    .filter(Boolean)
                    .join(", ");

                  return (
                    <g
                      key={agent.id}
                      ref={(element) => {
                        if (element) nodeRefs.current.set(agent.id, element);
                        else nodeRefs.current.delete(agent.id);
                      }}
                      transform={`translate(${node.x} ${node.y})`}
                      className={`${styles.node} ${statusClass(agent.status)}${
                        isRoot ? ` ${styles.rootNode}` : ""
                      }${isSelected ? ` ${styles.selectedNode}` : ""}${
                        !parentExists ? ` ${styles.orphanNode}` : ""
                      }`}
                      role="button"
                      tabIndex={0}
                      aria-label={accessibleLabel}
                      aria-pressed={isSelected}
                      onClick={() => selectAgent(agent.id)}
                      onKeyDown={(event) => handleNodeKeyDown(event, agent.id)}
                      onPointerEnter={() => setHoveredId(agent.id)}
                      onPointerLeave={() =>
                        setHoveredId((current) =>
                          current === agent.id ? null : current,
                        )
                      }
                      onFocus={() => setFocusedId(agent.id)}
                      onBlur={() =>
                        setFocusedId((current) =>
                          current === agent.id ? null : current,
                        )
                      }
                      data-agent-node=""
                    >
                      <title>{accessibleLabel}</title>
                      <circle
                        className={styles.selectionHalo}
                        r={isRoot ? 43 : 27}
                      />
                      {isRoot && <circle className={styles.rootOrbit} r="37" />}
                      <circle
                        className={styles.nodeRing}
                        r={isRoot ? 30 : 16}
                      />
                      <circle
                        className={styles.nodeCore}
                        r={isRoot ? 23 : 11.5}
                      />
                      <text className={styles.nodeInitials} aria-hidden="true">
                        {isRoot ? "P" : initials(agent.name)}
                      </text>
                      {isRoot && (
                        <text
                          className={styles.rootCaption}
                          y="11"
                          aria-hidden="true"
                        >
                          ROOT
                        </text>
                      )}
                      <g
                        className={styles.statusBadge}
                        transform={`translate(${isRoot ? 24 : 13} ${
                          isRoot ? -24 : -13
                        })`}
                        aria-hidden="true"
                      >
                        <circle r={isRoot ? 6.5 : 5.5} />
                        <g className={styles.statusGlyph}>
                          <StatusGlyph status={agent.status} />
                        </g>
                      </g>

                      {showLabel && !isRoot && (
                        <text
                          className={styles.nodeLabel}
                          x={label.x}
                          y={label.y}
                          textAnchor={label.anchor}
                          aria-hidden="true"
                        >
                          <tspan className={styles.nodeName}>
                            {shorten(agent.name, 19)}
                          </tspan>
                          <tspan
                            className={styles.nodeMeta}
                            x={label.x}
                            dy="14"
                          >
                            {`L${node.depth} \u00b7 ${STATUS_LABEL[agent.status]}`}
                          </tspan>
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            </g>
            </g>
          </svg>
          )
        ) : (
          <div className={styles.emptyState} role="status">
            <span>NO ACTIVE AGENTS</span>
            <p>Topology will populate when the run reports its first agent.</p>
          </div>
        )}

        {detailNode && tooltipPosition && (
          <aside
            className={`${styles.agentPopover} ${statusClass(
              detailNode.agent.status,
            )}`}
            style={tooltipPosition}
            aria-live="polite"
            aria-label={`Details for ${detailNode.agent.name}`}
          >
            <div className={styles.popoverHeader}>
              <span className={styles.popoverStatus}>
                <i /> {STATUS_LABEL[detailNode.agent.status]}
              </span>
              <span>L{detailNode.depth}</span>
            </div>
            <strong>{detailNode.agent.name}</strong>
            <small>{detailNode.agent.role ?? "Agent worker"}</small>
            {detailNode.agent.activity && <p>{detailNode.agent.activity}</p>}
            {(detailNode.agent.model ||
              detailNode.agent.tokens !== undefined ||
              detailNode.agent.started) && (
              <div className={styles.popoverMetrics}>
                {detailNode.agent.model && <span>{detailNode.agent.model}</span>}
                {detailNode.agent.tokens !== undefined && (
                  <span>{compactNumber(detailNode.agent.tokens)} tok</span>
                )}
                {detailNode.agent.started && <span>{detailNode.agent.started}</span>}
              </div>
            )}
          </aside>
        )}
      </div>
    </section>
  );
}

export default AgentTopology;
