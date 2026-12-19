import { useCallback, useEffect, useState } from "react";
import {
  addEdge,
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import { Plus, Save, Trash2 } from "lucide-react";
import "@xyflow/react/dist/style.css";

const KEY = "nerith.strategy-flow.v1";

type ConditionData = {
  label: string;
  fastLabel: string;
  slowLabel: string;
};
type ConditionFlowNode = Node<ConditionData, "condition">;

function ConditionNode({ data }: NodeProps<ConditionFlowNode>) {
  return (
    <div className="builder-condition-node">
      <Handle id="fast" type="target" position={Position.Left} style={{ top: "34%" }} />
      <Handle id="slow" type="target" position={Position.Left} style={{ top: "70%" }} />
      <div className="builder-condition-kicker">COMPARE</div>
      <strong>{data.label}</strong>
      <div className="builder-condition-inputs">
        <span>{data.fastLabel}</span>
        <span>{data.slowLabel}</span>
      </div>
      <Handle id="output" type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes: NodeTypes = { condition: ConditionNode };

const defaults: Node[] = [
  { id: "market", type: "input", position: { x: 40, y: 180 }, data: { label: "Market data · OHLCV" } },
  { id: "indicator-fast", position: { x: 300, y: 80 }, data: { label: "Fast SMA · 20" } },
  { id: "indicator-slow", position: { x: 300, y: 280 }, data: { label: "Slow SMA · 50" } },
  {
    id: "condition",
    type: "condition",
    position: { x: 610, y: 180 },
    data: { label: "Cross above", fastLabel: "Fast SMA", slowLabel: "Slow SMA" },
  },
  { id: "output", type: "output", position: { x: 930, y: 180 }, data: { label: "Signal · Enter long" } },
];

const defaultEdges: Edge[] = [
  { id: "e-market-fast", source: "market", target: "indicator-fast" },
  { id: "e-market-slow", source: "market", target: "indicator-slow" },
  { id: "e-fast-condition", source: "indicator-fast", target: "condition", targetHandle: "fast" },
  { id: "e-slow-condition", source: "indicator-slow", target: "condition", targetHandle: "slow" },
  { id: "e-condition-output", source: "condition", sourceHandle: "output", target: "output" },
];

function upgradeLegacyFlow(snapshot: { nodes: Node[]; edges: Edge[] }) {
  const nodes = snapshot.nodes.map((node) => ({ ...node, position: { ...node.position }, data: { ...node.data } }));
  const edges = snapshot.edges.map((edge) => ({ ...edge }));
  const condition = nodes.find((node) =>
    node.id === "condition" &&
    node.type !== "condition" &&
    typeof node.data.label === "string" &&
    node.data.label.includes("Cross above")
  );
  if (!condition) return { nodes, edges, changed: false };

  const market = nodes.find((node) => node.id === "market");
  let slow = nodes.find((node) => node.id === "indicator-slow");
  if (!slow && market) {
    slow = {
      id: "indicator-slow",
      type: "default",
      position: { x: Math.max(40, condition.position.x - 310), y: condition.position.y + 180 },
      data: { label: "Indicator · SMA 50" },
    };
    nodes.push(slow);
  }

  condition.type = "condition";
  condition.data = { ...condition.data, label: "Cross above", fastLabel: "Fast SMA", slowLabel: "Slow SMA" };
  const incoming = edges.find((edge) => edge.target === condition.id);
  if (incoming) incoming.targetHandle = "fast";
  const outgoing = edges.find((edge) => edge.source === condition.id);
  if (outgoing) outgoing.sourceHandle = "output";

  if (market && slow) {
    edges.push({ id: "e-market-slow-legacy-v1", source: market.id, target: slow.id });
    edges.push({ id: "e-slow-condition-legacy-v1", source: slow.id, target: condition.id, targetHandle: "slow" });
  }
  return { nodes, edges, changed: true };
}

function isFlowSnapshot(value: unknown): value is { nodes: Node[]; edges: Edge[] } {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) return false;

  const ids = new Set<string>();
  for (const node of snapshot.nodes) {
    if (!node || typeof node !== "object") return false;
    const candidate = node as Record<string, unknown>;
    const position = candidate.position as Record<string, unknown> | undefined;
    const data = candidate.data as Record<string, unknown> | undefined;
    if (
      typeof candidate.id !== "string" ||
      !candidate.id ||
      ids.has(candidate.id) ||
      !position ||
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y) ||
      !data ||
      typeof data.label !== "string"
    ) return false;
    ids.add(candidate.id);
  }

  const edgeIds = new Set<string>();
  for (const edge of snapshot.edges) {
    if (!edge || typeof edge !== "object") return false;
    const candidate = edge as Record<string, unknown>;
    if (
      typeof candidate.id !== "string" ||
      !candidate.id ||
      edgeIds.has(candidate.id) ||
      typeof candidate.source !== "string" ||
      typeof candidate.target !== "string" ||
      candidate.source === candidate.target ||
      !ids.has(candidate.source) ||
      !ids.has(candidate.target)
    ) return false;
    edgeIds.add(candidate.id);
  }
  return true;
}

export default function StrategyBuilder() {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(defaults);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(defaultEdges);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (isFlowSnapshot(parsed)) {
        const upgraded = upgradeLegacyFlow(parsed);
        setNodes(upgraded.nodes);
        setEdges(upgraded.edges);
        if (upgraded.changed) localStorage.setItem(KEY, JSON.stringify({ nodes: upgraded.nodes, edges: upgraded.edges }));
      }
    } catch {
      setSaveError("Could not read the saved flow. Reset it or clear the damaged local data.");
    }
  }, [setNodes, setEdges]);

  const onConnect = useCallback((connection: Connection) => {
    setEdges((current) => addEdge({ ...connection, animated: false }, current));
    setSaved(false);
    setSaveError("");
  }, [setEdges]);

  const addNode = (label: string) => {
    const id = crypto.randomUUID();
    const isCondition = label === "Condition";
    const node: Node = {
      id,
      type: isCondition ? "condition" : "default",
      position: { x: 160 + nodes.length * 35, y: 340 + nodes.length * 24 },
      data: isCondition
        ? { label: "Cross above", fastLabel: "Input A", slowLabel: "Input B" }
        : { label },
    };
    setNodes((current) => [...current, node]);
    setSaved(false);
    setSaveError("");
  };

  const save = () => {
    const incompleteCondition = nodes.find((node) =>
      node.type === "condition" &&
      (!edges.some((edge) => edge.target === node.id && edge.targetHandle === "fast") ||
        !edges.some((edge) => edge.target === node.id && edge.targetHandle === "slow"))
    );
    if (incompleteCondition) {
      setSaved(false);
      setSaveError("Connect both inputs before saving a Cross above condition.");
      return;
    }
    try {
      localStorage.setItem(KEY, JSON.stringify({ nodes, edges }));
      setSaved(true);
      setSaveError("");
    } catch {
      setSaved(false);
      setSaveError("Could not save: browser storage is unavailable or full.");
    }
  };

  const reset = () => {
    setNodes(defaults);
    setEdges(defaultEdges);
    setSaved(false);
    setSaveError("");
    try {
      localStorage.removeItem(KEY);
    } catch {
      setSaveError("Flow reset in memory, but saved browser data could not be cleared.");
    }
  };

  return (
    <div className="builder-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">STRATEGY WORKSPACE / VISUAL EDITOR</div>
          <h1>Strategy Builder</h1>
          <p className="page-description">
            Connect market data, indicators and conditions. This flow is saved locally; it is not executable yet.
          </p>
        </div>
        <div className="builder-actions">
          <button className="secondary-button" onClick={reset}><Trash2 size={14} /> Reset</button>
          <button className="primary-button" onClick={save}><Save size={14} />{saved ? "Saved locally" : "Save flow"}</button>
        </div>
      </div>
      <div className="panel builder-toolbar">
        <span className="panel-kicker">ADD BLOCK</span>
        {["Market data", "SMA indicator", "EMA indicator", "RSI indicator", "Condition", "Entry signal", "Exit signal"].map((label) => (
          <button key={label} onClick={() => addNode(label)}><Plus size={13} />{label}</button>
        ))}
      </div>
      <div className="panel builder-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={(changes) => { onNodesChange(changes); setSaved(false); setSaveError(""); }}
          onEdgesChange={(changes) => { onEdgesChange(changes); setSaved(false); setSaveError(""); }}
          onConnect={onConnect}
          fitView
          fitViewOptions={{ padding: 0.2 }}
        >
          <Background color="#333" gap={22} />
          <Controls />
          <MiniMap nodeColor="#777" maskColor="rgba(0,0,0,.65)" />
        </ReactFlow>
      </div>
      {saveError && <div className="backtest-error" role="alert">{saveError}</div>}
      <div className="builder-footnote"><span className="status-dot" /> Two inputs are required for Cross above. Saved flows are not compiled or executed.</div>
    </div>
  );
}
