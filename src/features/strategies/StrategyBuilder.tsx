import {useCallback,useEffect,useState} from "react";
import {addEdge,Background,Controls,MiniMap,ReactFlow,useEdgesState,useNodesState,type Connection,type Edge,type Node} from "@xyflow/react";
import {Plus,Save,Trash2} from "lucide-react";
import "@xyflow/react/dist/style.css";
const KEY="nerith.strategy-flow.v1";
const defaults:Node[]=[{id:"market",type:"input",position:{x:80,y:120},data:{label:"Market data · OHLCV"}},{id:"indicator",position:{x:350,y:120},data:{label:"Indicator · SMA 20"}},{id:"condition",position:{x:620,y:120},data:{label:"Condition · Cross above"}},{id:"output",type:"output",position:{x:900,y:120},data:{label:"Signal · Enter long"}}];
const defaultEdges:Edge[]=[{id:"e1",source:"market",target:"indicator",animated:true},{id:"e2",source:"indicator",target:"condition",animated:true},{id:"e3",source:"condition",target:"output",animated:true}];
export default function StrategyBuilder(){
 const[nodes,setNodes,onNodesChange]=useNodesState<Node>(defaults),[edges,setEdges,onEdgesChange]=useEdgesState<Edge>(defaultEdges),[saved,setSaved]=useState(false);
 useEffect(()=>{try{const raw=localStorage.getItem(KEY);if(raw){const p=JSON.parse(raw) as {nodes?:Node[];edges?:Edge[]};if(Array.isArray(p.nodes)&&Array.isArray(p.edges)){setNodes(p.nodes);setEdges(p.edges)}}}catch{/* Ignore malformed local state. */}},[setNodes,setEdges]);
 const onConnect=useCallback((c:Connection)=>{setEdges(es=>addEdge({...c,animated:true},es));setSaved(false)},[setEdges]);
 const addNode=(label:string)=>{setNodes(ns=>[...ns,{id:"node-"+Date.now(),position:{x:120+ns.length*45,y:300+ns.length*25},data:{label}}]);setSaved(false)};
 const save=()=>{localStorage.setItem(KEY,JSON.stringify({nodes,edges}));setSaved(true)};
 const reset=()=>{setNodes(defaults);setEdges(defaultEdges);localStorage.removeItem(KEY);setSaved(false)};
 return <div className="builder-page"><div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE / VISUAL EDITOR</div><h1>Strategy Builder<span className="heading-period">.</span></h1><p className="page-description">Design and save reusable logic flows. Compilation and execution are not connected yet.</p></div><div className="builder-actions"><button className="secondary-button" onClick={reset}><Trash2 size={14}/> Reset</button><button className="primary-button" onClick={save}><Save size={14}/>{saved?"Saved locally":"Save flow"}</button></div></div>
 <div className="panel builder-toolbar"><span className="panel-kicker">ADD BLOCK</span>{["Market data","SMA indicator","EMA indicator","RSI indicator","Condition","Entry signal","Exit signal"].map(label=><button key={label} onClick={()=>addNode(label)}><Plus size={13}/>{label}</button>)}</div>
 <div className="panel builder-canvas"><ReactFlow nodes={nodes} edges={edges} onNodesChange={c=>{onNodesChange(c);setSaved(false)}} onEdgesChange={c=>{onEdgesChange(c);setSaved(false)}} onConnect={onConnect} fitView fitViewOptions={{padding:.2}}><Background color="#333" gap={22}/><Controls/><MiniMap nodeColor="#777" maskColor="rgba(0,0,0,.65)"/></ReactFlow></div>
 <div className="builder-footnote"><span className="status-dot"/> Flow is saved locally. It is not yet compiled into executable trading rules.</div></div>;
}