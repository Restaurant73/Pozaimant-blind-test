const express = require('express');
const path = require('path');
const crypto = require('crypto');
const app = express();
app.use(express.json());

// Mot de passe de l'animatrice : à définir dans Render > Environment, variable ANIMATRICE_CODE
const HOST_PASSWORD = process.env.ANIMATRICE_CODE || '';
if(!HOST_PASSWORD) console.log('ATTENTION : variable ANIMATRICE_CODE absente, aucun mot de passe animatrice.');

let state = {
  roomCode: '',
  manche: 1,
  parties: 0,
  timer: { minutes: 30, seconds: 0, running: false },
  buzzList: [],
  locked: false,
  scores: {},
  joueurs: [],
  players: {},
  final: false,
  finMancheText: '',
  dates: ["1 - Poz'Aimant","2 - Poz'Aimant","3 - Poz'Aimant","4 - Poz'Aimant"]
};

let lastTick = Date.now();
function tickServer(){
  if(state.timer.running){
    let now = Date.now();
    let diff = Math.floor((now - lastTick)/1000);
    if(diff>0){
      lastTick += diff*1000;
      let total = state.timer.minutes*60 + state.timer.seconds - diff;
      if(total<=0){ state.timer.minutes=0; state.timer.seconds=0; state.timer.running=false; }
      else { state.timer.minutes=Math.floor(total/60); state.timer.seconds=total%60; }
    }
  } else { lastTick = Date.now(); }
}
setInterval(tickServer, 500);
// joueurs actifs : on oublie ceux qui ne donnent plus signe de vie depuis 60 s
setInterval(()=>{ let now=Date.now(); for(let k in state.players){ if(now-state.players[k]>60000) delete state.players[k]; } }, 5000);

function pseudoOf(b){ return String((b&&b.pseudo)||'Joueur').trim().slice(0,20)||'Joueur'; }
function sha(x){ return crypto.createHash('sha256').update(String(x)).digest(); }
function ipOf(req){ return String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim(); }

// Limite les essais répétés (mot de passe animatrice et code d'entrée)
const echecsMdp = {}, echecsCode = {};
function bloque(table, ip, max, fenetre){
  let f=table[ip], now=Date.now();
  if(f && now-f.t>fenetre){ delete table[ip]; f=null; }
  return !!(f && f.n>=max);
}
function noteEchec(table, ip){ let f=table[ip]; if(f) f.n++; else table[ip]={n:1,t:Date.now()}; }

function checkHost(req,res){
  let ip=ipOf(req);
  if(bloque(echecsMdp,ip,10,15*60*1000)){ res.status(429).json({error:'trop'}); return false; }
  if(!HOST_PASSWORD) return true;
  if(crypto.timingSafeEqual(sha(req.headers['x-animatrice']||''), sha(HOST_PASSWORD))) return true;
  if(req.headers['x-animatrice']) noteEchec(echecsMdp,ip);
  res.status(401).json({error:'mdp'}); return false;
}

function publicState(){
  tickServer();
  return {
    manche: state.manche, parties: state.parties, timer: state.timer,
    buzzList: state.buzzList, locked: state.locked, scores: state.scores,
    final: state.final, finMancheText: state.finMancheText, dates: state.dates,
    nbConnectes: Object.keys(state.players).length
  };
}
function adminState(){
  let s=publicState();
  s.roomCode=state.roomCode; s.joueurs=state.joueurs; s.protegeParMdp=!!HOST_PASSWORD;
  return s;
}

// Pages (seuls ces 3 chemins sont accessibles, server.js et package.json ne sont pas téléchargeables)
app.get('/', (req,res)=>{ res.sendFile(path.join(__dirname,'index.html')); });
app.get('/index.html', (req,res)=>{ res.sendFile(path.join(__dirname,'index.html')); });
app.get('/animatrice.html', (req,res)=>{ res.sendFile(path.join(__dirname,'animatrice.html')); });

// Côté joueurs
app.get('/api/state', (req,res)=>{
  let p=String((req.query&&req.query.pseudo)||'').trim().slice(0,20);
  if(p && state.joueurs.includes(p)) state.players[p]=Date.now();
  res.json(publicState());
});
app.post('/api/join', (req,res)=>{
  let ip=ipOf(req);
  if(bloque(echecsCode,ip,30,10*60*1000)){ res.status(429).json({error:'trop'}); return; }
  if(!state.roomCode){ res.status(409).json({error:'nocode'}); return; }
  let code=String((req.body&&req.body.code)||'').trim().toUpperCase();
  if(code!==state.roomCode){ noteEchec(echecsCode,ip); res.status(403).json({error:'badcode'}); return; }
  let p=pseudoOf(req.body);
  state.players[p]=Date.now();
  if(!state.joueurs.includes(p) && state.joueurs.length<300) state.joueurs.push(p);
  res.json(publicState());
});
app.post('/api/buzz', (req,res)=>{
  let p=pseudoOf(req.body);
  if(!state.joueurs.includes(p)){ res.status(403).json({error:'inconnu'}); return; }
  state.players[p]=Date.now();
  if(!state.final && !state.locked && state.buzzList.length<3 && !state.buzzList.includes(p)) state.buzzList.push(p);
  res.json(publicState());
});

// Côté animatrice (mot de passe obligatoire si ANIMATRICE_CODE est défini)
app.post('/api/login', (req,res)=>{ if(!checkHost(req,res)) return; res.json({ok:true, protege:!!HOST_PASSWORD}); });
app.get('/api/admin/state', (req,res)=>{ if(!checkHost(req,res)) return; res.json(adminState()); });
app.post('/api/host', (req,res)=>{
  if(!checkHost(req,res)) return;
  let b=req.body||{};
  if(b.action==='setRoom' && typeof b.code==='string' && b.code.length===4){ state.roomCode=b.code.toUpperCase(); state.final=false; }
  if(b.action==='timerStart'){ state.timer.running=true; lastTick=Date.now(); }
  if(b.action==='timerPause'){ tickServer(); state.timer.running=false; }
  if(b.action==='timerReset'){ state.timer={minutes:30,seconds:0,running:false}; }
  if(b.action==='timerChange' && typeof b.delta==='number'){ let t=Math.max(10, state.timer.minutes+b.delta); state.timer.minutes=t; state.timer.seconds=0; }
  if(b.action==='nextManche'){ state.manche++; state.parties++; state.buzzList=[]; state.locked=false; }
  if(b.action==='resetManches'){ state.manche=1; state.parties=0; state.buzzList=[]; state.locked=false; }
  if(b.action==='resetBuzz'){ state.buzzList=[]; state.locked=false; }
  if(b.action==='finishManche'){ state.finMancheText='Fin de la '+ (state.manche===1?'première':state.manche+'ème') +' manche'; state.manche++; state.parties++; state.buzzList=[]; state.locked=true; }
  if(b.action==='addPoint' && typeof b.pseudo==='string' && state.buzzList.includes(b.pseudo)){ let d=(b.delta===-1)?-1:1; state.scores[b.pseudo]=Math.max(0,(state.scores[b.pseudo]||0)+d); }
  if(b.action==='finishGame'){ state.final=true; }
  if(b.action==='newEvening'){ state.manche=1; state.parties=0; state.buzzList=[]; state.locked=false; state.scores={}; state.joueurs=[]; state.final=false; state.finMancheText=''; state.timer={minutes:30,seconds:0,running:false}; }
  if(b.action==='setDates' && Array.isArray(b.dates) && b.dates.length===4){ state.dates=b.dates.map(d=>String(d).slice(0,120)); }
  res.json(adminState());
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, ()=> console.log('PozAimant V2.3 server on '+PORT));
