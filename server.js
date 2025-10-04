const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname)));

const PORT = process.env.PORT || 4000;

// Rooms: map lobbyName -> { clients: [ws], players: {id->player}, enemies: [], running }
const rooms = new Map();
let nextPlayerId = 1;

function createRoom(name){
  rooms.set(name, { clients: [], players: {}, enemies: [], running:false, tickAcc:0 });
}

wss.on('connection', (ws)=>{
  ws.isAlive = true;
  ws.on('pong', ()=> ws.isAlive = true);
  ws.on('message', msg => handleMessage(ws, msg));
  ws.on('close', ()=> handleClose(ws));
});

function handleMessage(ws, msg){
  try{
    const data = JSON.parse(msg);
    if(data.type === 'join'){
      const roomName = String(data.room || 'main');
      const name = data.name || ('P'+(nextPlayerId++));
      if(!rooms.has(roomName)) createRoom(roomName);
      const room = rooms.get(roomName);
      if(room.clients.length >= 2){
        ws.send(JSON.stringify({ type:'err', reason:'lobby_full' })); return;
      }
      ws._room = roomName; ws._playerId = name;
      room.clients.push(ws);
      room.players[name] = { id: name, x: 80, y: 200, vy:0, alive:true, score:0 };
      ws.send(JSON.stringify({ type:'joined', id:name, room:roomName }));
      broadcastRoom(roomName, { type:'lobby', count: room.clients.length });
      if(room.clients.length === 2){
        startGame(roomName);
      }
    }
    if(data.type === 'flap'){
      const roomName = ws._room; const id = ws._playerId;
      if(!roomName || !rooms.has(roomName)) return;
      const room = rooms.get(roomName);
      const p = room.players[id];
      if(p && p.alive){ p.vy = -6; }
    }
    if(data.type === 'leave'){
      handleClose(ws);
    }
  }catch(e){ console.warn('bad msg', e); }
}

function handleClose(ws){
  const rn = ws._room; const id = ws._playerId;
  if(!rn) return;
  const room = rooms.get(rn);
  if(!room) return;
  room.clients = room.clients.filter(c=>c!==ws);
  if(id && room.players[id]) delete room.players[id];
  broadcastRoom(rn, { type:'lobby', count: room.clients.length });
  // stop room when empty
  if(room.clients.length === 0){ rooms.delete(rn); }
}

function broadcastRoom(roomName, msg){
  const room = rooms.get(roomName);
  if(!room) return;
  const raw = JSON.stringify(msg);
  room.clients.forEach(c=>{ if(c.readyState === WebSocket.OPEN) c.send(raw); });
}

function startGame(roomName){
  const room = rooms.get(roomName);
  if(!room) return;
  room.running = true;
  room.enemies = [];
  // reset players
  Object.values(room.players).forEach(p=>{ p.x = 80; p.y = 200; p.vy = 0; p.alive = true; p.score = 0; });
  room.lastSpawn = Date.now();
  if(!room.loop) room.loop = setInterval(()=> gameTick(roomName), 50);
}

function gameTick(roomName){
  const room = rooms.get(roomName);
  if(!room || !room.running) return;
  const now = Date.now();
  // spawn enemies periodically
  if(now - (room.lastSpawn||0) > 900){
    room.lastSpawn = now;
    // add enemy bird
    const y = 40 + Math.random() * 320;
    room.enemies.push({ x: 700, y, vx: -(3 + Math.random()*2), id: 'e'+Math.floor(Math.random()*1e6) });
  }
  // update enemies
  room.enemies.forEach(e=> e.x += e.vx);
  room.enemies = room.enemies.filter(e=> e.x > -50);
  // update players physics
  Object.values(room.players).forEach(p=>{
    if(!p.alive) return;
    p.vy += 0.4; // gravity
    p.y += p.vy;
    if(p.y > 480 || p.y < -20){ p.alive = false; }
    p.score += 0.01;
  });
  // collisions
  Object.values(room.players).forEach(p=>{
    if(!p.alive) return;
    for(const e of room.enemies){
      const dx = p.x - e.x; const dy = p.y - e.y; const r2 = dx*dx + dy*dy;
      if(r2 < 24*24){ // collision radius
        p.alive = false;
        break;
      }
    }
  });
  // broadcast state
  const state = { type:'state', players: Object.values(room.players).map(p=>({ id:p.id, x:p.x, y:p.y, alive:p.alive, score: Math.floor(p.score) })), enemies: room.enemies };
  broadcastRoom(roomName, state);
  // check end: if both dead -> stop
  const aliveCount = Object.values(room.players).filter(p=>p.alive).length;
  if(aliveCount === 0){
    broadcastRoom(roomName, { type:'end' });
    room.running = false;
    clearInterval(room.loop); room.loop = null;
  }
}

// ping for liveness
setInterval(()=>{
  wss.clients.forEach(ws=>{ if(ws.isAlive===false) return ws.terminate(); ws.isAlive=false; ws.ping(()=>{}); });
}, 30000);

server.listen(PORT, ()=> console.log('Flappy server listening on', PORT));
