import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from "react";
import type { AgentBlueprint, AgentBlueprintNode } from "../types";
import { layoutTree, TREE_COLUMN_STRIDE, TREE_NODE_SIZE, type PlacedNode, type TreeLayout } from "../lib/tree-layout";

interface TreeCanvasProps {
  blueprint: AgentBlueprint;
  selectedId: string;
  selectedNode: AgentBlueprintNode | null;
  topologyRevision: number;
  onSelect: (id: string) => void;
}

interface Camera { centerX: number; centerY: number; zoom: number }
interface HitRegion { id: string; left: number; top: number; right: number; bottom: number }
interface Size { width: number; height: number }
interface NodePosition { x: number; y: number }
type PositionOverrides = Record<string, NodePosition>;
type PointerGesture =
  | { mode: "pan"; id: number; x: number; y: number; camera: Camera; moved: boolean }
  | { mode: "node"; id: number; nodeId: string; x: number; y: number; position: NodePosition; zoom: number; moved: boolean };

const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));
const MIN_ZOOM = 0.001;
const MAX_ZOOM = 2.2;
const MAX_DETAILED_NODES = 6_000;
const POSITION_STORAGE_KEY = "rlm-agent-blueprint-layout@1";

function loadPositionOverrides(): PositionOverrides {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(POSITION_STORAGE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object") return {};
    const positions: PositionOverrides = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const position = value as Partial<NodePosition>;
      if (Number.isFinite(position.x) && Number.isFinite(position.y)) positions[id] = { x: Number(position.x), y: Number(position.y) };
    }
    return positions;
  } catch {
    return {};
  }
}

function lowerBound(nodes: readonly PlacedNode[], value: number) {
  let low = 0;
  let high = nodes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (nodes[middle].y < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

function visibleNodes(layout: TreeLayout, camera: Camera, size: Size) {
  const halfWidth = size.width / camera.zoom / 2;
  const halfHeight = size.height / camera.zoom / 2;
  const left = camera.centerX - halfWidth - TREE_NODE_SIZE.width;
  const right = camera.centerX + halfWidth;
  const top = camera.centerY - halfHeight - TREE_NODE_SIZE.height;
  const bottom = camera.centerY + halfHeight;
  const minDepth = Math.max(0, Math.floor((left - 72) / TREE_COLUMN_STRIDE));
  const maxDepth = Math.min(layout.depthCount - 1, Math.ceil((right - 72) / TREE_COLUMN_STRIDE));
  const visible: PlacedNode[] = [];
  for (let depth = minDepth; depth <= maxDepth; depth += 1) {
    const column = layout.columns.get(depth);
    if (!column?.length) continue;
    let index = Math.max(0, lowerBound(column, top) - 1);
    while (index < column.length && column[index].y <= bottom) visible.push(column[index++]);
  }
  return visible;
}

function compact(value: number) {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}m` : value >= 1_000 ? `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k` : String(value);
}

function fitCamera(layout: TreeLayout, size: Size, positions: PositionOverrides): Camera {
  let minX = 0;
  let minY = 0;
  let maxX = layout.width;
  let maxY = layout.height;
  for (const [id, position] of Object.entries(positions)) {
    if (!layout.byId.has(id)) continue;
    minX = Math.min(minX, position.x - 40);
    minY = Math.min(minY, position.y - 40);
    maxX = Math.max(maxX, position.x + TREE_NODE_SIZE.width + 40);
    maxY = Math.max(maxY, position.y + TREE_NODE_SIZE.height + 40);
  }
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const zoom = clamp(Math.min((size.width - 50) / width, (size.height - 50) / height), MIN_ZOOM, 1.05);
  return { centerX: minX + width / 2, centerY: minY + height / 2, zoom };
}

function drawSummary(ctx: CanvasRenderingContext2D, layout: TreeLayout, camera: Camera, size: Size) {
  const worldTop = camera.centerY - size.height / camera.zoom / 2;
  const worldBottom = camera.centerY + size.height / camera.zoom / 2;
  const stroke = 1 / camera.zoom;
  ctx.lineWidth = stroke;
  let previous: { x: number; y: number } | null = null;
  for (const summary of layout.summaries) {
    if (summary.x > camera.centerX + size.width / camera.zoom / 2 || summary.x + TREE_NODE_SIZE.width < camera.centerX - size.width / camera.zoom / 2) continue;
    const top = Math.max(summary.minY, worldTop);
    const bottom = Math.min(summary.maxY, worldBottom);
    if (bottom < top) continue;
    const centerY = (summary.minY + summary.maxY) / 2;
    if (previous) {
      ctx.beginPath();
      ctx.moveTo(previous.x, previous.y);
      ctx.lineTo(summary.x, centerY);
      ctx.strokeStyle = "rgba(112,167,255,.24)";
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(112,167,255,${clamp(.12 + Math.log10(summary.count + 1) * .08, .14, .46)})`;
    ctx.fillRect(summary.x, top, Math.max(5 / camera.zoom, TREE_NODE_SIZE.width * .16), Math.max(2 / camera.zoom, bottom - top));
    previous = { x: summary.x + TREE_NODE_SIZE.width * .16, y: centerY };
  }
}

export function TreeCanvas({ blueprint, selectedId, selectedNode, topologyRevision, onSelect }: TreeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hitRegions = useRef<HitRegion[]>([]);
  const pointer = useRef<PointerGesture | null>(null);
  const [size, setSize] = useState<Size>({ width: 900, height: 640 });
  const [camera, setCamera] = useState<Camera>({ centerX: 450, centerY: 320, zoom: 1 });
  const [query, setQuery] = useState("");
  const [renderMode, setRenderMode] = useState("DETAIL");
  const [positionOverrides, setPositionOverrides] = useState<PositionOverrides>(loadPositionOverrides);
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const layout = useMemo(() => layoutTree(blueprint.nodes), [topologyRevision]); // topologyRevision intentionally owns expensive layout recomputation.
  const nodeById = useMemo(() => new Map(blueprint.nodes.map((node) => [node.id, node])), [topologyRevision]); // Rebuild only when topology membership changes.
  if (selectedNode) nodeById.set(selectedNode.id, selectedNode);

  const positionOf = useCallback((id: string): PlacedNode | undefined => {
    const placed = layout.byId.get(id);
    if (!placed) return undefined;
    const override = positionOverrides[id];
    return override ? { ...placed, ...override } : placed;
  }, [layout.byId, positionOverrides]);
  const fit = useCallback(() => setCamera(fitCamera(layout, size, positionOverrides)), [layout, positionOverrides, size]);
  const focusNode = useCallback((id: string, preferredZoom?: number) => {
    const placed = positionOf(id);
    if (!placed) return;
    setCamera((current) => ({ centerX: placed.x + TREE_NODE_SIZE.width / 2, centerY: placed.y + TREE_NODE_SIZE.height / 2, zoom: preferredZoom ?? Math.max(current.zoom, .72) }));
  }, [positionOf]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: Math.max(320, Math.floor(entry.contentRect.width)), height: Math.max(320, Math.floor(entry.contentRect.height)) });
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => { setCamera(fitCamera(layout, size, positionOverrides)); }, [layout, size.height, size.width, topologyRevision]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try { localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(positionOverrides)); } catch { /* Layout persistence is best-effort. */ }
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [positionOverrides]);

  useEffect(() => {
    const ids = new Set(blueprint.nodes.map((node) => node.id));
    setPositionOverrides((current) => Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))));
  }, [blueprint.nodes, topologyRevision]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const offsetX = size.width / 2 - camera.centerX * camera.zoom;
    const offsetY = size.height / 2 - camera.centerY * camera.zoom;
    ctx.setTransform(dpr * camera.zoom, 0, 0, dpr * camera.zoom, dpr * offsetX, dpr * offsetY);

    const candidates = visibleNodes(layout, camera, size);
    const candidateIds = new Set(candidates.map((node) => node.nodeId));
    const worldLeft = camera.centerX - size.width / camera.zoom / 2 - TREE_NODE_SIZE.width;
    const worldRight = camera.centerX + size.width / camera.zoom / 2;
    const worldTop = camera.centerY - size.height / camera.zoom / 2 - TREE_NODE_SIZE.height;
    const worldBottom = camera.centerY + size.height / camera.zoom / 2;
    for (const id of Object.keys(positionOverrides)) {
      if (candidateIds.has(id)) continue;
      const placed = positionOf(id);
      if (placed && placed.x >= worldLeft && placed.x <= worldRight && placed.y >= worldTop && placed.y <= worldBottom) candidates.push(placed);
    }
    const summaryMode = camera.zoom < .018 || candidates.length > 20_000;
    const stride = summaryMode ? 1 : Math.max(1, Math.ceil(candidates.length / MAX_DETAILED_NODES));
    const rendered = summaryMode ? [] : candidates.filter((_, index) => index % stride === 0 || candidates[index].nodeId === selectedId);
    const mode = summaryMode ? "DENSITY" : camera.zoom < .18 ? "STRUCTURE" : camera.zoom < .52 ? "COMPACT" : "DETAIL";
    if (mode !== renderMode) queueMicrotask(() => setRenderMode(mode));
    hitRegions.current = [];
    const documentStyle = getComputedStyle(document.documentElement);
    const displayFont = documentStyle.getPropertyValue("--font-display");
    const bodyFont = documentStyle.getPropertyValue("--font-body");
    const monoFont = documentStyle.getPropertyValue("--font-mono");

    if (summaryMode) {
      drawSummary(ctx, layout, camera, size);
    } else {
      ctx.lineCap = "round";
      ctx.lineWidth = 1 / camera.zoom;
      for (const original of rendered) {
        const placed = positionOf(original.nodeId) ?? original;
        if (!placed.parentId) continue;
        const parent = positionOf(placed.parentId);
        if (!parent) continue;
        const node = nodeById.get(placed.nodeId);
        const sx = parent.x + TREE_NODE_SIZE.width;
        const sy = parent.y + TREE_NODE_SIZE.height / 2;
        const tx = placed.x;
        const ty = placed.y + TREE_NODE_SIZE.height / 2;
        const bend = Math.max(35, (tx - sx) * .45);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.bezierCurveTo(sx + bend, sy, tx - bend, ty, tx, ty);
        ctx.strokeStyle = node?.allocation.mode === "dynamic" ? "rgba(255,128,108,.68)" : "rgba(83,120,166,.72)";
        if (node?.allocation.mode === "dynamic") ctx.setLineDash([5 / camera.zoom, 6 / camera.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      for (const original of rendered) {
        const placed = positionOf(original.nodeId) ?? original;
        const node = nodeById.get(placed.nodeId);
        if (!node?.dependsOn.length) continue;
        for (const dependencyId of node.dependsOn) {
          const dependency = positionOf(dependencyId);
          if (!dependency) continue;
          ctx.beginPath();
          ctx.moveTo(dependency.x + TREE_NODE_SIZE.width / 2, dependency.y + TREE_NODE_SIZE.height);
          ctx.bezierCurveTo(dependency.x + TREE_NODE_SIZE.width / 2, dependency.y + TREE_NODE_SIZE.height + 26, placed.x + TREE_NODE_SIZE.width / 2, placed.y - 26, placed.x + TREE_NODE_SIZE.width / 2, placed.y);
          ctx.strokeStyle = "rgba(255,128,108,.4)";
          ctx.setLineDash([3 / camera.zoom, 6 / camera.zoom]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      for (const original of rendered) {
        const placed = positionOf(original.nodeId) ?? original;
        const node = nodeById.get(placed.nodeId);
        if (!node) continue;
        const selected = node.id === selectedId;
        const dragging = node.id === draggingNodeId;
        const dynamic = node.allocation.mode === "dynamic";
        ctx.fillStyle = selected ? (dynamic ? "#211719" : "#132239") : dynamic ? "#111318" : "#0e151f";
        ctx.strokeStyle = selected ? (dynamic ? "#ff806c" : "#70a7ff") : dynamic ? "#83564f" : "#344a65";
        ctx.lineWidth = (selected || dragging ? 2 : 1) / camera.zoom;
        if (dynamic) ctx.setLineDash([6 / camera.zoom, 5 / camera.zoom]);
        ctx.beginPath();
        ctx.roundRect(placed.x, placed.y, TREE_NODE_SIZE.width, TREE_NODE_SIZE.height, 3 / camera.zoom);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        if (dragging) {
          ctx.strokeStyle = "rgba(255,197,110,.92)";
          ctx.lineWidth = 1 / camera.zoom;
          ctx.setLineDash([3 / camera.zoom, 4 / camera.zoom]);
          ctx.strokeRect(placed.x - 7 / camera.zoom, placed.y - 7 / camera.zoom, TREE_NODE_SIZE.width + 14 / camera.zoom, TREE_NODE_SIZE.height + 14 / camera.zoom);
          ctx.setLineDash([]);
        }

        if (camera.zoom >= .18) {
          ctx.fillStyle = dynamic ? "#ff806c" : "#70a7ff";
          ctx.fillRect(placed.x, placed.y, 3 / camera.zoom, TREE_NODE_SIZE.height);
        }
        if (camera.zoom >= .52) {
          ctx.fillStyle = "#e7eefb";
          ctx.font = `600 12px ${displayFont}`;
          ctx.fillText(node.name.slice(0, 25), placed.x + 12, placed.y + 24, 162);
          ctx.fillStyle = "#7f8da2";
          ctx.font = `9px ${bodyFont}`;
          ctx.fillText(node.role.slice(0, 34), placed.x + 12, placed.y + 43, 162);
          ctx.fillStyle = dynamic ? "#ff9a88" : "#8fb8fa";
          ctx.font = `8px ${monoFont}`;
          ctx.fillText(dynamic ? `ELASTIC ${node.allocation.minInstances}↔${node.allocation.maxInstances}` : `FIXED ×${node.allocation.maxInstances}`, placed.x + 12, placed.y + 68);
          ctx.fillStyle = "#58677c";
          ctx.fillText(`${node.model.name} · ${node.constraints.maxTokens === null ? "unlimited tokens" : `${compact(node.constraints.maxTokens)} tok`}`, placed.x + 12, placed.y + 90, 162);
        }

        const left = (placed.x - camera.centerX) * camera.zoom + size.width / 2;
        const top = (placed.y - camera.centerY) * camera.zoom + size.height / 2;
        hitRegions.current.push({ id: node.id, left, top, right: left + TREE_NODE_SIZE.width * camera.zoom, bottom: top + TREE_NODE_SIZE.height * camera.zoom });
      }
    }

    const selectedPlaced = positionOf(selectedId);
    if (selectedPlaced && summaryMode) {
      ctx.strokeStyle = "#ffc56e";
      ctx.lineWidth = 2 / camera.zoom;
      ctx.strokeRect(selectedPlaced.x - 3 / camera.zoom, selectedPlaced.y - 3 / camera.zoom, Math.max(TREE_NODE_SIZE.width, 8 / camera.zoom), Math.max(TREE_NODE_SIZE.height, 8 / camera.zoom));
    }
  }, [camera, draggingNodeId, layout, nodeById, positionOf, positionOverrides, renderMode, selectedId, selectedNode, size]);

  const zoomAt = (nextZoom: number, screenX = size.width / 2, screenY = size.height / 2) => {
    setCamera((current) => {
      const zoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
      const worldX = current.centerX + (screenX - size.width / 2) / current.zoom;
      const worldY = current.centerY + (screenY - size.height / 2) / current.zoom;
      return { centerX: worldX - (screenX - size.width / 2) / zoom, centerY: worldY - (screenY - size.height / 2) / zoom, zoom };
    });
  };

  const onWheel = (event: WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    zoomAt(camera.zoom * Math.exp(-event.deltaY * .0012), event.clientX - bounds.left, event.clientY - bounds.top);
  };

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const hit = [...hitRegions.current].reverse().find((region) => x >= region.left && x <= region.right && y >= region.top && y <= region.bottom);
    if (hit) {
      const placed = positionOf(hit.id);
      if (!placed) return;
      onSelect(hit.id);
      pointer.current = { mode: "node", id: event.pointerId, nodeId: hit.id, x: event.clientX, y: event.clientY, position: { x: placed.x, y: placed.y }, zoom: camera.zoom, moved: false };
      setDraggingNodeId(hit.id);
      event.currentTarget.classList.add("is-dragging-node");
    } else {
      pointer.current = { mode: "pan", id: event.pointerId, x: event.clientX, y: event.clientY, camera, moved: false };
      event.currentTarget.classList.add("is-panning");
    }
  };
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = pointer.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) start.moved = true;
    if (start.mode === "node") {
      setPositionOverrides((current) => ({ ...current, [start.nodeId]: { x: start.position.x + dx / start.zoom, y: start.position.y + dy / start.zoom } }));
    } else {
      setCamera({ centerX: start.camera.centerX - dx / start.camera.zoom, centerY: start.camera.centerY - dy / start.camera.zoom, zoom: start.camera.zoom });
    }
  };
  const onPointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = pointer.current;
    event.currentTarget.classList.remove("is-panning");
    event.currentTarget.classList.remove("is-dragging-node");
    setDraggingNodeId(null);
    if (start?.mode === "pan" && !start.moved) {
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const hit = [...hitRegions.current].reverse().find((region) => x >= region.left && x <= region.right && y >= region.top && y <= region.bottom);
      if (hit) onSelect(hit.id);
    }
    pointer.current = null;
  };

  const resetLayout = () => {
    setPositionOverrides({});
    setCamera(fitCamera(layout, size, {}));
  };

  const runSearch = () => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return;
    const match = blueprint.nodes.find((node) => node.id.toLowerCase() === normalized) ?? blueprint.nodes.find((node) => node.name.toLowerCase().includes(normalized) || node.role.toLowerCase().includes(normalized) || node.id.toLowerCase().includes(normalized));
    if (match) {
      onSelect(match.id);
      focusNode(match.id, .82);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    const distance = 110 / camera.zoom;
    if (event.key === "ArrowLeft") setCamera((current) => ({ ...current, centerX: current.centerX - distance }));
    else if (event.key === "ArrowRight") setCamera((current) => ({ ...current, centerX: current.centerX + distance }));
    else if (event.key === "ArrowUp") setCamera((current) => ({ ...current, centerY: current.centerY - distance }));
    else if (event.key === "ArrowDown") setCamera((current) => ({ ...current, centerY: current.centerY + distance }));
    else if (event.key === "+" || event.key === "=") zoomAt(camera.zoom * 1.24);
    else if (event.key === "-") zoomAt(camera.zoom / 1.24);
    else return;
    event.preventDefault();
  };

  return (
    <section className="canvas-panel" aria-label="Virtualized agent topology canvas">
      <div className="canvas-toolbar">
        <div><span className="eyebrow">TOPOLOGY / {renderMode}</span><strong>{blueprint.name}</strong></div>
        <form className="node-search" onSubmit={(event) => { event.preventDefault(); runSearch(); }}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find node / ID" aria-label="Find an agent node" />
          <button>FIND</button>
        </form>
        <div className="zoom-controls">
          <button onClick={() => zoomAt(camera.zoom / 1.24)} aria-label="Zoom out">−</button>
          <output>{camera.zoom < .01 ? camera.zoom.toFixed(3) : Math.round(camera.zoom * 100) + "%"}</output>
          <button onClick={() => zoomAt(camera.zoom * 1.24)} aria-label="Zoom in">+</button>
          <button onClick={() => focusNode(selectedId)}>FOCUS</button>
          <button onClick={resetLayout}>RESET</button>
          <button onClick={fit}>FIT</button>
        </div>
      </div>
      <div className="canvas-viewport" ref={panelRef}>
        <canvas ref={canvasRef} tabIndex={0} aria-label={`Agent tree with ${blueprint.nodes.length} role templates across ${layout.depthCount} levels. Use arrow keys to pan and plus or minus to zoom.`} onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown} />
        <div className="canvas-scale"><span>{renderMode}</span><b>{compact(blueprint.nodes.length)} nodes</b><em>{compact(layout.depthCount)} levels</em></div>
      </div>
      <div className="canvas-footer"><span><kbd>DRAG NODE</kbd> move independently</span><span><kbd>DRAG SPACE</kbd> pan</span><span><kbd>WHEEL</kbd> semantic zoom</span><span><kbd>FIND</kbd> jump to any node</span><em>manual positions save locally</em></div>
    </section>
  );
}
