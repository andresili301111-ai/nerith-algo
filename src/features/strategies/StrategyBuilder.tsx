import {useCallback,useEffect,useState} from "react";
import {addEdge,Background,Controls,MiniMap,ReactFlow,useEdgesState,useNodesState,type Connection,type Edge,type Node} from "@xyflow/react";
import {Plus,Save,Trash2} from "lucide-react";
import "@xyflow/react/dist/style.css";

const KEY="nerith.strategy-flow.v1";
const defaults:Node[]=[
 {id:"market",type:"input",position:{x:80,y:120},data:{label:"Market data · OHLCV"}},
 {id:"indicator",position:{x:350,y:120},data:{label:"Indicator · SMA 20"}},
 {id:"condition",position:{x:620,y:120},data:{label:"Condition · Cross above"}},
 {id:"output",type:"output",position:{x:900,y:120},data:{label:"Signal · Enter long"}}
];
const defaultEdges:Edge[]=[
 {id:"e1",source:"market",target:"indicator",animated:true},
 {id:"e2",source:"indicator",target:"condition",animated:true},
 {id:"e3",source:"condition",target:"output",animated:true}
];

function isFlowSnapshot(value:unknown):value is {nodes:Node[];edges:Edge[]}{
 if(!value||typeof value!=="object")return false;
 const snapshot=value as {nodes?:unknown;edges?:unknown};
 if(!Array.isArray(snapshot.nodes)||!Array.isArray(snapshot.edges))return false;
 const ids=new Set<string>();
 for(const node of snapshot.nodes){
  if(!node||typeof node!=="object")return false;
  const n=node as Record<string,unknown>,position=n.position as Record<string,unknown>|undefined,data=n.data as Record<string,unknown>|undefined;
  if(typeof n.id!=="string"||!n.id||ids.has(n.id)||!position||!Number.isFinite(position.x)||!Number.isFinite(position.y)||!data||typeof data.label!=="string")return false;
  ids.add(n.id);
 }
 const edgeIds=new Set<string>();
 for(const edge of snapshot.edges){
  if(!edge||typeof edge!=="object")return false;
  const e=edge as Record<string,unknown>;
  if(typeof e.id!=="string"||!e.id||edgeIds.has(e.id)||typeof e.source!=="string"||typeof e.target!=="string"||!ids.has(e.source)||!ids.has(e.target))return false;
  edgeIds.add(e.id);
 }
 return true;
}

export default function StrategyBuilder(){
 const[nodes,setNodes,onNodesChange]=useNodesState<Node>(defaults),[edges,setEdges,onEdgesChange]=useEdgesState<Edge>(defaultEdges),[saved,setSaved]=useState(false),[saveError,setSaveError]=useState("");
 useEffect(()=>{
  try{
   const raw=localStorage.getItem(KEY);
   if(!raw)return;
   const parsed:unknown=JSON.parse(raw);
   if(isFlowSnapshot(parsed)){setNodes(parsed.nodes);setEdges(parsed.edges);}
  }catch{/* Ignore malformed or unavailable local state. */}
 },[setNodes,setEdges]);
 const onConnect=useCallback((c:Connection)=>{setEdges(es=>addEdge({...c,animated:true},es));setSaved(false);setSaveError("")},[setEdges]);
 const addNode=(label:string)=>{setNodes(ns=>[...ns,{id:crypto.randomUUID(),position:{x:120+ns.length*45,y:300+ns.length*25},data:{label}}]);setSaved(false);setSaveError("")};
 const save=()=>{
  try{localStorage.setItem(KEY,JSON.stringify({nodes,edges}));setSaved(true);setSaveError("")}
  catch{setSaved(false);setSaveError("Could not save: browser storage is unavailable or full.")}
 };
 const reset=()=>{
  setNodes(defaults);setEdges(defaultEdges);setSaved(false);setSaveError("");
  try{localStorage.removeItem(KEY)}catch{setSaveError("Flow reset in memory, but saved browser data could not be cleared.")}
 };
 return <div className="builder-page"><div className="page-heading"><div><div className="eyebrow">NERITH WORKSPACE / VISUAL EDITOR</div><h1>Strategy Builder<span className="heading-period">.</span></h1><p className="page-description">Design and save reusable logic flows. Compilation and execution are not connected yet.</p></div><div className="builder-actions"><button className="secondary-button" onClick={reset}><Trash2 size={14}/> Reset</button><button className="primary-button" onClick={save}><Save size={14}/>{saved?"Saved locally":"Save flow"}</button></div></div>
 <div className="panel builder-toolbar"><span className="panel-kicker">ADD BLOCK</span>{["Market data","SMA indicator","EMA indicator","RSI indicator","Condition","Entry signal","Exit signal"].map(label=><button key={label} onClick={()=>addNode(label)}><Plus size={13}/>{label}</button>)}</div>
 <div className="panel builder-canvas"><ReactFlow nodes={nodes} edges={edges} onNodesChange={c=>{onNodesChange(c);setSaved(false);setSaveError("")}} onEdgesChange={c=>{onEdgesChange(c);setSaved(false);setSaveError("")}} onConnect={onConnect} fitView fitViewOptions={{padding:.2}}><Background color="#333" gap={22}/><Controls/><MiniMap nodeColor="#777" maskColor="rgba(0,0,0,.65)"/></ReactFlow></div>
 {saveError&&<div className="backtest-error" role="alert">{saveError}</div>}
 <div className="builder-footnote"><span className="status-dot"/> Flow is saved locally. It is not yet compiled into executable trading rules.</div></div>;
}
