import { useCallback, useEffect, useState } from "react";
import { addEdge, Background, Controls, MiniMap, ReactFlow, useEdgesState, useNodesState, type Connection, type Edge, type Node } from "@xyflow/react";
import { Plus, Save, Trash2 } from "lucide-react";
import "@xyflow/react/dist/style.css";

const KEY = "nerith.strategy-flow.v1";
const initialNodes: Node[] = [
  { id: "market", type: "input", position: { x: 80, y: 120 }, data: { label: "Market data · OHLCV" } },
  { id: "indicator", position: { x: 350, y: 120 }, data: { label: "Indicator · SMA 20" } },
  { id: "condition", position: { x: 620, y: 120 }, data: { label: "Condition · Cross above" } },
  { id: "output", type: "output", position: { x: 900, y: 120 }, data: { label: "Signal · Enter long" } },
];
const initialEdges: Edge[] = [
  { id: "e1", source: "market", target: "indicator", animated: true },
  { id: "e2", source: "indicator", target: "condition", animated: true },
  { id: "e3", source: "condition", target: "output", animated: true },
];

export default function StrategyBuilder() {
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { nodes?: Node[]; edges?: Edge[] };
        if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) { setNodes(parsed.nodes); setEdges(parsed.edges); }
      }
    } catch { /* Ignore malformed local workspace state. */ }
  }, [setNodes, setEdges]);
  const onConnect = useCallback((connection: Connection) => { setEdges((current) => addEdge({ ...connection, animated: true }, current)); setSaved(false); }, [setEdges]);
  const addNode = (label: string, type = "default") => {
    const id = `node-${Date.now()}`;
    setNodes((current) => [...current, { id, type, position: { x: 120 + current.length * 45, y: 300 + current.length * 25 }, data: { label } }]);
    setSaved(false);
  };
  const save = () => { localStorage.setItem(KEY, JSON.stringify({ nodes, edges })); setSaved(true); };
  const reset = () => { setNodes(initialNodes); setEdges(initialEdges); localStorage.removeItem(KEY); setSaved(false); };
  return <div className="builder-page">
    <div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE / VISUAL EDITOR</div><h1>Strategy Builder<span className="heading-period">.</span></h1><p className="page-description">Design and save reusable logic flows. Execution compilation is not connected yet.</p></div><div className="builder-actions"><button className="secondary-button" onClick={reset}><Trash2 size={14}/> Reset</button><button className="primary-button" onClick={save}><Save size={14}/> {saved ? "Saved locally" : "Save flow"}</button></div></div>
    <div className="panel builder-toolbar"><span className="panel-kicker">ADD BLOCK</span>{["Market data","SMA indicator","EMA indicator","RSI indicator","Condition","Entry signal","Exit signal"].map((label)=><button key={label} onClick={()=>addNode(label)}><Plus size={13}/>{label}</button>)}</div>
    <div className="panel builder-canvas"><ReactFlow nodes={nodes} edges={edges} onNodesChange={(changes)=>{onNodesChange(changes);setSaved(false);}} onEdgesChange={(changes)=>{onEdgesChange(changes);setSaved(false);}} onConnect={onConnect} fitView fitViewOptions={{padding:0.2}}><Background color="#333" gap={22}/><Controls/><MiniMap nodeColor="#777" maskColor="rgba(0,0,0,0.65)"/></ReactFlow></div>
    <div className="builder-footnote"><span className="status-dot"/> Visual graph is saved on this device. It is not yet compiled into executable trading rules.</div>
  </div>;
}
