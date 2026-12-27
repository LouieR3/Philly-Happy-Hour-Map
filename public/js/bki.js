// BKI Challenge: tournament desk for the Brendan Kain Invitational (bki.html).
// Everything is saved in this browser only (localStorage); there is no server call.
const DEFAULT_PLAYERS = ["Louie","Ben","Rory","Brendan","James","Brian","Sean","John","Josh","TJ"];
const CHARACTERS = [
"Banjo & Kazooie","Bayonetta","Bowser","Bowser Jr.","Byleth","Captain Falcon","Chrom","Cloud","Corrin","Daisy","Dark Pit","Dark Samus","Diddy Kong","Donkey Kong","Dr. Mario","Duck Hunt","Falco","Fox","Ganondorf","Greninja","Hero","Ice Climbers","Ike","Incineroar","Inkling","Isabelle","Jigglypuff","Joker","Kazuya","Ken","King Dedede","King K. Rool","Kirby","Link","Little Mac","Lucario","Lucas","Lucina","Luigi","Mario","Marth","Mega Man","Meta Knight","Mewtwo","Mii Brawler","Mii Gunner","Mii Swordfighter","Min Min","Mr. Game & Watch","Ness","Olimar","Pac-Man","Palutena","Peach","Pichu","Pikachu","Piranha Plant","Pit","Pokémon Trainer","Pyra / Mythra","R.O.B.","Richter","Ridley","Robin","Rosalina & Luma","Roy","Ryu","Samus","Sephiroth","Sheik","Shulk","Simon","Snake","Sonic","Sora","Steve","Terry","Toon Link","Villager","Wario","Wii Fit Trainer","Wolf","Yoshi","Young Link","Zelda","Zero Suit Samus"
].map(x=>x.trim()).filter(Boolean);
const CHAR_COLORS = ["#d45c4d","#477eaa","#b68b4b","#7c65ad","#4b9a76","#b85f8c","#9a9b4d","#5c8c9b"];
const $ = id => document.getElementById(id);
const STORAGE_KEY = "bki-challenge-site-v1";
const HISTORICAL = [
 {id:"bki-2018",title:"BKI — December 2018",date:"December 2018",era:"Original Era",kind:"podium",placements:[{place:1,name:"Louie"},{place:2,name:"Ben"},{place:3,name:"Rory"},{place:4,name:"Brendan"}]},
 {id:"bki-summer-2025",title:"BKI Summer 2025",date:"June 21, 2025",era:"Prize Pot Era",kind:"table",placements:[
  {place:1,name:"Ben",record:"5–1",notes:"Defeated Louie twice in finals"},{place:2,name:"Louie",record:"3–2",notes:"Undefeated in Swiss rounds"},{place:3,name:"Rory",record:"2–2",notes:"Beat Patch in placement match"},{place:4,name:"Patch",record:"2–2",notes:"Lost to Rory in placement match"},{place:5,name:"Brendan",record:"1–2",notes:"Win over Kyle"},{place:6,name:"John",record:"1–2",notes:"Win via bye"},{place:7,name:"Kyle",record:"0–2",notes:"Last place"}]},
 {id:"bki-winter-2026",title:"BKI Winter",date:"January 3, 2026",era:"Prize Pot Era",kind:"table",placements:[
  {place:1,name:"Louie",record:"4–0"},{place:2,name:"Ben",record:"3–2"},{place:3,name:"Rory",record:"2–2"},{place:4,name:"Brendan",record:"2–2"},{place:6,name:"John",record:"1–2"},{place:6,name:"Lenny",record:"1–2"},{place:7,name:"TJ",record:"0–2"},{place:8,name:"Patch",record:"1–2",notes:"DQ"},{place:9,name:"Josh",record:"0–1",notes:"DQ"}]}
];
let state = loadState() || freshState();
function freshState(){return {eventName:"BKI Smash Challenge",format:"bo1",players:DEFAULT_PLAYERS.map((name,i)=>({id:"p"+(i+1),name,seed:i+1,active:true,wins:0,losses:0,byes:0,character:""})),round:0,currentRound:null,roundHistory:[],finished:false,completedAt:null,archives:[],historyEdits:{}};}
// 2026-12-24: every saved or imported event passes through here. It gives each match an id
// (older saves have none, so results could not be entered) and turns duplicate seeds into 1..n.
// Returns null when the data is not a BKI event.
function normalizeState(x){
 if(!x||!Array.isArray(x.players)||!Array.isArray(x.archives))return null;
 if(!x.players.every(p=>p&&p.id)||!x.archives.every(e=>e&&Array.isArray(e.placements)))return null;
 let s={...freshState(),...x};
 if(!Array.isArray(s.roundHistory))return null;
 let ids=new Set(s.players.map(p=>p.id)), rounds=[...s.roundHistory,s.currentRound].filter(Boolean);
 if(!rounds.every(r=>Array.isArray(r.matches)&&r.matches.every(m=>ids.has(m.p1Id)&&(m.bye||ids.has(m.p2Id)))))return null;
 s.round=Number(s.round)||0;
 s.players.forEach(p=>{["seed","wins","losses","byes"].forEach(k=>p[k]=Number(p[k])||0);if(p.losses>=2)p.active=true;});
 s.players.sort((a,b)=>a.seed-b.seed).forEach((p,i)=>p.seed=i+1);
 rounds.forEach(r=>r.matches.forEach(m=>{if(!m.id)m.id=newMatchId();}));
 // 2026-12-27: historyEdits holds hand edits to the built-in events, keyed by their id.
 s.historyEdits=Object.fromEntries(Object.entries(s.historyEdits||{}).filter(([,e])=>e&&Array.isArray(e.placements)));
 [...s.archives,...Object.values(s.historyEdits)].forEach(e=>e.placements.forEach(p=>p.place=Number(p.place)||0));
 return s;
}
function newMatchId(){return "m"+Date.now().toString(36)+Math.random().toString(36).slice(2,8);}
function newMatch(a,b){return {id:newMatchId(),p1Id:a.id,p2Id:b.id,winnerId:null,p1Character:a.character||"",p2Character:b.character||""};}
function byeMatch(p){return {id:newMatchId(),p1Id:p.id,p2Id:null,winnerId:p.id,bye:true,p1Character:p.character||"",p2Character:""};}
function loadState(){try{return normalizeState(JSON.parse(localStorage.getItem(STORAGE_KEY)));}catch(e){return null;}}
function save(){localStorage.setItem(STORAGE_KEY,JSON.stringify(state));}
function player(id){return state.players.find(p=>p.id===id);}
function activePlayers(){return state.players.filter(p=>p.active&&p.losses<2);}
function playedMatches(){return state.roundHistory.flatMap(r=>r.matches||[]).concat(state.currentRound?.matches||[]).filter(m=>m.winnerId&&m.p2Id);}
function opponentKey(a,b){return [a,b].sort().join("|");}
function hasPlayed(a,b){return playedMatches().some(m=>opponentKey(m.p1Id,m.p2Id)===opponentKey(a,b));}
function opponentsWins(id){return playedMatches().reduce((n,m)=>{if(m.p1Id===id)n+=player(m.p2Id)?.wins||0;if(m.p2Id===id)n+=player(m.p1Id)?.wins||0;return n;},0);}
function standings(){return [...state.players].sort((a,b)=>Number(b.active&&b.losses<2)-Number(a.active&&a.losses<2)||b.wins-a.wins||a.losses-b.losses||opponentsWins(b.id)-opponentsWins(a.id)||a.seed-b.seed);}
function allMatchesDone(){return !!state.currentRound&&state.currentRound.matches.every(m=>m.winnerId||m.bye);}
function currentRoundMatches(){return state.currentRound?.matches||[];}
function makePairings(){
 let pool=activePlayers().slice();
 if(pool.length<=1)return {matches:[],bye:null};
 // Exhaustive small-field pairing search. Prefer same W-L records and avoid rematches.
 let best=null;
 function search(left,pairs,cost,bye){
  if(!left.length){if(!best||cost<best.cost)best={pairs:[...pairs],cost,bye};return;}
  let a=left[0];
  for(let i=1;i<left.length;i++){
   let b=left[i], rematch=hasPlayed(a.id,b.id);
   let c=cost+(rematch?10000:0)+Math.abs(a.losses-b.losses)*500+Math.abs(a.wins-b.wins)*30+Math.abs(a.seed-b.seed)*0.01;
   if(best&&c>=best.cost)continue;
   search(left.filter((_,idx)=>idx!==0&&idx!==i),[...pairs,[a,b]],c,bye);
  }
 }
 if(pool.length%2===0)search(pool,[],0,null);
 else{
  for(const candidate of pool){
   const rest=pool.filter(p=>p.id!==candidate.id);
   const byePenalty=(candidate.byes>0?100000:0)+candidate.wins*1000+(10-candidate.seed)*0.01;
   search(rest,[],byePenalty,candidate.id);
  }
 }
 let matches=(best?.pairs||[]).map(([a,b])=>newMatch(a,b));
 if(best?.bye){let bp=player(best.bye);bp.byes++;bp.wins++;matches.unshift(byeMatch(bp));}
 return {matches,bye:best?.bye||null};
}
// Seeded opener: top half of the seeds against bottom half (1v6, 2v7, ... for ten).
function openerPairs(){
 const seeded=activePlayers().sort((a,b)=>a.seed-b.seed), half=Math.ceil(seeded.length/2);
 const first=seeded.slice(0,half), second=seeded.slice(half);
 return {pairs:second.map((p,i)=>[first[i],p]),bye:first.length>second.length?first[first.length-1]:null};
}
function generateRound(){
 if(state.finished)return;
 if(state.currentRound&&!allMatchesDone()){alert("Enter every result in the current round first.");return;}
 if(state.currentRound){state.roundHistory.push(state.currentRound);state.currentRound=null;}
 let alive=activePlayers();
 if(alive.length<=1){finishTournament(true);return;}
 state.round++;
 let matches;
 if(state.round===1){
  const {pairs,bye}=openerPairs();
  matches=pairs.map(([a,b])=>newMatch(a,b));
  if(bye){bye.byes++;bye.wins++;matches.push(byeMatch(bye));}
 } else {
  matches=makePairings().matches;
 }
 state.currentRound={number:state.round,createdAt:new Date().toISOString(),matches};
 save();render();
}
function isOut(p){return p.losses>=2;}
function statusOf(p){return isOut(p)?"Eliminated":!p.active?"Dropped":"Active";}
function bySeed(){return [...state.players].sort((a,b)=>a.seed-b.seed);}
function renderRoster(){
 const off=state.finished?"disabled":"";
 $("rosterList").innerHTML=bySeed().map(p=>{let id=escapeHtml(p.id),name=escapeHtml(p.name),out=isOut(p);
  return `<div class="roster-row ${p.active&&!out?"":"is-dropped"}" data-player="${id}">
  <button type="button" class="drag-handle" data-handle="${id}" aria-label="Move ${name}, seed ${p.seed}. Drag, or use the up and down arrow keys." title="Drag to reorder" ${off}>⠿</button>
  <span class="seed-tag">${p.seed}</span><input class="name-input" aria-label="Player name" value="${name}" data-name="${id}" ${off}>
  <button type="button" class="drop-btn ${p.active||out?"":"dropped"}" data-drop="${id}" ${out?"disabled":off}>${out?"Out":p.active?"Drop":"Rejoin"}</button></div>`;}).join("");
}
// Seeds are always the order of the list, so they can never repeat or skip a number.
function setSeedOrder(ids){ids.forEach((id,i)=>{let p=player(id);if(p)p.seed=i+1;});save();render();}
function renderStandings(){
 $("standingsBody").innerHTML=standings().map((p,i)=>{let status=statusOf(p);return `<tr><td class="rank">${i+1}</td><td><strong>${escapeHtml(p.name)}</strong></td><td class="record">${p.wins}–${p.losses}</td><td><span class="status-text ${status.toLowerCase()}">${status}</span></td></tr>`;}).join("");
}
function renderRoundIntro(){
 let alive=activePlayers(), text;
 if(state.finished)text="This event is saved in History.";
 else if(!state.round){
  let {pairs,bye}=openerPairs();
  text=pairs.length?`Round 1 follows the seed order: ${pairs.map(([a,b])=>`${a.seed} vs ${b.seed}`).join(", ")}${bye?`, and seed ${bye.seed} gets a bye`:""}.`:"Add at least two players to start.";
 }
 else if(alive.length===1&&allMatchesDone())text=`🏆 ${alive[0].name} is the last one standing. Finish the tournament to save it to History.`;
 else text="Players are paired by similar records, and rematches are avoided where possible.";
 $("roundIntro").textContent=text;
}
function characterBadge(name){
 let idx=Math.max(0,CHARACTERS.indexOf(name));let initials=name?name.replace(/[^A-Za-z0-9]/g,"").slice(0,2).toUpperCase():"—";
 return `<span class="fighter-icon" style="--c1:${CHAR_COLORS[idx%CHAR_COLORS.length]};--c2:#18251c">${initials}</span>`;
}
function characterSelect(match,side){
 let id=side==="p1"?match.p1Id:match.p2Id, key=side+"Character", chosen=match[key]||"";
 return `<div class="character-control">${characterBadge(chosen)}<select data-character="${side}" data-match="${match.id}"><option value="">Select character…</option>${CHARACTERS.map(c=>`<option ${c===chosen?"selected":""} value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}</select></div>`;
}
function renderMatches(){
 let round=state.currentRound;
 $("roundHeading").textContent=round?`Round ${round.number}`:`Round ${state.round+1}`;
 let total=round?.matches.length||0, done=round?.matches.filter(m=>m.winnerId||m.bye).length||0;
 $("roundProgress").textContent=round?`${done} / ${total} complete`:"Not started";
 if(!round){$("matchList").className="match-list empty-state";$("matchList").textContent=state.finished?"Tournament completed. Start a new event from Settings when you're ready.":"Generate the opening round when the roster is ready.";return;}
 $("matchList").className="match-list";
 $("matchList").innerHTML=round.matches.map((m,i)=>{
  if(m.bye){let p=player(m.p1Id);return `<div class="bye-card">BYE · ${escapeHtml(p?.name||"Player")} receives a bye win this round.</div>`;}
  let a=player(m.p1Id),b=player(m.p2Id),locked=!!m.winnerId||state.finished;
  let format=state.format==="bo3"?"Best of 3":state.format==="early-bo1"&&activePlayers().length<=4?"Best of 3":"Best of 1";
  return `<article class="match-card" data-match-card="${m.id}">
   <div class="match-number">MATCH ${i+1} · ${format}</div>
   <div class="fighter-side"><div class="fighter-name">${escapeHtml(a?.name||"Unknown")} <span class="fighter-seed">#${a?.seed??"?"}</span></div>${characterSelect(m,"p1")}</div>
   <div class="versus">VS</div>
   <div class="fighter-side right"><div class="fighter-name">${escapeHtml(b?.name||"Unknown")} <span class="fighter-seed">#${b?.seed??"?"}</span></div>${characterSelect(m,"p2")}</div>
   <div class="result-control">${m.winnerId?`<span class="match-result">✓ ${escapeHtml(player(m.winnerId)?.name||"Winner")} wins · ${escapeHtml(m.p1Character||"No character")} / ${escapeHtml(m.p2Character||"No character")}</span><button class="text-button" data-undo="${m.id}" ${state.finished?"disabled":""}>Undo result</button>`:`<select data-winner="${m.id}" ${locked?"disabled":""}><option value="">Select match winner…</option><option value="${m.p1Id}">${escapeHtml(a?.name||"Player 1")} wins</option><option value="${m.p2Id}">${escapeHtml(b?.name||"Player 2")} wins</option></select><span class="helper">Choose both characters, then enter winner.</span>`}</div>
  </article>`;
 }).join("");
}
// Built-in events (with any hand edits) plus the ones saved or added in this browser, oldest first.
function historyEntries(){return [...HISTORICAL.map(e=>state.historyEdits[e.id]||e),...state.archives].sort((a,b)=>dateValue(a)-dateValue(b));}
// Reads "June 21, 2025", "December 2018" or "2019". Safari cannot parse a month with no day.
const MONTHS=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function dateValue(e){
 let text=String(e.date||"").toLowerCase(), year=text.match(/\b(19|20)\d\d\b/);
 if(!year)return Date.parse(e.completedAt)||0;
 let month=MONTHS.findIndex(m=>new RegExp("\\b"+m).test(text)), day=text.match(/\b([0-3]?\d)(st|nd|rd|th)?\b/);
 return new Date(Number(year[0]),Math.max(0,month),day?Number(day[1]):1).getTime();
}
function renderHistory(){
 let entries=historyEntries();
 $("historyList").innerHTML=entries.map(e=>{
  let placements=e.placements||[];
  let table=e.kind==="table"||e.placements?.some(p=>p.record||p.notes);
  return `<article class="history-card"><div class="history-top"><div><div class="era">${escapeHtml(e.era||"Prize Pot Era")}</div><h3>${escapeHtml(e.title)}</h3></div><span class="date">${escapeHtml(e.date||formatDate(e.completedAt))}</span></div>
   ${table?`<div class="table-wrap history-table"><table><thead><tr><th>Place</th><th>Player</th><th>Record</th><th>Notes</th></tr></thead><tbody>${placements.map(p=>`<tr><td class="rank">${p.place}</td><td><strong>${escapeHtml(p.name)}</strong></td><td>${escapeHtml(p.record||"—")}</td><td class="notes">${escapeHtml(p.notes||"")}</td></tr>`).join("")}</tbody></table></div>`:`<div class="podium">${placements.map(p=>`<div class="podium-item"><span class="place">${medal(p.place)} ${p.place}${ordinal(p.place)}</span><strong>${escapeHtml(p.name)}</strong></div>`).join("")}</div>`}
   ${e.summary?`<p class="helper">${escapeHtml(e.summary)}</p>`:""}
   <div class="history-actions"><button type="button" class="button button-quiet" data-edit="${escapeHtml(e.id)}">Edit</button>${isBuiltIn(e.id)?(state.historyEdits[e.id]?`<button type="button" class="text-button" data-reset="${escapeHtml(e.id)}">Reset to original</button>`:""):`<button type="button" class="text-button" data-delete="${escapeHtml(e.id)}">Delete</button>`}</div></article>`;
 }).join("");
}
function isBuiltIn(id){return HISTORICAL.some(e=>e.id===id);}
function allHistoricalRows(){return historyEntries().flatMap(e=>e.placements||[]);}
function renderLeaderboard(){
 let map={};allHistoricalRows().forEach(p=>{let x=map[p.name]||(map[p.name]={name:p.name,titles:0,podiums:0,events:0});x.events++;if(p.place===1)x.titles++;if(p.place<=3)x.podiums++;});
 $("leaderboardBody").innerHTML=Object.values(map).sort((a,b)=>b.titles-a.titles||b.podiums-a.podiums||b.events-a.events||a.name.localeCompare(b.name)).map((p,i)=>`<tr><td class="rank">${i+1}</td><td><strong>${escapeHtml(p.name)}</strong></td><td>${p.titles}</td><td>${p.podiums}</td><td>${p.events}</td></tr>`).join("");
}
function render(){renderRoster();renderBoard();}
// Everything except the roster, so saving a name does not rebuild the row being clicked or dragged.
function renderBoard(){
 $("eventTitle").textContent=state.eventName;$("headerStatus").textContent=state.finished?"Event archived":"Tournament desk";
 $("activeCount").textContent=activePlayers().length;$("roundNumber").textContent=state.round||"—";
 $("matchesPlayed").textContent=playedMatches().length;$("leader").textContent=standings()[0]?.name||"—";
 $("tournamentStatus").textContent=state.finished?"Completed":state.round?"In progress":"Ready to start";
 $("generateRoundBtn").disabled=state.finished||!!state.currentRound&&!allMatchesDone()||activePlayers().length<=1;
 $("generateRoundBtn").textContent=state.round?"Generate next round":"Generate round 1";
 $("finishTournamentBtn").disabled=state.finished||!state.players.some(p=>p.wins||p.losses)||!!state.currentRound&&!allMatchesDone();
 renderRoundIntro();renderStandings();renderMatches();renderHistory();renderLeaderboard();
 $("eventNameInput").value=state.eventName;$("matchFormat").value=state.format;
 document.querySelectorAll(".nav-btn").forEach(b=>b.classList.toggle("active",b.dataset.tab===document.querySelector(".tab-panel.active")?.id?.replace("tab-","")));
}
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function medal(n){return n===1?"🥇":n===2?"🥈":n===3?"🥉":"🏅";}function ordinal(n){return n===1?"st":n===2?"nd":n===3?"rd":"th";}
function formatDate(d){return new Date(d||Date.now()).toLocaleDateString("en-US",{year:"numeric",month:"long",day:"numeric"});}
function applyWinner(match,winnerId){
 if(!winnerId)return;
 let loserId=winnerId===match.p1Id?match.p2Id:match.p1Id;
 match.winnerId=winnerId;player(winnerId).wins++;player(loserId).losses++;
 save();render();
}
function finishTournament(auto=false){
 if(state.currentRound&&!allMatchesDone()){alert("Finish every match in the current round first.");return;}
 if(state.currentRound){state.roundHistory.push(state.currentRound);state.currentRound=null;}
 let ranked=standings();
 let placements=ranked.map((p,i)=>({place:i+1,name:p.name,record:`${p.wins}–${p.losses}`,notes:statusOf(p)==="Active"?"":statusOf(p)}));
 let archive={id:"event-"+Date.now(),title:state.eventName||"BKI Smash Challenge",date:formatDate(new Date()),completedAt:new Date().toISOString(),era:"Prize Pot Era",kind:"table",placements,summary:`${state.round} rounds · ${state.roundHistory.length} completed rounds · ${playedMatches().length} matches recorded.`};
 state.archives.push(archive);state.finished=true;state.completedAt=archive.completedAt;save();render();
 if(!auto)alert("Tournament finished and added to History.");
}
function openConfirm(title,text,action){$("confirmTitle").textContent=title;$("confirmText").textContent=text;$("confirmAction").onclick=()=>{action();$("confirmDialog").close();};$("confirmDialog").showModal();}
document.querySelectorAll(".nav-btn").forEach(btn=>btn.addEventListener("click",()=>{document.querySelectorAll(".nav-btn").forEach(b=>b.classList.toggle("active",b===btn));document.querySelectorAll(".tab-panel").forEach(p=>p.classList.toggle("active",p.id==="tab-"+btn.dataset.tab));}));
$("rosterList").addEventListener("click",e=>{let id=e.target.dataset.drop;if(!id)return;let p=player(id);if(!p)return;if(p.active){if(state.currentRound?.matches.some(m=>(m.p1Id===id||m.p2Id===id)&&!m.winnerId&&!m.bye)){alert("This player has an unresolved match. Enter that result first, then drop them.");return;}p.active=false;}else{p.active=true;}save();render();});
$("rosterList").addEventListener("change",e=>{let p=player(e.target.dataset.name);if(!p)return;p.name=e.target.value.trim()||"Player";e.target.value=p.name;save();renderBoard();});
// Drag to reseed. Pointer events, because HTML drag and drop does not work on phones. The other
// rows move around the dragged one: detaching the dragged row would end a touch drag.
let drag=null;
function rosterIds(){return [...$("rosterList").children].map(r=>r.dataset.player);}
$("rosterList").addEventListener("pointerdown",e=>{
 let handle=e.target.closest("[data-handle]");
 if(!handle||handle.disabled||drag||e.button)return;
 drag={row:handle.closest(".roster-row"),pointerId:e.pointerId,before:rosterIds().join()};
 drag.row.classList.add("dragging");document.body.classList.add("is-dragging");
});
document.addEventListener("pointermove",e=>{
 if(!drag||e.pointerId!==drag.pointerId)return;
 if(e.clientY<50)scrollBy(0,-14);else if(e.clientY>innerHeight-50)scrollBy(0,14);
 let row=drag.row, mid=r=>{let b=r.getBoundingClientRect();return b.top+b.height/2;};
 while(row.previousElementSibling&&e.clientY<mid(row.previousElementSibling))row.after(row.previousElementSibling);
 while(row.nextElementSibling&&e.clientY>mid(row.nextElementSibling))row.before(row.nextElementSibling);
 [...$("rosterList").children].forEach((r,i)=>r.querySelector(".seed-tag").textContent=i+1);
});
function endDrag(e,keep){
 if(!drag||e.pointerId!==drag.pointerId)return;
 let {row,before}=drag, ids=rosterIds();drag=null;
 row.classList.remove("dragging");document.body.classList.remove("is-dragging");
 if(!keep)renderRoster();else if(ids.join()!==before)setSeedOrder(ids);
}
document.addEventListener("pointerup",e=>endDrag(e,true));
document.addEventListener("pointercancel",e=>endDrag(e,false));
$("rosterList").addEventListener("keydown",e=>{
 let id=e.target.dataset.handle, step=e.key==="ArrowUp"?-1:e.key==="ArrowDown"?1:0;
 if(!id||!step||drag)return;
 e.preventDefault();
 let ids=rosterIds(), i=ids.indexOf(id), j=i+step;
 if(j<0||j>=ids.length)return;
 [ids[i],ids[j]]=[ids[j],ids[i]];setSeedOrder(ids);
 $("rosterList").children[j].querySelector("[data-handle]").focus();
});
$("restoreRosterBtn").onclick=()=>{if(state.round||state.currentRound){alert("Seeds can be edited during the event, but restoring the original roster is only available before Round 1.");return;}state.players=DEFAULT_PLAYERS.map((name,i)=>({id:"p"+(i+1),name,seed:i+1,active:true,wins:0,losses:0,byes:0,character:""}));save();render();};
$("addPlayerBtn").onclick=()=>{$("newPlayerName").value="";$("playerDialog").showModal();};
$("playerForm").addEventListener("submit",e=>{e.preventDefault();let name=$("newPlayerName").value.trim();if(!name)return;state.players.push({id:"p"+Date.now(),name,seed:state.players.length+1,active:true,wins:0,losses:0,byes:0,character:""});save();render();$("playerDialog").close();});
document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>b.closest("dialog").close()));
$("generateRoundBtn").onclick=generateRound;
$("matchList").addEventListener("change",e=>{
 let m=state.currentRound?.matches.find(x=>x.id===(e.target.dataset.match||e.target.dataset.winner));if(!m)return;
 if(e.target.dataset.character){let side=e.target.dataset.character;m[side+"Character"]=e.target.value;let p=player(side==="p1"?m.p1Id:m.p2Id);if(p)p.character=e.target.value;save();let badge=e.target.parentElement.querySelector(".fighter-icon");badge.outerHTML=characterBadge(e.target.value);return;}
 if(e.target.dataset.winner)applyWinner(m,e.target.value);
});
$("matchList").addEventListener("click",e=>{let id=e.target.dataset.undo;if(!id)return;let m=state.currentRound?.matches.find(x=>x.id===id);if(!m||!m.winnerId)return;let loserId=m.winnerId===m.p1Id?m.p2Id:m.p1Id;player(m.winnerId).wins--;player(loserId).losses--;m.winnerId=null;save();render();});
$("finishTournamentBtn").onclick=()=>{let n=activePlayers().length;openConfirm("Finish this BKI event?",(n>1?`${n} players are still in, so places will come from the current standings. `:"")+"This saves the standings and today's date to History.",()=>finishTournament(false));};
// History editor: backfill an older tournament, or change one already listed.
let editingId=null;
function placementRow(p={}){
 let row=document.createElement("div");row.className="placement-row";
 row.innerHTML=`<input type="number" min="1" step="1" data-f="place" aria-label="Place" placeholder="#" value="${escapeHtml(p.place||"")}">
 <input type="text" data-f="name" aria-label="Player" placeholder="Player" list="playerNames" value="${escapeHtml(p.name)}">
 <input type="text" data-f="record" aria-label="Record" placeholder="W–L" value="${escapeHtml(p.record)}">
 <input type="text" data-f="notes" aria-label="Notes" placeholder="Notes" value="${escapeHtml(p.notes)}">
 <button type="button" class="icon-button" data-remove aria-label="Remove player">×</button>`;
 return row;
}
function nextPlace(){return Math.max(0,...[...$("placementRows").querySelectorAll('[data-f="place"]')].map(i=>Number(i.value)||0))+1;}
function openHistoryEditor(id){
 let e=id?historyEntries().find(x=>x.id===id):null;
 if(id&&!e)return;
 editingId=id||null;
 $("historyDialogTitle").textContent=e?"Edit tournament":"Add a past tournament";
 $("historyTitle").value=e?.title||"";$("historyDate").value=e?e.date||formatDate(e.completedAt):"";
 $("historyEra").value=e?.era||"";$("historySummary").value=e?.summary||"";
 $("playerNames").innerHTML=[...new Set([...DEFAULT_PLAYERS,...allHistoricalRows().map(p=>p.name)])].sort().map(n=>`<option value="${escapeHtml(n)}"></option>`).join("");
 $("placementRows").replaceChildren(...(e?e.placements:[1,2,3,4].map(place=>({place}))).map(placementRow));
 $("historyError").textContent="";$("historyDialog").showModal();
}
$("addHistoryBtn").onclick=()=>openHistoryEditor();
$("addPlacementBtn").onclick=()=>{let row=placementRow({place:nextPlace()});$("placementRows").append(row);row.querySelector('[data-f="name"]').focus();};
$("placementRows").addEventListener("click",e=>{if(e.target.closest("[data-remove]"))e.target.closest(".placement-row").remove();});
$("historyForm").addEventListener("submit",ev=>{
 ev.preventDefault();
 let title=$("historyTitle").value.trim(), date=$("historyDate").value.trim(), error="";
 let placements=[...$("placementRows").children].map(row=>{let get=f=>row.querySelector(`[data-f="${f}"]`).value.trim();
  let p={place:Number(get("place"))||0,name:get("name")};["record","notes"].forEach(f=>{if(get(f))p[f]=get(f);});return p;}).filter(p=>p.name||p.record||p.notes);
 if(!title)error="Give the tournament a name.";
 else if(!/\b(19|20)\d\d\b/.test(date))error="Include the year in the date.";
 else if(!placements.length)error="Add at least one player.";
 else if(placements.some(p=>!p.name||p.place<1||!Number.isInteger(p.place)))error="Every player row needs a name and a place of 1 or higher.";
 if(error){$("historyError").textContent=error;return;}
 placements.sort((a,b)=>a.place-b.place);
 let old=editingId?historyEntries().find(x=>x.id===editingId):null;
 let entry={...old,id:editingId||"event-"+Date.now(),title,date,era:$("historyEra").value.trim()||"Prize Pot Era",summary:$("historySummary").value.trim(),
  kind:placements.some(p=>p.record||p.notes)?"table":"podium",placements};
 if(isBuiltIn(entry.id))state.historyEdits[entry.id]=entry;
 else{let i=state.archives.findIndex(x=>x.id===entry.id);if(i<0)state.archives.push(entry);else state.archives[i]=entry;}
 save();renderBoard();$("historyDialog").close();
});
$("historyList").addEventListener("click",e=>{
 let {edit,reset,delete:remove}=e.target.dataset;
 if(edit)openHistoryEditor(edit);
 if(reset)openConfirm("Reset this tournament?","Your edits to it will be replaced by the original record.",()=>{delete state.historyEdits[reset];save();renderBoard();});
 if(remove)openConfirm("Delete this tournament?",`"${state.archives.find(x=>x.id===remove)?.title||"This event"}" will be removed from History and the leaderboard.`,()=>{state.archives=state.archives.filter(x=>x.id!==remove);save();renderBoard();});
});
$("saveSettingsBtn").onclick=()=>{state.eventName=$("eventNameInput").value.trim()||"BKI Smash Challenge";state.format=$("matchFormat").value;save();render();};
$("newEventBtn").onclick=()=>openConfirm("Start a new event?",(state.finished||!state.round?"":"The current event is not finished and will be lost. ")+"Past events stay in History. The roster goes back to the original ten.",()=>{state={...freshState(),archives:state.archives,historyEdits:state.historyEdits};save();render();document.querySelector('[data-tab="tournament"]').click();});
$("exportBtn").onclick=()=>{let blob=new Blob([JSON.stringify(state,null,2)],{type:"application/json"}),a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="bki-challenge-backup.json";a.click();URL.revokeObjectURL(a.href);};
$("importInput").onchange=async e=>{try{let x=normalizeState(JSON.parse(await e.target.files[0].text()));if(!x)throw Error();state=x;save();render();alert("Tournament backup imported.");}catch(err){alert("This doesn't appear to be a valid BKI backup.");}e.target.value="";};
$("clearLocalBtn").onclick=()=>openConfirm("Clear browser data?","This deletes the saved current tournament, added events and history edits from this browser. Export a backup first if you need it.",()=>{localStorage.removeItem(STORAGE_KEY);state=freshState();render();});
render();
