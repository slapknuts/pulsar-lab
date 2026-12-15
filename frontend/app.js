const $ = (s, r = document) => r.querySelector(s);
const AC = window.AudioContext || window.webkitAudioContext;
const ctx = new AC();
const STEM_COLORS = { vocals:"#ff5d8f", drums:"#ff9e3d", bass:"#9b7bff", other:"#2fd6c6" };

let job = null;
let activeSource = null;
let lastFocus = null;
let previewBuf = null;
const buffers = {};
const regions = {};
const audios = [];   // native <audio> per stem, for reliable playback

function stopBuffer(){ if(activeSource){ try{activeSource.stop();}catch(e){} activeSource=null; } }
function stopAll(){
  stopBuffer();
  audios.forEach(a=>{ try{ a.pause(); a.currentTime=0; }catch(e){} });
}
function playBuffer(buf, start=0, dur=null){
  stopAll();
  const s = ctx.createBufferSource();
  s.buffer = buf; s.connect(ctx.destination);
  if(dur!=null) s.start(0, start, dur); else s.start(0, start);
  activeSource = s; s.onended = () => { if(activeSource===s) activeSource=null; };
}
async function decode(url){
  const r = await fetch(url); if(!r.ok) throw new Error("fetch "+r.status);
  return await ctx.decodeAudioData(await r.arrayBuffer());
}

function drawWave(canvas, buf, color){
  const c=canvas.getContext("2d"), dpr=window.devicePixelRatio||1;
  const W=canvas.width=Math.max(1,Math.floor(canvas.clientWidth*dpr));
  const H=canvas.height=Math.max(1,Math.floor(canvas.clientHeight*dpr));
  c.clearRect(0,0,W,H);
  const data=buf.getChannelData(0), step=Math.max(1,Math.floor(data.length/W)), mid=H/2;
  c.fillStyle=color;
  for(let x=0;x<W;x++){
    let mn=1,mx=-1,base=x*step;
    for(let i=0;i<step;i++){const v=data[base+i]||0;if(v<mn)mn=v;if(v>mx)mx=v;}
    const y1=mid+mn*mid*0.92,y2=mid+mx*mid*0.92;
    c.fillRect(x,y1,1,Math.max(1,y2-y1));
  }
}
function drawRegion(canvas, buf, reg, color){
  const c=canvas.getContext("2d"), dpr=window.devicePixelRatio||1;
  const W=canvas.width=Math.max(1,Math.floor(canvas.clientWidth*dpr));
  const H=canvas.height=Math.max(1,Math.floor(canvas.clientHeight*dpr));
  c.clearRect(0,0,W,H);
  if(!reg) return;
  const x1=(reg.start/buf.duration)*W, x2=(reg.end/buf.duration)*W;
  c.fillStyle=color+"33"; c.fillRect(x1,0,x2-x1,H);
  c.strokeStyle=color; c.lineWidth=2*dpr; c.strokeRect(x1+1,1,Math.max(0,x2-x1-2),H-2);
}

function makeStem(name, url){
  const color = STEM_COLORS[name] || "#41e0a3";
  const el = document.createElement("div"); el.className="stem";
  el.innerHTML = `
    <div class="top">
      <div class="name" style="color:${color}">${name.toUpperCase()}</div>
      <div class="ctrls">
        <button data-a="play">▶ play</button>
        <button data-a="stop">■</button>
        <button data-a="preview" class="acc">▶ focus</button>
        <button data-a="set">set focus</button>
      </div>
    </div>
    <div class="wavewrap"><canvas class="wave"></canvas><canvas class="over"></canvas></div>
    <div class="reg">loading…</div>`;
  $("#stems").appendChild(el);
  const wave=el.querySelector(".wave"), over=el.querySelector(".over"), reglabel=el.querySelector(".reg");

  // native audio element = the reliable playback path (decodes what Web Audio won't)
  const audioEl = new Audio(); audioEl.src = url; audioEl.preload = "none"; audios.push(audioEl);
  audioEl.addEventListener("error", ()=>{ reglabel.textContent="audio load error for this stem"; });

  // decoded buffer = for the waveform + precise region preview
  decode(url).then(buf=>{
    buffers[name]=buf; drawWave(wave,buf,color); drawRegion(over,buf,null,color);
    reglabel.textContent="drag on the waveform to select a region";
  }).catch(e=>{ reglabel.textContent="waveform decode failed ("+e.message+") — play still works"; });

  let dragging=false, sx=0;
  const xToTime=(clientX)=>{
    const buf=buffers[name]; if(!buf) return 0;
    const rect=over.getBoundingClientRect();
    return Math.min(buf.duration, Math.max(0, ((clientX-rect.left)/rect.width)*buf.duration));
  };
  over.addEventListener("pointerdown",e=>{ if(!buffers[name])return; e.preventDefault(); dragging=true; sx=xToTime(e.clientX); over.setPointerCapture(e.pointerId); });
  over.addEventListener("pointermove",e=>{
    if(!dragging)return;
    const t=xToTime(e.clientX);
    const reg={start:Math.min(sx,t),end:Math.max(sx,t)}; regions[name]=reg;
    drawRegion(over,buffers[name],reg,color);
    reglabel.textContent=`region  ${reg.start.toFixed(2)}s – ${reg.end.toFixed(2)}s  (${(reg.end-reg.start).toFixed(2)}s)`;
  });
  const end=()=>{dragging=false;};
  over.addEventListener("pointerup",end); over.addEventListener("pointercancel",end);

  el.querySelectorAll("button").forEach(b=>b.addEventListener("click", async ()=>{
    const a=b.dataset.a;
    // playback via <audio> — call play() directly on the tap, no awaits before it
    if(a==="play"){
      const pb=buffers[name];
      if(pb){ if(ctx.state==="suspended"){ try{ await ctx.resume(); }catch(e){} } playBuffer(pb,0); }   // instant, from RAM
      else { stopAll(); audioEl.currentTime=0; audioEl.play().catch(err=>{ reglabel.textContent="still loading — try again in a moment"; }); }
      return;
    }
    if(a==="stop"){ stopAll(); return; }
    // buffer-based actions need the AudioContext running
    const buf=buffers[name];
    if(!buf){ reglabel.textContent="still decoding this stem — try again in a moment"; return; }
    if(ctx.state==="suspended"){ try{ await ctx.resume(); }catch(e){} }
    const reg=regions[name];
    if(a==="preview"){ if(reg) playBuffer(buf,reg.start,reg.end-reg.start); else reglabel.textContent="select a region first"; return; }
    if(a==="set"){
      if(!reg){ reglabel.textContent="select a region first"; return; }
      const payload={ id:job, stem:name, start:+reg.start.toFixed(3), end:+reg.end.toFixed(3) };
      const r=await fetch("/focus",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
      const out=await r.json();
      lastFocus=payload; $("#focusout").hidden=false;
      $("#focusjson").textContent=JSON.stringify(out.focus,null,2); $("#results").hidden=true;
    }
  }));
}

$("#analyze").addEventListener("click", async ()=>{
  if(!lastFocus) return;
  if(ctx.state==="suspended"){ try{ await ctx.resume(); }catch(e){} }
  const btn=$("#analyze"); btn.disabled=true; const label=btn.textContent; btn.textContent="analyzing…";
  try{
    const r=await fetch("/analyze",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(lastFocus)});
    const d=await r.json();
    if(!r.ok) throw new Error(d.error||("http "+r.status));
    $("#fp").textContent=JSON.stringify(d.fingerprint,null,2);
    $("#patchjson").textContent=JSON.stringify(d.patch,null,2);
    $("#dlpatch").href="data:application/json,"+encodeURIComponent(JSON.stringify(d.patch,null,2));
    previewBuf=await decode(d.preview);
    $("#results").hidden=false;
  }catch(e){ $("#fp").textContent="error: "+e.message; $("#results").hidden=false; }
  finally{ btn.disabled=false; btn.textContent=label; }
});
$("#playpreview").addEventListener("click", async ()=>{ if(ctx.state==="suspended"){try{await ctx.resume();}catch(e){}} if(previewBuf) playBuffer(previewBuf,0); });
$("#stoppreview").addEventListener("click", stopAll);

const fileEl=$("#file"), goEl=$("#go"), statusEl=$("#status");
fileEl.addEventListener("change",()=>{ goEl.disabled=!fileEl.files.length; });
goEl.addEventListener("click", async ()=>{
  const f=fileEl.files[0]; if(!f) return;
  goEl.disabled=true; statusEl.className="status";
  statusEl.textContent="separating stems… (first run downloads the model; can take a minute)";
  resetStems();
  try{
    const fd=new FormData(); fd.append("file",f);
    const r=await fetch("/separate",{method:"POST",body:fd});
    const data=await r.json();
    if(!r.ok) throw new Error(data.error||("http "+r.status));
    showStems(data); statusEl.textContent="done · job "+job;
  }catch(e){ statusEl.className="status err"; statusEl.textContent="error: "+e.message; }
  finally{ goEl.disabled=false; }
});

function resetStems(){
  stopAll();
  $("#stems").innerHTML=""; $("#focusout").hidden=true;
  for(const k in buffers) delete buffers[k]; for(const k in regions) delete regions[k];
  audios.length=0;
}
function showStems(data){
  job=data.id;
  ["vocals","drums","bass","other"].forEach(n=>{ if(data.stems[n]) makeStem(n,data.stems[n]); });
}

// ---- Stage 0: generate a reference with ACE Music V1 Flash ----
let genSid=null, genSince=0, genTimer=null, genOpts=null;
const genBtn=$("#generate"), genStatus=$("#genstatus"), aceState=$("#acestate");

async function checkAce(){
  try{
    const d=await (await fetch("/ace/status")).json();
    if(!d.available){ aceState.className="pill bad"; aceState.textContent="offline"; aceState.title=d.error||""; genBtn.disabled=true; return; }
    const ready=d.readiness==="ready";
    aceState.className="pill "+(ready?"ok":""); aceState.textContent=ready?(d.busy?"busy":"ready"):(d.readiness||"loading");
    genBtn.disabled=!ready;
    if(!ready) setTimeout(checkAce,4000);
  }catch(e){ aceState.className="pill bad"; aceState.textContent="offline"; genBtn.disabled=true; }
}
$("#instrumental").addEventListener("change",e=>{ $("#lyrics").hidden=e.target.checked; });

genBtn.addEventListener("click", async ()=>{
  const val=id=>$(id).value.trim();
  genOpts={ caption:val("#caption"), instrumental:$("#instrumental").checked, lyrics:val("#lyrics"),
    duration:+val("#duration")||45, bpm:val("#bpm")||null, keyscale:val("#keyscale")||null,
    seed:val("#seed")===""?null:+val("#seed"), score:$("#wantscore").checked };
  if(!genOpts.caption){ genStatus.className="status err"; genStatus.textContent="describe the track first"; return; }
  genBtn.disabled=true; genStatus.className="status"; genStatus.textContent="starting…";
  $("#genresult").hidden=true; $("#genaudio").removeAttribute("src");
  try{
    const r=await fetch("/generate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(genOpts)});
    const d=await r.json(); if(!r.ok) throw new Error(d.error||("http "+r.status));
    genSid=d.sid; genSince=0; $("#stopgen").hidden=false; pollGen();
  }catch(e){ genStatus.className="status err"; genStatus.textContent="error: "+e.message; genBtn.disabled=false; }
});

let genPlan=null;
async function pollGen(){
  clearTimeout(genTimer);
  try{
    const r=await fetch(`/generate/${genSid}?since=${genSince}`); const d=await r.json();
    if(!r.ok) throw new Error(d.error||("http "+r.status));
    genSince=d.next;
    if(d.plan) genPlan=d.plan;
    const bits=[d.status];
    if(d.stage) bits.push("stage: "+d.stage);
    if(d.audio_seconds) bits.push(d.audio_seconds+"s of audio");
    if(genPlan) bits.push(`${genPlan.bpm||"?"} bpm · ${genPlan.keyscale||"?"} · ${Math.round(genPlan.duration||0)}s`);
    genStatus.className="status"; genStatus.textContent=bits.join("  ·  ");
    if(d.messages) genStatus.textContent+="  ·  "+d.messages.join(" / ");
    if(d.status==="complete"){ finishGen(); return; }
    if(d.status==="failed"||d.status==="stopped"){ genStatus.className="status err"; genStatus.textContent="generation "+d.status+(d.messages?": "+d.messages.join(" / "):""); endGen(); return; }
  }catch(e){ genStatus.textContent="waiting on ACE… ("+e.message+")"; }
  genTimer=setTimeout(pollGen,1500);
}
function endGen(){ genBtn.disabled=false; $("#stopgen").hidden=true; }
function finishGen(){
  endGen();
  $("#genaudio").src=`/generate/${genSid}/audio.wav`;
  $("#genplan").textContent=genPlan?JSON.stringify({bpm:genPlan.bpm,key:genPlan.keyscale,time:genPlan.timesignature,seconds:Math.round(genPlan.duration||0)},null,1):"";
  $("#genresult").hidden=false;
  genStatus.textContent="done · listen, then separate it (or generate again)";
}
$("#stopgen").addEventListener("click", async ()=>{
  if(!genSid) return;
  try{ await fetch(`/generate/${genSid}/stop`,{method:"POST"}); }catch(e){}
  genStatus.textContent="stopping…";   // the next poll reports "stopped"
});

$("#genseparate").addEventListener("click", async ()=>{
  if(!genSid) return;
  const btn=$("#genseparate"); btn.disabled=true;
  statusEl.className="status"; statusEl.textContent="separating the generated track… (Demucs, can take a minute)";
  resetStems();
  try{
    const r=await fetch(`/generate/${genSid}/separate`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({caption:genOpts&&genOpts.caption,seed:genOpts&&genOpts.seed})});
    const d=await r.json(); if(!r.ok) throw new Error(d.error||("http "+r.status));
    showStems(d);
    statusEl.textContent="done · job "+job+(d.score?" · score saved (score.abc)":"");
    $("#stems").scrollIntoView({behavior:"smooth"});
  }catch(e){ statusEl.className="status err"; statusEl.textContent="error: "+e.message; }
  finally{ btn.disabled=false; }
});

checkAce();
