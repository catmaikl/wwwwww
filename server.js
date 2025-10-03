const express = require('express');
const http = require('http');
const WebSocket = require('ws');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(__dirname));

// Simple authoritative server state
const clients = new Map(); // ws -> {id, x,y,rot, bullets:[], hp, score, lastShot, lastInputTime}
let nextId = 1;
// match timer
global.matchStart = Date.now();

function broadcast(msg){
  const data = JSON.stringify(msg);
  for(const ws of wss.clients){
    if(ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}

// send binary state snapshots to all clients (compact)
// previous snapshot for delta calculation
let prevSnapshot = null;

function broadcastStateBinary(state, timer){
  // Layout:
  // uint16 timer
  // uint8 playerCount
  // for each player:
  //   uint16 id
  //   float32 x
  //   float32 y
  //   float32 rot
  //   uint8 hp
  //   uint16 score
  //   uint8 dead
  //   uint8 bulletCount
  //   for each bullet: float32 x,y, float32 rot
  // We'll build into an ArrayBuffer
  const parts = [];
  // prepare full snapshot buffer (we may send full or delta)
  let sizeFull = 2 + 1;
  for(const p of state.players){
    sizeFull += 2 + 4*3 + 1 + 2 + 1 + 1;
    sizeFull += (p.bullets? p.bullets.length * (4*3) : 0);
  }
  const fullBuf = Buffer.allocUnsafe(sizeFull + 4);
  let offFull = 0;
  // packetType 0 = full
  fullBuf.writeUInt8(0, offFull); offFull += 1;
  fullBuf.writeUInt16LE(timer || 0, offFull); offFull += 2;
  fullBuf.writeUInt8(state.players.length || 0, offFull); offFull += 1;
  for(const p of state.players){
    fullBuf.writeUInt16LE(p.id, offFull); offFull += 2;
    fullBuf.writeFloatLE(p.x || 0, offFull); offFull += 4;
    fullBuf.writeFloatLE(p.y || 0, offFull); offFull += 4;
    fullBuf.writeFloatLE(p.rot || 0, offFull); offFull += 4;
    fullBuf.writeUInt8(Math.max(0, Math.min(255, Math.round(p.hp || 0))), offFull); offFull += 1;
    fullBuf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(p.score || 0))), offFull); offFull += 2;
    fullBuf.writeUInt8(p.dead?1:0, offFull); offFull += 1;
    const b = p.bullets || [];
    fullBuf.writeUInt8(b.length, offFull); offFull += 1;
    for(const bullet of b){
      fullBuf.writeFloatLE(bullet.x || 0, offFull); offFull += 4;
      fullBuf.writeFloatLE(bullet.y || 0, offFull); offFull += 4;
      fullBuf.writeFloatLE(bullet.rot || 0, offFull); offFull += 4;
    }
  }
  const fullPacket = fullBuf.slice(0, offFull);

  // if we have a prevSnapshot, compute deltas per-player
  if(prevSnapshot){
    const changed = [];
    const prevMap = new Map(prevSnapshot.players.map(p=>[p.id, p]));
    for(const p of state.players){
      const prev = prevMap.get(p.id);
      let flags = 0; // bitmask: 1 pos,2 hp,4 score,8 dead,16 bullets
      if(!prev) flags = 0xFF; else {
        if(Math.hypot((p.x||0)-(prev.x||0), (p.y||0)-(prev.y||0)) > 0.5) flags |= 1;
        if(Math.abs((p.hp||0)-(prev.hp||0))>0) flags |= 2;
        if((p.score||0) !== (prev.score||0)) flags |= 4;
        if(!!p.dead !== !!prev.dead) flags |= 8;
        if((p.bullets||[]).length !== (prev.bullets||[]).length) flags |= 16;
      }
      if(flags) changed.push({ p, flags });
    }
    // if many changes, just send full
    if(changed.length === 0){
      // nothing changed, send a tiny heartbeat packet type 2
      const hb = Buffer.allocUnsafe(4);
      hb.writeUInt8(2, 0); hb.writeUInt16LE(timer||0,1); hb.writeUInt8(0,3);
      for(const ws of wss.clients){ if(ws.readyState === WebSocket.OPEN) ws.send(hb); }
    } else if(changed.length < state.players.length){
      // build delta packet
      // estimate size
      let sz = 1 + 2 + 1; // type + timer + count
      for(const c of changed){ sz += 2 + 1; if(c.flags & 1) sz += 12; if(c.flags & 2) sz += 1; if(c.flags &4) sz += 2; if(c.flags &8) sz += 1; if(c.flags &16) { const b = c.p.bullets||[]; sz += 1 + b.length * 12; } }
      const buf = Buffer.allocUnsafe(sz+4);
      let off = 0;
      buf.writeUInt8(1, off); off += 1; // packetType delta
      buf.writeUInt16LE(timer||0, off); off += 2;
      buf.writeUInt8(changed.length, off); off += 1;
      for(const c of changed){
        const p = c.p; const flags = c.flags;
        buf.writeUInt16LE(p.id, off); off += 2;
        buf.writeUInt8(flags, off); off += 1;
        if(flags & 1){ buf.writeFloatLE(p.x||0, off); off += 4; buf.writeFloatLE(p.y||0, off); off += 4; buf.writeFloatLE(p.rot||0, off); off +=4; }
        if(flags & 2){ buf.writeUInt8(Math.max(0, Math.min(255, Math.round(p.hp||0))), off); off += 1; }
        if(flags & 4){ buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(p.score||0))), off); off += 2; }
        if(flags & 8){ buf.writeUInt8(p.dead?1:0, off); off += 1; }
        if(flags & 16){ const b = p.bullets||[]; buf.writeUInt8(b.length, off); off += 1; for(const bullet of b){ buf.writeFloatLE(bullet.x||0, off); off +=4; buf.writeFloatLE(bullet.y||0, off); off +=4; buf.writeFloatLE(bullet.rot||0, off); off +=4; } }
      }
      const packet = buf.slice(0, off);
      for(const ws of wss.clients){ if(ws.readyState === WebSocket.OPEN) ws.send(packet); }
    } else {
      // many changes, send full
      for(const ws of wss.clients){ if(ws.readyState === WebSocket.OPEN) ws.send(fullPacket); }
    }
  } else {
    // no prev snapshot, send full
    for(const ws of wss.clients){ if(ws.readyState === WebSocket.OPEN) ws.send(fullPacket); }
  }

  // store previous snapshot (shallow copy of needed fields)
  prevSnapshot = { players: state.players.map(p=>({ id: p.id, x: p.x, y: p.y, rot: p.rot, hp: p.hp, score: p.score, dead: p.dead, bullets: (p.bullets||[]).map(b=>({ x:b.x, y:b.y })) })) };
}

// game loop
const TICK = 1000/20; // 20Hz server tick
setInterval(()=>{
  const now = Date.now();
  // update bullets and check collisions with players
  const state = { players: [] };

  // move bullets and test collisions
  for(const [ws, p] of clients.entries()){
    p.bullets = p.bullets.filter(b=>{
      b.x += Math.cos(b.rot)*b.speed;
      b.y += Math.sin(b.rot)*b.speed;
      b.life -= 1;

      // check collision with players (skip owner)
      for(const [ws2, p2] of clients.entries()){
        if(p2.id === p.id) continue;
        const dx = p2.x - b.x; const dy = p2.y - b.y; const dist2 = dx*dx + dy*dy;
        const hitRadius = 16 + 4; // player radius + bullet radius
        if(dist2 <= hitRadius*hitRadius){
          // apply damage
          p2.hp -= b.damage || 20;
          // award score
          p.score = (p.score || 0) + (b.damage || 20);
          // mark bullet dead
          b.life = 0;
          // if dead, respawn p2
          if(p2.hp <= 0){
            p2.hp = 0;
            // increment killer score bonus
            p.score += 50;
            // schedule respawn
            p2.respawnAt = now + 2000; // respawn in 2s
            // broadcast kill event including victim position
            broadcast({ type:'kill', victimId: p2.id, killerId: p.id, respawnAt: p2.respawnAt, vx: p2.x, vy: p2.y });
          }
          break;
        }
      }
      return b.life>0;
    });
  }

  // handle respawns
  for(const [ws, p] of clients.entries()){
    if(p.respawnAt && now >= p.respawnAt){
      p.respawnAt = null;
      p.x = Math.random()*600+100; p.y = Math.random()*300+100; p.hp = 100;
    }
    state.players.push({ id: p.id, x: p.x, y: p.y, rot: p.rot, bullets: p.bullets, hp: p.hp || 100, score: p.score || 0, dead: !!p.respawnAt, lastSeq: p.lastSeq || 0 });
  }

  // include match timer (seconds left)
  const matchDuration = 300; // seconds
  const elapsed = Math.floor((now - (global.matchStart||now)) / 1000);
  const remaining = Math.max(0, matchDuration - elapsed);
  // send compact binary snapshot
  try{ broadcastStateBinary(state, remaining); } catch(e){ console.error('binary send err', e); }
}, TICK);

// handle connections
wss.on('connection', (ws)=>{
  const id = nextId++;
  const p = { id, x: Math.random()*600+100, y: Math.random()*300+100, rot:0, bullets: [], input: {}, hp:100, score:0, lastShot:0, lastInputTime:Date.now(), respawnAt:null };
  clients.set(ws, p);
  ws.send(JSON.stringify({type:'init', id}));
  console.log('conn', id);

  ws.on('message', msg => {
    try{
      const data = JSON.parse(msg);
      if(data.type==='input'){
        // rate limiting & validation
        const player = clients.get(ws);
        if(!player) return;
        const inp = data.input;
        const now = Date.now();
        player.lastInputTime = now;
        player.violations = player.violations || 0;
        player.lastPos = player.lastPos || { x: player.x, y: player.y };

        // movement speed check: clamp per-tick move and detect teleport
        const MAX_MOVE = 8; // px per input (tolerant)
        let dx=0, dy=0;
        if(inp.left) dx -= MAX_MOVE;
        if(inp.right) dx += MAX_MOVE;
        if(inp.up) dy -= MAX_MOVE;
        if(inp.down) dy += MAX_MOVE;
        player.x += dx; player.y += dy;
        // teleport detection: sudden large jump
        const ddx = player.x - player.lastPos.x; const ddy = player.y - player.lastPos.y;
        const dist2 = ddx*ddx + ddy*ddy;
        if(dist2 > 40000){ // >200px jump
          player.violations += 1;
          console.log('teleport suspected', player.id, dist2);
          if(player.violations > 5){ ws.terminate(); clients.delete(ws); console.log('kicked for teleport', player.id); return; }
        } else {
          // decay violations slowly
          player.violations = Math.max(0, player.violations - 0.01);
        }
        player.lastPos.x = player.x; player.lastPos.y = player.y;

        if(typeof inp.rot === 'number') player.rot = inp.rot;

        // shoot cooldown
        if(inp.shoot){
          const cooldown = 120; // ms lower bound between shots
          // track shots in a sliding window
          player.shotTimes = player.shotTimes || [];
          player.shotTimes.push(now);
          // remove old
          player.shotTimes = player.shotTimes.filter(t=> now - t < 2000);
          if(player.shotTimes.length > 12){
            player.violations = (player.violations||0) + 1;
            if(player.violations > 8){ ws.terminate(); clients.delete(ws); console.log('kicked for shot spam', player.id); return; }
          }
          if(now - (player.lastShot||0) >= cooldown){
            player.lastShot = now;
            // clamp bullet count per player
            if(player.bullets.length < 12){
              player.bullets.push({ x: player.x, y: player.y, rot: player.rot, speed: 10, life: 60, damage: 25, owner: player.id });
            }
          }
        }
      }
      if(data.type==='chat'){
        // simple broadcast chat message with rate limit
        const player = clients.get(ws);
        if(!player) return;
        const now = Date.now();
        player.lastChat = player.lastChat || 0;
        if(now - player.lastChat < 800) return; // throttle chat to 0.8s
        player.lastChat = now;
        const text = String(data.text).slice(0,200);
        broadcast({ type:'chat', from: player.id, text });
      }
    }catch(e){ console.error('bad msg', e); }
  });

  ws.on('close', ()=>{ clients.delete(ws); console.log('close', id); });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, ()=> console.log('Server listening on', PORT));
