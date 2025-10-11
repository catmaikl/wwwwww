const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
// Исправленная настройка CORS для Socket.io
const io = new Server(server, {
  cors: {
    origin: [
      "https://rostov-casino-777.netlify.app",
      "http://localhost:3000",
      "http://127.0.0.1:5500" // для локальной разработки
    ],
    methods: ["GET", "POST"],
    credentials: true
  }
});

// Также добавьте CORS для Express
app.use((req, res, next) => {
  const allowedOrigins = [
    'https://fabulous-klepon-c7f094.netlify.app',
    'http://localhost:3000',
    'http://127.0.0.1:5500'
  ];
  const origin = req.headers.origin;
  
  if (allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Allow-Credentials', 'true');
  next();
});

app.use(express.static(path.join(__dirname, '/')));

const suits = ['♠', '♥', '♦', '♣'];
const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function createDeck() {
  const deck = [];
  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
}

function evaluateHand(hand) {
  const counts = {};
  hand.forEach(card => counts[card.rank] = (counts[card.rank] || 0) + 1);
  const values = Object.values(counts);
  if (values.includes(4)) return 'Каре';
  if (values.includes(3) && values.includes(2)) return 'Фулл-хаус';
  if (values.includes(3)) return 'Тройка';
  if (values.filter(v => v === 2).length === 2) return 'Две пары';
  if (values.includes(2)) return 'Пара';
  // Flush / straight checks simplified
  const isFlush = hand.every(c => c.suit === hand[0].suit);
  const rankOrder = ranks;
  const handRanks = hand.map(c => rankOrder.indexOf(c.rank)).sort((a,b)=>a-b);
  let isStraight = true;
  for (let i = 1; i < handRanks.length; i++) if (handRanks[i] !== handRanks[i-1]+1) isStraight = false;
  // wheel
  if (JSON.stringify(handRanks) === JSON.stringify([0,1,2,3,12])) isStraight = true;
  if (isFlush && isStraight) return 'Стрит-флеш';
  if (isFlush) return 'Флеш';
  if (isStraight) return 'Стрит';
  return 'Старшая карта';
}

const rooms = {}; // roomId -> { players: [socketId...], deck, hands: {socketId: [...]}, state }

io.on('connection', (socket) => {
  console.log('socket connected', socket.id);

  socket.on('createRoom', (roomId, cb) => {
    if (rooms[roomId]) return cb({ ok: false, error: 'Room exists' });
    rooms[roomId] = { players: [], deck: [], hands: {}, state: 'waiting' };
    socket.join(roomId);
    rooms[roomId].players.push(socket.id);
    cb({ ok: true });
  });

  socket.on('joinRoom', (roomId, cb) => {
    const room = rooms[roomId];
    if (!room) return cb({ ok: false, error: 'No such room' });
    if (room.players.length >= 2) return cb({ ok: false, error: 'Room full' });
    socket.join(roomId);
    room.players.push(socket.id);
    cb({ ok: true });
    // start game when 2 players
    if (room.players.length === 2) startGame(roomId);
  });

  socket.on('dealRequest', (roomId) => {
    startGame(roomId);
  });

  socket.on('drawRequest', ({ roomId, indices }) => {
    const room = rooms[roomId];
    if (!room) return;
    const sockId = socket.id;
    const hand = room.hands[sockId];
    // replace indices
    indices.forEach(idx => {
      hand[idx] = room.deck.shift();
    });
    room.hands[sockId] = hand;
    io.to(roomId).emit('updateHands', { hands: room.hands });
    // Check if both players have drawn (we'll mark state per player)
    room.drawn = room.drawn || {};
    room.drawn[sockId] = true;
    if (Object.keys(room.drawn).length === room.players.length) {
      // evaluate and send result
      const results = {};
      for (const p of room.players) results[p] = evaluateHand(room.hands[p]);
      io.to(roomId).emit('gameResult', { results });
      room.state = 'finished';
    }
  });

  socket.on('disconnecting', () => {
    // remove from any room
    const roomsJoined = Object.keys(socket.rooms).filter(r => r !== socket.id);
    roomsJoined.forEach(rid => {
      const room = rooms[rid];
      if (!room) return;
      room.players = room.players.filter(id => id !== socket.id);
      delete room.hands[socket.id];
      if (room.players.length === 0) delete rooms[rid];
      else io.to(rid).emit('playerLeft');
    });
  });

});

function startGame(roomId) {
  const room = rooms[roomId];
  if (!room) return;
  room.deck = createDeck();
  shuffle(room.deck);
  room.hands = {};
  room.drawn = {};
  for (const p of room.players) {
    room.hands[p] = room.deck.splice(0,5);
  }
  room.state = 'dealt';
  io.to(roomId).emit('dealt', { hands: room.hands });
}

const PORT = process.env.PORT || 10000;
server.listen(PORT, () => console.log('Server listening on', PORT));
