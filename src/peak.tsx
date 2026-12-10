
import { useMemo, useRef, useState } from "react"

const WORDS=["rizz","skibidi","gyatt","sigma","ohio","aura","delulu","bussin","yeet","sus","based","slay","drip","mewing","goated","bet"]
const enc=new TextEncoder(), dec=new TextDecoder()
type Rec={id:string;key:string;value:string}
function encodeBrainrot(bytes:Uint8Array){const out:string[]=[];for(const b of bytes){out.push(WORDS[b>>4],WORDS[b&15])}return out.join(" ")+"\n"}
function decodeBrainrot(text:string){const toks=text.trim().split(/\s+/).filter(Boolean);if(toks.length%2)throw new Error("Odd token count. File is damaged or not V1.");const bytes=new Uint8Array(toks.length/2);for(let i=0;i<toks.length;i+=2){const hi=WORDS.indexOf(toks[i]),lo=WORDS.indexOf(toks[i+1]);if(hi<0||lo<0)throw new Error("Unknown word at token "+(i+1)+". Not a V1 file.");bytes[i/2]=(hi<<4)|lo}return bytes}
async function derive(pass:string,salt:Uint8Array){const base=await crypto.subtle.importKey("raw",enc.encode(pass),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",salt:salt as BufferSource,iterations:600000,hash:"SHA-256"},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"])}
async function encryptProject(project:unknown,pass:string){const salt=crypto.getRandomValues(new Uint8Array(16)),nonce=crypto.getRandomValues(new Uint8Array(12));const header=new Uint8Array(36);header.set(enc.encode("RIZZ"));header[4]=1;header[5]=1;header.set(salt,8);header.set(nonce,24);const key=await derive(pass,salt);const ct=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce as BufferSource,additionalData:header as BufferSource},key,enc.encode(JSON.stringify(project))));const env=new Uint8Array(36+ct.length);env.set(header);env.set(ct,36);return encodeBrainrot(env)}
async function decryptEnvelope(env:Uint8Array,pass:string){const header=env.slice(0,36),salt=env.slice(8,24),nonce=env.slice(24,36);const key=await derive(pass,salt);const pt=await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce as BufferSource,additionalData:header as BufferSource},key,env.slice(36) as BufferSource);return JSON.parse(dec.decode(pt))}

export default function Peak(){
 const [tab,setTab]=useState<"play"|"doctor"|"sync">("play")
 const [records,setRecords]=useState<Rec[]>([{id:"1",key:"ada",value:"Ada Lovelace"},{id:"2",key:"grace",value:"Grace Hopper"}])
 const [k,setK]=useState(""),[v,setV]=useState(""),[q,setQ]=useState(""),[pass,setPass]=useState(""),[busy,setBusy]=useState(""),[msg,setMsg]=useState("")
 const shown=useMemo(()=>records.filter(r=>(r.key+" "+r.value).toLowerCase().includes(q.toLowerCase())),[records,q])
 async function download(){if(!pass){setMsg("Set a passphrase first.");return}setBusy("Encrypting with PBKDF2 600000 rounds");try{const now=new Date().toISOString();const yaps:Record<string,unknown>={};records.forEach(r=>yaps[r.id]={key:r.key,value:r.value});const project={version:1,projectId:"playground",name:"Playground",createdAt:now,lobbies:{main:{id:"main",name:"Main",createdAt:now,yaps}}};const text=await encryptProject(project,pass);const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type:"text/plain"}));a.download="playground.rizz";a.click();URL.revokeObjectURL(a.href);setMsg("Downloaded a real V1 .rizz file. Open it with the Doctor tab or an SDK.")}catch(e){setMsg("Encryption failed in this browser.")}setBusy("")}
 const [docPass,setDocPass]=useState(""),[report,setReport]=useState<string[]>([]),fileRef=useRef<HTMLInputElement>(null),[fileName,setFileName]=useState("")
 async function runDoctor(file:File){setFileName(file.name);const lines:string[]=[];try{const text=await file.text();lines.push("File size: "+file.size.toLocaleString()+" bytes. Read locally, never uploaded.");const env=decodeBrainrot(text);lines.push("Brainrot decoding: ok, "+env.length.toLocaleString()+" envelope bytes.");if(env.length<52)throw new Error("Envelope shorter than 52 bytes.");const magic=dec.decode(env.slice(0,4));lines.push("Magic: "+magic+(magic==="RIZZ"?" ok":" FAIL"));if(magic!=="RIZZ")throw new Error("Bad magic.");lines.push("Container version: "+env[4]+", key derivation: "+env[5]+(env[4]===1&&env[5]===1?" ok":" unsupported"));if(env[4]!==1||env[5]!==1)throw new Error("Only V1 is verified here. V2 files need the Doctor tool.");if(env[6]||env[7])throw new Error("Reserved bytes must be zero.");lines.push("Header: ok. Salt and nonce present.");if(!docPass){lines.push("Enter the passphrase and run again to verify authentication and contents.");setReport(lines);return}const project=await decryptEnvelope(env,docPass);lines.push("AES 256 GCM authentication: ok. Passphrase is correct and ciphertext is intact.");if(project.version!==1)throw new Error("Unsupported project version.");const lobbies=project.lobbies||{};let count=0;Object.values(lobbies).forEach((l:any)=>count+=Object.keys(l?.yaps||{}).length);lines.push("Project: "+String(project.name||"unnamed")+", "+Object.keys(lobbies).length+" lobbies, "+count+" records, "+(Array.isArray(project.events)?project.events.length:0)+" events.");lines.push(project.sync?"Sync extension present. Outer file verified; sync signatures are not verified in browser.":"No sync extension. Full V1 core verified.");lines.push("Verdict: sound V1 file.")}catch(e:any){lines.push("Verdict: failed. "+(e?.message||"Authentication failed. Wrong passphrase or damaged file."))}setReport(lines)}
 const [step,setStep]=useState(0),[laptop,setLaptop]=useState("Launch Friday"),[phone,setPhone]=useState("Launch Monday"),[kept,setKept]=useState("")
 return <section className="wrap peak" aria-label="Try Rizzbase live">
  <div className="sec-head"><span className="kicker">TRY IT LIVE</span><h2>Proof, not <em>promises.</em></h2><p className="sec-sub">Three live demos. Everything runs in your browser. Nothing is uploaded.</p></div>
  <div className="peak-card">
   <div className="peak-tabs" role="tablist">
    <button role="tab" aria-selected={tab==="play"} className={tab==="play"?"on":""} onClick={()=>setTab("play")}>Live playground</button>
    <button role="tab" aria-selected={tab==="doctor"} className={tab==="doctor"?"on":""} onClick={()=>setTab("doctor")}>Doctor</button>
    <button role="tab" aria-selected={tab==="sync"} className={tab==="sync"?"on":""} onClick={()=>setTab("sync")}>Sync conflict</button>
   </div>
   {tab==="play"&&<div className="peak-grid"><div>
     <h3>Create a real encrypted project</h3><p>Add records, query them, then download a real V1 <code>.rizz</code> file encrypted with AES 256 GCM and PBKDF2 at 600000 rounds. Same format the SDKs read.</p>
     <div className="peak-row"><input aria-label="Record key" placeholder="key" value={k} onChange={e=>setK(e.target.value)}/><input aria-label="Record value" placeholder="value" value={v} onChange={e=>setV(e.target.value)}/><button className="peak-btn" onClick={()=>{if(k.trim()){setRecords([...records,{id:Date.now().toString(),key:k.trim(),value:v}]);setK("");setV("")}}}>Add record</button></div>
     <input aria-label="Query records" placeholder="Query records" value={q} onChange={e=>setQ(e.target.value)}/>
     <ul className="peak-list">{shown.map(r=><li key={r.id}><code>{r.key}</code><span>{r.value}</span></li>)}</ul>
    </div><div>
     <label>Passphrase<input type="password" value={pass} onChange={e=>setPass(e.target.value)} placeholder="Never leaves this tab"/></label>
     <button className="peak-btn dark" disabled={!!busy} onClick={download}>{busy||"Download playground.rizz"}</button>
     {msg&&<p className="peak-msg" role="status">{msg}</p>}
    </div></div>}
   {tab==="doctor"&&<div className="peak-grid"><div>
     <h3>Doctor in your browser</h3><p>Drop a V1 <code>.rizz</code> file. It is read locally, never uploaded. With the passphrase, Doctor verifies authentication and contents. V2 files are reported as unsupported here.</p>
     <div className="peak-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();const f=e.dataTransfer.files[0];if(f)runDoctor(f)}} onClick={()=>fileRef.current?.click()}>Drop .rizz file here or tap to choose{fileName&&<strong>{fileName}</strong>}</div>
     <input ref={fileRef} type="file" accept=".rizz" hidden onChange={e=>{const f=e.target.files?.[0];if(f)runDoctor(f)}}/>
     <label>Passphrase<input type="password" value={docPass} onChange={e=>setDocPass(e.target.value)} placeholder="Stays in this tab"/></label>
     <p className="peak-note">Tip: set the passphrase first, then drop the file. Try the playground download.</p>
    </div><div><h3>Integrity report</h3>{report.length?<ul className="peak-list report">{report.map((l,i)=><li key={i}>{l}</li>)}</ul>:<p>No file checked yet.</p>}</div></div>}
   {tab==="sync"&&<div>
     <h3>Offline edits, honest conflict</h3><p>Laptop and phone edit the same record offline. On reconnect, neither edit is silently lost. One becomes the live value, the other is kept as a conflict copy for manual merge.</p>
     <div className="peak-devices">
      <div className="peak-device"><strong>Laptop</strong><span>{step===0?"Online":"Offline edit"}</span><input aria-label="Laptop value" value={laptop} onChange={e=>setLaptop(e.target.value)} disabled={step>1}/></div>
      <div className="peak-device"><strong>Phone</strong><span>{step===0?"Online":"Offline edit"}</span><input aria-label="Phone value" value={phone} onChange={e=>setPhone(e.target.value)} disabled={step>1}/></div>
     </div>
     {step===0&&<button className="peak-btn dark" onClick={()=>setStep(1)}>Go offline and edit both</button>}
     {step===1&&<button className="peak-btn dark" onClick={()=>setStep(2)}>Reconnect both devices</button>}
     {step===2&&<div className="peak-conflict" role="status"><strong>Conflict copy kept.</strong><p>Live value: {laptop}. Conflict copy: {phone}. Nothing was overwritten silently.</p><div className="peak-row"><button className="peak-btn" onClick={()=>setKept(laptop)}>Keep laptop value</button><button className="peak-btn" onClick={()=>setKept(phone)}>Keep phone value</button><button className="peak-btn" onClick={()=>{setStep(0);setKept("")}}>Reset</button></div>{kept&&<p className="peak-msg">Merged by you. Final value: {kept}</p>}</div>}
   </div>}
  </div>
 </section>
}
