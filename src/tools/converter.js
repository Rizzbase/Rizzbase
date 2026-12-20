// Rizzbase converter engine. Browser only. Nothing is uploaded.
// Exact V1 format: Brainrot encoding, AES 256 GCM, PBKDF2 HMAC SHA256
// 600000 iterations, 36 byte header as additional data, 64 MiB limit.
export const MAX_INPUT = 10 * 1024 * 1024;
export const MAX_OUTPUT = 64 * 1024 * 1024;
const WORDS = ["rizz","skibidi","gyatt","sigma","ohio","aura","delulu","bussin","yeet","sus","based","slay","drip","mewing","goated","bet"];

function cleanName(s){return String(s||"records").replace(/[`"[\]]/g,"").split(".").pop().trim().slice(0,120)||"records"}
function recordId(row,i,used){let id=row&&typeof row==="object"&&(row.id??row._id);id=id==null?`row-${i+1}`:String(id);let base=id.slice(0,120)||`row-${i+1}`,n=2;while(used.has(id))id=`${base}-${n++}`;used.add(id);return id}
function toLobby(name,rows){const used=new Set(),yaps={};rows.forEach((r,i)=>{const data=r&&typeof r==="object"&&!Array.isArray(r)?r:{value:r};yaps[recordId(data,i,used)]=data});return{name:cleanName(name),rows:rows.length,yaps}}
export function projectFromLobbies(name,lobbies){
  const now=new Date().toISOString().replace(/\.\d{3}Z$/,"Z"),out={};
  lobbies.forEach((l,i)=>{const id=(i+1).toString(16).padStart(16,"0");out[id]={id,name:l.name,createdAt:now,yaps:l.yaps}});
  return{version:1,name:String(name||"Imported project").slice(0,256),createdAt:now,lobbies:out};
}
export function parseJSONInput(text){
  if(new Blob([text]).size>MAX_INPUT)throw new Error("Input is over the 10 MiB converter limit.");
  const data=JSON.parse(text);let lobbies=[];
  if(Array.isArray(data))lobbies=[toLobby("records",data)];
  else if(data&&typeof data==="object"){
    const arrays=Object.entries(data).filter(([,v])=>Array.isArray(v));
    if(arrays.length&&arrays.length===Object.keys(data).length)lobbies=arrays.map(([k,v])=>toLobby(k,v));
    else lobbies=[toLobby("records",[data])];
  }else lobbies=[toLobby("records",[{value:data}])];
  return{lobbies,skipped:[]};
}
function splitStatements(sql){
  const out=[];let cur="",q=null;
  for(let i=0;i<sql.length;i++){const c=sql[i];
    if(q){cur+=c;if(c===q){if(sql[i+1]===q){cur+=sql[++i]}else q=null}continue}
    if(c==="'"||c==='"'||c==="`"){q=c;cur+=c;continue}
    if(c===";" ){out.push(cur);cur="";continue}cur+=c}
  if(cur.trim())out.push(cur);return out;
}
function splitTop(s){const out=[];let cur="",q=null,depth=0;
  for(let i=0;i<s.length;i++){const c=s[i];
    if(q){cur+=c;if(c===q){if(s[i+1]===q){cur+=s[++i]}else q=null}continue}
    if(c==="'"||c==='"'){q=c;cur+=c;continue}
    if(c==="(")depth++;if(c===")")depth--;
    if(c===","&&depth===0){out.push(cur.trim());cur="";continue}cur+=c}
  if(cur.trim())out.push(cur.trim());return out}
function parseValue(v){v=v.trim();
  if(/^null$/i.test(v))return null;
  if(/^true$/i.test(v))return true;if(/^false$/i.test(v))return false;
  if(/^'([\s\S]*)'$/.test(v))return v.slice(1,-1).replace(/''/g,"'").replace(/\\'/g,"'").replace(/\\n/g,"\n").replace(/\\\\/g,"\\");
  if(/^"([\s\S]*)"$/.test(v))return v.slice(1,-1).replace(/""/g,'"');
  if(/^-?\d+$/.test(v)){const n=Number(v);return Number.isSafeInteger(n)?n:v}
  if(/^-?(\d+\.\d*|\.\d+)(e[+-]?\d+)?$/i.test(v))return Number(v);
  return v.replace(/^x'([0-9a-f]+)'$/i,"$1");
}
export function parseSQLInput(sql){
  if(new Blob([sql]).size>MAX_INPUT)throw new Error("Input is over the 10 MiB converter limit.");
  const tables=new Map(),skipped=[];
  const clean=sql.replace(/--[^\n]*/g,"").replace(/\/\*[\s\S]*?\*\//g,"");
  for(const raw of splitStatements(clean)){
    const s=raw.trim();if(!s)continue;
    let m=s.match(/^create\s+table\s+(?:if\s+not\s+exists\s+)?([`"\w.[\]]+)\s*\(([\s\S]*)\)\s*(?:engine|without|strict|;|$)/i)
      ||s.match(/^create\s+table\s+(?:if\s+not\s+exists\s+)?([`"\w.[\]]+)\s*\(([\s\S]*)\)/i);
    if(m){const cols=splitTop(m[2]).map(p=>p.trim().split(/\s+/)[0]).filter(c=>c&&!/^(primary|foreign|unique|check|constraint|key|index)$/i.test(c)).map(cleanName);
      const name=cleanName(m[1]);if(!tables.has(name))tables.set(name,{name,cols,rows:[]});else tables.get(name).cols=cols;continue}
    m=s.match(/^insert\s+(?:or\s+\w+\s+)?into\s+([`"\w.[\]]+)\s*(?:\(([^)]*)\))?\s*values\s*([\s\S]+)$/i);
    if(m){const name=cleanName(m[1]);if(!tables.has(name))tables.set(name,{name,cols:[],rows:[]});
      const t=tables.get(name),cols=m[2]?splitTop(m[2]).map(cleanName):t.cols;
      const groups=[];let depth=0,start=-1,q=null;const body=m[3];
      for(let i=0;i<body.length;i++){const c=body[i];
        if(q){if(c===q){if(body[i+1]===q)i++;else q=null}continue}
        if(c==="'"){q=c;continue}
        if(c==="("){if(depth===0)start=i;depth++}
        if(c===")"){depth--;if(depth===0&&start>=0){groups.push(body.slice(start+1,i));start=-1}}}
      for(const g of groups){const vals=splitTop(g).map(parseValue),row={};
        vals.forEach((v,i)=>row[cols[i]||`column_${i+1}`]=v);t.rows.push(row)}
      continue}
    skipped.push(s.slice(0,60).replace(/\s+/g," "));
  }
  const lobbies=[...tables.values()].filter(t=>t.rows.length||t.cols.length).map(t=>toLobby(t.name,t.rows));
  if(!lobbies.length)throw new Error("No CREATE TABLE or INSERT data found. Paste a SQLite or MySQL style dump.");
  return{lobbies,skipped};
}
export function encodeBrainrot(bytes){const w=new Array(bytes.length*2);for(let i=0;i<bytes.length;i++){w[i*2]=WORDS[bytes[i]>>4];w[i*2+1]=WORDS[bytes[i]&15]}return w.join(" ")+"\n"}
export async function sealProject(project,passphrase){
  if(!passphrase)throw new Error("Set a passphrase first. There is no recovery.");
  const subtle=globalThis.crypto.subtle,enc=new TextEncoder();
  const salt=crypto.getRandomValues(new Uint8Array(16)),nonce=crypto.getRandomValues(new Uint8Array(12));
  const header=new Uint8Array(36);header.set([0x52,0x49,0x5a,0x5a,1,1,0,0]);header.set(salt,8);header.set(nonce,24);
  const base=await subtle.importKey("raw",enc.encode(passphrase),"PBKDF2",false,["deriveKey"]);
  const key=await subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},base,{name:"AES-GCM",length:256},false,["encrypt"]);
  const sealed=new Uint8Array(await subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:header,tagLength:128},key,enc.encode(JSON.stringify(project))));
  const envelope=new Uint8Array(36+sealed.length);envelope.set(header);envelope.set(sealed,36);
  const text=encodeBrainrot(envelope);
  if(enc.encode(text).length>MAX_OUTPUT)throw new Error("Output is over the 64 MiB .rizz limit. Split the import.");
  return text;
}
export async function openRizzText(text,passphrase){
  const tokens=text.split(/\s+/).filter(Boolean),bytes=new Uint8Array(tokens.length/2);
  for(let i=0;i<bytes.length;i++){const hi=WORDS.indexOf(tokens[i*2]),lo=WORDS.indexOf(tokens[i*2+1]);if(hi<0||lo<0)throw new Error("Invalid .rizz word");bytes[i]=(hi<<4)|lo}
  const header=bytes.slice(0,36),salt=header.slice(8,24),nonce=header.slice(24,36),enc=new TextEncoder(),subtle=crypto.subtle;
  const base=await subtle.importKey("raw",enc.encode(passphrase),"PBKDF2",false,["deriveKey"]);
  const key=await subtle.deriveKey({name:"PBKDF2",hash:"SHA-256",salt,iterations:600000},base,{name:"AES-GCM",length:256},false,["decrypt"]);
  const plain=await subtle.decrypt({name:"AES-GCM",iv:nonce,additionalData:header,tagLength:128},key,bytes.slice(36));
  return JSON.parse(new TextDecoder().decode(plain));
}
