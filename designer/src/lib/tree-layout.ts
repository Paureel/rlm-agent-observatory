import type { AgentBlueprintNode } from "../types";

export interface PlacedNode {
  nodeId: string;
  parentId: string | null;
  x: number;
  y: number;
  depth: number;
}

export interface DepthSummary {
  depth: number;
  x: number;
  minY: number;
  maxY: number;
  count: number;
}

export interface TreeLayout {
  nodes: PlacedNode[];
  byId: Map<string, PlacedNode>;
  columns: Map<number, PlacedNode[]>;
  summaries: DepthSummary[];
  width: number;
  height: number;
  depthCount: number;
}

export const TREE_NODE_SIZE = { width: 188, height: 104 };
export const TREE_COLUMN_STRIDE = 280;
const ROW_STRIDE = 134;
const PADDING_X = 72;
const PADDING_Y = 82;

/**
 * Builds a tidy virtual-world layout without recursion. The algorithm is
 * linear in the number of role templates and remains stack-safe for chains
 * thousands of levels deep.
 */
export function layoutTree(sourceNodes: readonly AgentBlueprintNode[]): TreeLayout {
  const uniqueNodes: AgentBlueprintNode[] = [];
  const bySourceId = new Map<string, AgentBlueprintNode>();
  for (const node of sourceNodes) {
    if (!node.id || bySourceId.has(node.id)) continue;
    bySourceId.set(node.id, node);
    uniqueNodes.push(node);
  }
  const root = uniqueNodes.find((node) => node.parentId === null) ?? uniqueNodes[0];
  if (!root) return { nodes: [], byId: new Map(), columns: new Map(), summaries: [], width: 640, height: 420, depthCount: 0 };

  const parentById = new Map<string, string | null>([[root.id, null]]);
  for (const node of uniqueNodes) {
    if (node.id === root.id) continue;
    parentById.set(node.id, node.parentId && node.parentId !== node.id && bySourceId.has(node.parentId) ? node.parentId : root.id);
  }

  // Convert the functional parent graph into one acyclic tree. Reachable nodes
  // keep their requested parent; one node in every detached cycle is attached
  // to the root so malformed drafts remain inspectable.
  const rebuildChildren = () => {
    const next = new Map<string, string[]>();
    for (const node of uniqueNodes) next.set(node.id, []);
    for (const node of uniqueNodes) {
      const parentId = parentById.get(node.id);
      if (parentId) next.get(parentId)?.push(node.id);
    }
    return next;
  };
  let childrenById = rebuildChildren();
  const reachable = new Set<string>();
  const markReachable = (startId: string) => {
    const queue = [startId];
    for (let index = 0; index < queue.length; index += 1) {
      const nodeId = queue[index];
      if (reachable.has(nodeId)) continue;
      reachable.add(nodeId);
      for (const childId of childrenById.get(nodeId) ?? []) queue.push(childId);
    }
  };
  markReachable(root.id);
  for (const node of uniqueNodes) {
    if (reachable.has(node.id)) continue;
    parentById.set(node.id, root.id);
    childrenById = rebuildChildren();
    markReachable(node.id);
  }

  type Frame = { id: string; depth: number; exit: boolean };
  const stack: Frame[] = [{ id: root.id, depth: 0, exit: false }];
  const yById = new Map<string, number>();
  const depthById = new Map<string, number>();
  let nextLeafY = PADDING_Y;
  let maxDepth = 0;
  while (stack.length) {
    const frame = stack.pop()!;
    const children = childrenById.get(frame.id) ?? [];
    if (!frame.exit) {
      depthById.set(frame.id, frame.depth);
      maxDepth = Math.max(maxDepth, frame.depth);
      stack.push({ ...frame, exit: true });
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push({ id: children[index], depth: frame.depth + 1, exit: false });
      continue;
    }
    if (!children.length) {
      yById.set(frame.id, nextLeafY);
      nextLeafY += ROW_STRIDE;
    } else {
      const first = yById.get(children[0]) ?? nextLeafY;
      const last = yById.get(children[children.length - 1]) ?? first;
      yById.set(frame.id, (first + last) / 2);
    }
  }

  const nodes: PlacedNode[] = uniqueNodes.map((node) => {
    const depth = depthById.get(node.id) ?? 1;
    return {
      nodeId: node.id,
      parentId: parentById.get(node.id) ?? null,
      x: PADDING_X + depth * TREE_COLUMN_STRIDE,
      y: (yById.get(node.id) ?? nextLeafY) - TREE_NODE_SIZE.height / 2,
      depth,
    };
  });
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const columns = new Map<number, PlacedNode[]>();
  for (const node of nodes) {
    const column = columns.get(node.depth) ?? [];
    column.push(node);
    columns.set(node.depth, column);
  }
  for (const column of columns.values()) column.sort((a, b) => a.y - b.y);
  const summaries: DepthSummary[] = [];
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    const column = columns.get(depth) ?? [];
    if (!column.length) continue;
    summaries.push({
      depth,
      x: PADDING_X + depth * TREE_COLUMN_STRIDE,
      minY: column[0].y,
      maxY: column[column.length - 1].y + TREE_NODE_SIZE.height,
      count: column.length,
    });
  }

  return {
    nodes,
    byId,
    columns,
    summaries,
    width: PADDING_X * 2 + maxDepth * TREE_COLUMN_STRIDE + TREE_NODE_SIZE.width,
    height: Math.max(420, nextLeafY - ROW_STRIDE + PADDING_Y),
    depthCount: maxDepth + 1,
  };
}
