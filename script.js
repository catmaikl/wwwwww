const suits = ['♠', '♥', '♦', '♣'];
const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
let deck = [];
let playerHand = [];
let selectedCards = [];
let socket = null;
let roomId = null;
let mySocketId = null;
let opponentHand = [];

function createDeck() {
    deck = [];
    for (let suit of suits) {
        for (let rank of ranks) {
            deck.push({ suit, rank });
        }
    }
}

function shuffleDeck() {
    for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
    }
}

function dealHand() {
    createDeck();
    shuffleDeck();
    playerHand = deck.slice(0, 5);
    deck = deck.slice(5);
    selectedCards = [];
    renderHand();
    document.getElementById('draw-btn').disabled = false;
    document.getElementById('info').textContent = '';
}

function renderHand() {
    const handDiv = document.getElementById('player-hand');
    handDiv.innerHTML = '';
    playerHand.forEach((card, idx) => {
        const cardDiv = document.createElement('div');
        cardDiv.className = 'card' + (selectedCards.includes(idx) ? ' selected' : '');
        cardDiv.innerHTML = `<span>${card.rank}</span><span>${card.suit}</span>`;
        cardDiv.onclick = () => toggleSelect(idx);
        handDiv.appendChild(cardDiv);
    });
}

function toggleSelect(idx) {
    if (selectedCards.includes(idx)) {
        selectedCards = selectedCards.filter(i => i !== idx);
    } else {
        if (selectedCards.length < 5) selectedCards.push(idx);
    }
    renderHand();
}

function drawCards() {
    if (socket && roomId) {
        // send indices to server
        socket.emit('drawRequest', { roomId, indices: selectedCards });
        document.getElementById('draw-btn').disabled = true;
        document.getElementById('info').textContent = 'Ожидание обмена оппонента...';
    } else {
        selectedCards.forEach(idx => {
            playerHand[idx] = deck.shift();
        });
        renderHand();
        document.getElementById('draw-btn').disabled = true;
        document.getElementById('info').textContent = 'Ваша комбинация: ' + evaluateHand(playerHand);
    }
}

function evaluateHand(hand) {
    // Simple hand evaluation (pair, two pair, three of a kind, etc.)
    const counts = {};
    hand.forEach(card => {
        counts[card.rank] = (counts[card.rank] || 0) + 1;
    });
    const values = Object.values(counts);
    if (values.includes(4)) return 'Каре';
    if (values.includes(3) && values.includes(2)) return 'Фулл-хаус';
    if (values.includes(3)) return 'Тройка';
    if (values.filter(v => v === 2).length === 2) return 'Две пары';
    if (values.includes(2)) return 'Пара';
    if (isFlush(hand) && isStraight(hand)) return 'Стрит-флеш';
    if (isFlush(hand)) return 'Флеш';
    if (isStraight(hand)) return 'Стрит';
    return 'Старшая карта';
}

function isFlush(hand) {
    return hand.every(card => card.suit === hand[0].suit);
}

function isStraight(hand) {
    const rankOrder = ranks;
    const handRanks = hand.map(card => rankOrder.indexOf(card.rank)).sort((a, b) => a - b);
    for (let i = 1; i < handRanks.length; i++) {
        if (handRanks[i] !== handRanks[i - 1] + 1) return false;
    }
    // Special case: A-2-3-4-5
    if (JSON.stringify(handRanks) === JSON.stringify([0, 1, 2, 3, 12])) return true;
    return true;
}

document.getElementById('deal-btn').onclick = dealHand;
document.getElementById('draw-btn').onclick = drawCards;

// Initial render
renderHand();

// --- Multiplayer setup ---
function initSocket() {
    if (socket) return;
    socket = io();
    socket.on('connect', () => {
        mySocketId = socket.id;
        console.log('connected', mySocketId);
    });

    socket.on('dealt', ({ hands }) => {
        // hands is map socketId -> hand
        if (!roomId) return;
        playerHand = hands[mySocketId] || [];
        const otherId = Object.keys(hands).find(id => id !== mySocketId);
        opponentHand = otherId ? hands[otherId].map(_=>({rank:'?', suit:'?'})) : [];
        renderHand();
        renderOpponent();
        document.getElementById('info').textContent = 'Карты розданы. Выберите карты для обмена.';
        document.getElementById('draw-btn').disabled = false;
    });

    socket.on('updateHands', ({ hands }) => {
        if (!roomId) return;
        playerHand = hands[mySocketId] || playerHand;
        const otherId = Object.keys(hands).find(id => id !== mySocketId);
        opponentHand = otherId ? hands[otherId].map(_=>({rank:'?', suit:'?'})) : opponentHand;
        renderHand();
        renderOpponent();
    });

    socket.on('gameResult', ({ results }) => {
        const myRes = results[mySocketId];
        const otherId = Object.keys(results).find(id => id !== mySocketId);
        const oppRes = otherId ? results[otherId] : null;
        document.getElementById('info').textContent = `Результат: Вы - ${myRes}${oppRes ? ', Оппонент - '+oppRes : ''}`;
        // reveal opponent's hand by requesting full hands update from server via updateHands (server already sent hands earlier)
        // For simplicity, assume server sent full hands in updateHands earlier; if not, leave as is.
    });

    socket.on('playerLeft', () => {
        document.getElementById('info').textContent = 'Оппонент вышел из комнаты.';
    });
}

function renderOpponent() {
    const handDiv = document.getElementById('opponent-hand');
    if (!handDiv) return;
    handDiv.innerHTML = '';
    opponentHand.forEach((card, idx) => {
        const cardDiv = document.createElement('div');
        cardDiv.className = 'card';
        cardDiv.innerHTML = `<span>${card.rank}</span><span>${card.suit}</span>`;
        handDiv.appendChild(cardDiv);
    });
}

// Lobby buttons
document.getElementById('create-room').onclick = () => {
    initSocket();
    const rid = document.getElementById('room').value.trim();
    if (!rid) return alert('Введите ID комнаты');
    socket.emit('createRoom', rid, (res) => {
        if (!res.ok) return alert(res.error || 'Ошибка');
        roomId = rid;
        document.getElementById('lobby').style.display = 'none';
        document.getElementById('game-area').style.display = 'block';
        document.getElementById('lobby-info').textContent = 'Комната создана. Ожидание оппонента...';
    });
};

document.getElementById('join-room').onclick = () => {
    initSocket();
    const rid = document.getElementById('room').value.trim();
    if (!rid) return alert('Введите ID комнаты');
    socket.emit('joinRoom', rid, (res) => {
        if (!res.ok) return alert(res.error || 'Ошибка');
        roomId = rid;
        document.getElementById('lobby').style.display = 'none';
        document.getElementById('game-area').style.display = 'block';
        document.getElementById('lobby-info').textContent = 'Вы присоединились. Игра начнется автоматически.';
    });
};

// When pressing deal in multiplayer, send dealRequest to server
document.getElementById('deal-btn').onclick = () => {
    if (socket && roomId) {
        socket.emit('dealRequest', roomId);
    } else {
        dealHand();
    }
};

// Override toggleSelect to prevent selecting opponent's area
function toggleSelect(idx) {
    if (selectedCards.includes(idx)) {
        selectedCards = selectedCards.filter(i => i !== idx);
    } else {
        if (selectedCards.length < 5) selectedCards.push(idx);
    }
    renderHand();
}
