import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Activity, Bot, ChevronDown, Code2, Database, Folder, Gauge, GitBranch, LayoutDashboard, LineChart, Play, Radar, RefreshCw, Search, Settings2, Terminal, X, Zap } from "lucide-react";
import StrategiesPage from "./features/strategies/StrategiesPage";
import StrategyBuilder from "./features/strategies/StrategyBuilder";
import BacktestingPage from "./features/backtesting/BacktestingPage";
import MarketsPage from "./features/markets/MarketsPage";
import IntegrationsPage from "./features/integrations/IntegrationsPage";
const CodeEditorPage = lazy(() => import("./features/code-editor/CodeEditorPage"));
import "./quantum-workspace.css";

type Page="Overview"|"Strategies"|"Builder"|"Code Editor"|"Bots"|"Markets"|"Backtesting"|"Integrations"|"Settings";
type Mode="Orbit"|"Surge"|"Strata"|"Swarm"|"Auto";
const nav:{label:Page;icon:typeof LayoutDashboard;group:string}[]=[
 {label:"Overview",icon:LayoutDashboard,group:"WORKSPACE"},{label:"Strategies",icon:LineChart,group:"WORKSPACE"},
 {label:"Builder",icon:GitBranch,group:"WORKSPACE"},{label:"Code Editor",icon:Code2,group:"WORKSPACE"},{label:"Bots",icon:Bot,group:"WORKSPACE"},
 {label:"Markets",icon:Activity,group:"WORKSPACE"},{label:"Backtesting",icon:Gauge,group:"WORKSPACE"},
 {label:"Integrations",icon:Database,group:"SYSTEM"},{label:"Settings",icon:Settings2,group:"SYSTEM"}
];

function ParticleField({mode,pulse,volatility}:{mode:Mode;pulse:number;volatility:number}){
 const ref=useRef<HTMLCanvasElement>(null), state=useRef({mode,pulse,volatility});
 useEffect(()=>{state.current={mode,pulse,volatility}},[mode,pulse,volatility]);
 useEffect(()=>{
  const canvas=ref.current,ctx=canvas?.getContext("2d");if(!canvas||!ctx)return;
  let w=0,h=0,t=0,raf=0,last=state.current.pulse,shockAt=-20;
  const particles=Array.from({length:window.innerWidth<700?850:1750},()=>({a:Math.random()*6.28,r:Math.random(),layer:Math.random(),speed:.15+Math.random()*.8,size:.35+Math.random()*1.1,seed:Math.random()*6.28}));
  const resize=()=>{const b=canvas.getBoundingClientRect();w=b.width;h=b.height;const d=Math.min(devicePixelRatio||1,1.7);canvas.width=w*d;canvas.height=h*d;ctx.setTransform(d,0,0,d,0,0)};
  const observer=new ResizeObserver(resize);observer.observe(canvas);resize();
  const draw=()=>{const s=state.current;t+=.007;if(s.pulse!==last){last=s.pulse;shockAt=t}
   const age=t-shockAt,shock=age>=0&&age<1.6?Math.exp(-age*2.4):0,cx=w/2,cy=h*.51,scale=Math.min(w*.48,h*.48);
   ctx.clearRect(0,0,w,h);
   const pts:{x:number;y:number;z:number;size:number;color:string;alpha:number}[]=[];
   for(const p of particles){const a=p.a+t*p.speed*.32,v=(p.r-.5)*2,spread=.75+s.volatility/180;let x=0,y=0,z=0;
    const m=s.mode==="Auto"?"Orbit":s.mode;
    if(m==="Orbit"){const pinch=.13+Math.pow(Math.abs(v),.8)*.87,r=(.25+.75*p.r)*pinch*spread;x=Math.cos(a+v*2.7+t*.1)*r;z=Math.sin(a+v*2.7+t*.1)*r;y=v*.9}
    else if(m==="Surge"){const r=(.12+p.r*.85)*spread;x=Math.cos(a*2+t)*r*.42;z=Math.sin(a*2+t)*r*.42;y=v+Math.sin(t*3+p.seed)*.08}
    else if(m==="Strata"){x=Math.cos(a)*(.2+p.r*.8)*spread;z=Math.sin(a)*(.2+p.r*.8)*spread;y=(Math.floor(p.layer*12)-5.5)*.14+Math.sin(a*3+t)*.07}
    else{const r=(.2+p.r*.8)*spread;x=Math.cos(a*3+Math.sin(t+p.seed))*r;z=Math.sin(a*2+Math.cos(t+p.seed))*r;y=Math.sin(a*4+t*1.3+p.seed)*.68}
    const ex=1+shock*.75*Math.max(0,1-Math.abs(v));x*=ex;z*=ex;const rot=t*.12,rx=x*Math.cos(rot)-z*Math.sin(rot),rz=x*Math.sin(rot)+z*Math.cos(rot),pers=2.7/(2.7+rz);
    pts.push({x:cx+rx*scale*pers,y:cy+y*scale*.68*pers,z:pers,size:p.size*pers*(1+shock*1.5),color:shock>.3?"#00f0ff":p.layer>.72?"#f5eaff":p.layer>.42?"#a882ff":"#ff2a85",alpha:Math.min(.95,(.25+pers*.48)*(.7+p.r*.3))});
   }
   pts.sort((a,b)=>a.z-b.z);for(const p of pts){ctx.globalAlpha=p.alpha;ctx.fillStyle=p.color;ctx.beginPath();ctx.arc(p.x,p.y,p.size,0,6.28);ctx.fill()}ctx.globalAlpha=1;
   const glow=ctx.createRadialGradient(cx,cy,2,cx,cy,scale*.42);glow.addColorStop(0,`rgba(255,42,133,${.09+shock*.15})`);glow.addColorStop(1,"rgba(0,0,0,0)");ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
   if(shock>.02)for(let i=0;i<3;i++){const r=(age*.85+i*.13)*scale*.78;ctx.strokeStyle=`rgba(0,240,255,${shock*(.38-i*.08)})`;ctx.beginPath();ctx.ellipse(cx,cy,r,r*.42,0,0,6.28);ctx.stroke()}
   raf=requestAnimationFrame(draw)
  };draw();return()=>{cancelAnimationFrame(raf);observer.disconnect()}
 },[]);
 return <canvas ref={ref} className="nq-particles" aria-label="Animated strategy visualization"/>;
}
function Spark({seed,up}:{seed:number;up:boolean}){const points=Array.from({length:26},(_,i)=>`${i*3.8},${17-Math.sin(i*.62+seed)*5-Math.sin(i*.21+seed*2)*6-i*(up?.16:-.12)}`).join(" ");return <svg viewBox="0 0 96 34" className="nq-spark"><polyline points={points} fill="none" stroke={up?"#ff2a85":"#b9b2c2"} strokeWidth="1.6"/></svg>}
function Dashboard(){
 const[mode,setMode]=useState<Mode>("Orbit"),[autoMode,setAutoMode]=useState<Exclude<Mode,"Auto">>("Orbit"),[pulse,setPulse]=useState(0),[vol,setVol]=useState(36),[logs,setLogs]=useState(["CORE       SPATIAL RENDERER READY","WORKSPACE  LOCAL MODE ENABLED","EXECUTION  OFFLINE · NO BROKER CONNECTED"]),[showLogs,setShowLogs]=useState(true),[clock,setClock]=useState("--:--:--"),[prices,setPrices]=useState([97335.6,4190.25,231.44,38.677,27.199]),[boot,setBoot]=useState(true);
 const symbols=["BTC","ETH","SOL","HYPE","LINK"];
 useEffect(()=>{const tick=()=>setClock(new Date().toISOString().slice(11,19));tick();const bootTimer=window.setTimeout(()=>setBoot(false),1500),a=window.setInterval(tick,1000),b=window.setInterval(()=>setPrices(p=>p.map(v=>v*(1+(Math.random()-.5)*.00035))),1400);return()=>{clearTimeout(bootTimer);clearInterval(a);clearInterval(b)}},[]);
 useEffect(()=>{if(mode!=="Auto")return;const sequence:Exclude<Mode,"Auto">[]=["Orbit","Surge","Strata","Swarm"];const timer=window.setInterval(()=>setAutoMode(current=>sequence[(sequence.indexOf(current)+1)%sequence.length]),2800);return()=>window.clearInterval(timer)},[mode]);
 const activeMode=mode==="Auto"?autoMode:mode;
 const event=(msg:string)=>{setPulse(p=>p+1);setLogs(old=>[`${new Date().toISOString().slice(11,23)}  ${msg}`,...old].slice(0,12))};
 return <div className="nq-dashboard">
  <div className="nq-telemetry"><div className="nq-equity"><span className="nq-kicker">NERITH // QUANT WORKSPACE</span><strong>LOCAL RESEARCH ENVIRONMENT</strong><small>READ-ONLY EXCHANGE DATA</small></div>
   <div className="nq-metric"><span>EQUITY</span><strong>— — —</strong><small>Awaiting portfolio data</small></div><div className="nq-metric"><span>ACTIVE BOTS</span><strong>00</strong><small>Execution unavailable</small></div><div className="nq-metric"><span>MARKET FEED</span><strong className="nq-muted">OFFLINE</strong><small>No live prices received</small></div></div>
  <div className="nq-modebar"><span className="nq-kicker">01 / CORE GEOMETRY</span><div className="nq-mode-list">{(["Orbit","Surge","Strata","Swarm","Auto"] as Mode[]).map(m=><button key={m} onClick={()=>{setMode(m);event(`CORE       VISUAL MODE // ${m.toUpperCase()}`)}} className={mode===m?"selected":""}>{m}</button>)}</div></div>
  <section className="nq-core"><ParticleField mode={activeMode} pulse={pulse} volatility={vol}/>{boot&&<div className="nq-boot"><div className="nq-boot-mark">N</div><b>INITIALIZING QUANT_OS</b><small>LOADING SPATIAL CORE · LOCAL WORKSPACE</small><span/></div> }<div className="nq-core-top"><span>02 / SPATIAL CORE</span><span className="nq-cyan">{mode==="Auto"?`AUTO CYCLE · ${activeMode.toUpperCase()}`:`PARTICLE FIELD · ${mode.toUpperCase()}`}</span></div><div className="nq-hud"><i/>STRATEGY GRAPH<strong>{activeMode.toUpperCase()} FIELD</strong><small>VISUAL SIMULATION ONLY</small></div><div className="nq-core-bottom"><span>CANVAS / ADAPTIVE RENDER</span><span>VOLATILITY <b>{vol}%</b></span></div><div className="nq-core-caption">NERITH <em>CORE</em></div></section>
  <section className="nq-control"><div className="nq-section-label">03 / CONTROL DECK <span>VISUAL TEST CONTROLS</span></div><div className="nq-control-grid">
   <button className="nq-action primary" onClick={()=>event("VISUAL TEST  CORE PULSE TRIGGERED")}><Play size={14}/> RUN VISUAL TEST</button><button className="nq-action" onClick={()=>{setVol(v=>Math.min(100,v+18));event("FIELD       VOLATILITY INCREASED")}}><Zap size={14}/> OVERDRIVE</button><button className="nq-action" onClick={()=>event("SONAR        PING SENT TO LOCAL VISUALIZER")}><Radar size={14}/> SONAR PING</button><button className="nq-action danger" onClick={()=>{setMode("Orbit");setVol(36);event("CORE RESET   DEFAULT VISUAL STATE RESTORED")}}><RefreshCw size={14}/> RESET CORE</button></div>
   <label className="nq-volatility">PARTICLE VOLATILITY<input type="range" min="5" max="100" value={vol} onChange={e=>setVol(Number(e.target.value))}/><b>{vol}%</b></label><small className="nq-disclaimer">Controls affect only the visual simulation. They do not start or stop trading bots.</small></section>
  
  <section className="nq-markets"><div className="nq-section-label">MARKET WATCH <span>DEMO TICKER · NOT EXCHANGE DATA</span></div><div className="nq-market-head"><span>ASSET</span><span>MICRO TREND</span><span>DEMO PRICE</span><span>24H*</span></div>
   {symbols.map((s,i)=><div className="nq-market-row" key={s}><strong>{s}</strong><Spark seed={i+1} up={i!==0}/><span className="nq-price">{prices[i].toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</span><span className={i===0?"nq-red":"nq-green"}>{i===0?"−0.70%":"+1.20%"}</span></div>)}<small className="nq-disclaimer">* Synthetic sample values for layout preview. Not trading data.</small></section>
  <section className="nq-events"><button className="nq-section-label nq-event-toggle" onClick={()=>setShowLogs(v=>!v)}><span><Terminal size={13}/> SYSTEM CHANNELS / EVENT STREAM</span><span>{showLogs?"− COLLAPSE":"+ EXPAND"}</span></button>{showLogs&&<div className="nq-log-list">{logs.map((l,i)=><div key={i}><b>›</b>{l}</div>)}</div>}</section>
  <footer className="nq-status"><span><i/> LOCAL WORKSPACE</span><span>BACKTEST ENGINE READY</span><span>LIVE EXECUTION OFFLINE</span><span>UTC {clock}</span></footer>
 </div>
}
function Placeholder({page}:{page:string}){const Icon=page==="Bots"?Bot:page==="Integrations"?Database:Settings2;const details=page==="Bots"?{eyebrow:"RUNTIME / OFFLINE",state:"NOT CONNECTED",description:"The bot runtime is not connected in this build. Strategy definitions remain local and no automated trading is running.",detail:"No bot process is active. This workspace will only show verified runtime state when an execution service is implemented."}:page==="Integrations"?{eyebrow:"CONNECTIONS / EMPTY",state:"NOT CONFIGURED",description:"No exchange accounts or external services are connected.",detail:"No API credentials are stored here. Public market history remains read-only and does not grant account or order access."}:{eyebrow:"PREFERENCES / LOCAL",state:"DEFAULTS ACTIVE",description:"Workspace preferences are currently using application defaults.",detail:"Persistent settings controls are not available yet. Safety defaults and offline execution status remain unchanged."};return <section className="nq-placeholder"><div className="nq-placeholder-hero"><div className="nq-placeholder-symbol"><Icon size={22}/></div><div className="nq-placeholder-copy"><span className="nq-kicker">NERITH WORKSPACE / {details.eyebrow}</span><h2>{page}</h2><p>{details.description}</p></div><span className="nq-placeholder-state">{details.state}</span></div><div className="nq-placeholder-detail"><span>MODULE STATUS</span><p>{details.detail}</p></div><div className="nq-placeholder-foot"><i/> LOCAL WORKSPACE <span>·</span> NO LIVE EXECUTION</div></section>;}
export default function QuantumWorkspace(){
 const[page,setPage]=useState<Page>("Overview"),[sidebar,setSidebar]=useState(true),[command,setCommand]=useState(false),[query,setQuery]=useState("");
 useEffect(()=>{const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){e.preventDefault();setCommand(v=>!v)}if(e.key==="Escape")setCommand(false)};window.addEventListener("keydown",key);return()=>window.removeEventListener("keydown",key)},[]);
 return <div className="nq-app"><aside className={`nq-sidebar ${sidebar?"":"collapsed"}`}><div className="nq-brand"><div className="nq-brand-mark">N</div><div><b>NERITH</b><small>QUANT WORKSPACE</small></div><button onClick={()=>setSidebar(false)} aria-label="Collapse sidebar"><ChevronDown size={14}/></button></div><div className="nq-vault"><Folder size={14}/><span>LOCAL WORKSPACE</span><i>●</i></div><div className="nq-nav-scroll">{["WORKSPACE","SYSTEM"].map(group=><div key={group}><div className="nq-nav-label">{group}</div>{nav.filter(n=>n.group===group).map(item=>{const Icon=item.icon;return <button key={item.label} className={page===item.label?"active":""} onClick={()=>setPage(item.label)}><Icon size={16}/><span>{item.label}</span></button>})}</div>)}</div><div className="nq-sidebar-foot"><i/> LOCAL MODE<small>NO BROKER CONNECTED</small></div></aside>
 <main className="nq-main"><header className="nq-topbar"><div className="nq-crumb"><button onClick={()=>setSidebar(v=>!v)} aria-label="Toggle sidebar"><Code2 size={15}/></button><span>NERITH</span><b>/</b><strong>{page}</strong></div><div className="nq-top-actions"><span className="nq-mode-indicator"><i/> LOCAL / SIMULATION</span><button onClick={()=>setCommand(true)}><Search size={14}/> COMMAND <kbd>⌘ K</kbd></button></div></header>
 <div className="nq-content">{page==="Overview"?<Dashboard/>:page==="Strategies"?<div className="nq-existing"><StrategiesPage/></div>:page==="Code Editor"?<div className="nq-existing"><Suspense fallback={<div className="nq-editor-loading">INITIALIZING MONACO WORKSPACE…</div>}><CodeEditorPage/></Suspense></div>:page==="Builder"?<div className="nq-existing"><StrategyBuilder/></div>:page==="Backtesting"?<div className="nq-existing"><BacktestingPage/></div>:page==="Markets"?<div className="nq-existing"><MarketsPage/></div>:page==="Integrations"?<div className="nq-existing"><IntegrationsPage/></div>:<Placeholder page={page}/>}</div></main>
 {command&&<div className="nq-command-backdrop" onMouseDown={()=>setCommand(false)}><div className="nq-command" onMouseDown={e=>e.stopPropagation()}><div><Search size={15}/><input autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search pages and commands..."/><button onClick={()=>setCommand(false)}><X size={14}/></button></div>{nav.filter(n=>n.label.toLowerCase().includes(query.toLowerCase())).map(n=><button key={n.label} onClick={()=>{setPage(n.label);setCommand(false);setQuery("")}}>{n.label}<span>OPEN</span></button>)}</div></div>}
 </div>
}
