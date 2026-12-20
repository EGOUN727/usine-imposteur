// Serveur de « L'Usine Imposteur »
// Salons privés, rôles, code secret, indices, monstre, réunions et bots.
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { fileURLToPath } from 'url';
import path from 'path';
import * as M from './shared/map.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// no-cache : les téléphones vérifient toujours s'il y a une nouvelle version du jeu
const noCache = { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') };
app.use(express.static(path.join(__dirname, 'public'), noCache));
app.use('/shared', express.static(path.join(__dirname, 'shared'), noCache));
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));
const http = createServer(app);
const io = new Server(http);

const rooms = new Map();
const TICK = 100; // ms

const rand = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const BOT_NAMES = ['Gaston', 'Léon', 'Margot', 'Hugo', 'Zoé', 'Nina', 'Robert', 'Lucie', 'Paulo', 'Inès', 'Marcel', 'Jade'];

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => rand(letters.split(''))).join(''); } while (rooms.has(c));
  return c;
}

function cleanName(n) {
  n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 14);
  return n || 'Ouvrier';
}

function newPlayer(id, name, bot = false) {
  return { id, name, bot, color: '#adb5bd', x: 0, z: 0, ry: 0, alive: true, escaped: false, lastCatch: 0, keypadLock: 0 };
}

function lobbyInfo(room) {
  return {
    code: room.code,
    adminId: room.adminId,
    state: room.state,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, bot: p.bot })),
  };
}

function sendLobby(room) { io.to(room.code).emit('lobby', lobbyInfo(room)); }

// ---------------------------------------------------------------- Partie
function startGame(room) {
  const players = [...room.players.values()];
  const colors = shuffle(M.COLORS);
  const hall = M.ROOMS.find((r) => r.id === M.SPAWN_ROOM);
  players.forEach((p, i) => {
    p.color = colors[i % colors.length];
    p.alive = true; p.escaped = false; p.lastCatch = Date.now(); p.keypadLock = 0;
    p.x = (hall.x + 1.5 + (i % 4) * 1.6) * M.CELL;
    p.z = (hall.y + 1.5 + Math.floor(i / 4) * 1.5) * M.CELL;
    p.ry = Math.PI / 2; // regarde vers l'est (vers l'atelier)
  });
  const monster = rand(players);
  const code = Array.from({ length: 4 }, () => Math.floor(Math.random() * 10));
  const clueRooms = shuffle(Object.keys(M.CLUE_SPOTS)).slice(0, 4);
  const types = shuffle(['note', 'calcul', 'machine', 'envers']);
  const clues = clueRooms.map((r, idx) => {
    const [i, j] = rand(M.CLUE_SPOTS[r]);
    return { id: idx, digitIndex: idx, type: types[idx], room: r, i, j, repaired: false };
  });
  room.game = {
    monsterId: monster.id, form: false, lastForm: 0, code, clues,
    endAt: Date.now() + M.GAME_SECONDS * 1000,
    doorOpen: false, bodies: [], winner: null,
  };
  room.state = 'game';
  for (const p of players) {
    p.role = p.id === monster.id ? 'monstre' : 'ouvrier';
    if (p.bot) initBot(room, p);
    else io.to(p.id).emit('start', { role: p.role, you: p.id });
  }
  sendLobby(room);
  sysChat(room, "Trouvez les 4 chiffres du code, ouvrez la porte au fond et sortez TOUS. Attention : l'un de vous est un monstre…");
}

function clueText(room, clue) {
  const d = room.game.code[clue.digitIndex];
  const n = clue.digitIndex + 1;
  switch (clue.type) {
    case 'note': return `Un post-it froissé : « Le chiffre n°${n} du code est ${d} »`;
    case 'calcul': {
      const a = Math.floor(Math.random() * 10);
      return d >= a ? `Écrit à la craie : « Chiffre n°${n} = ${a} + ${d - a} »` : `Écrit à la craie : « Chiffre n°${n} = ${a} − ${a - d} »`;
    }
    case 'machine': return `L'écran de la machine clignote : « CHIFFRE ${n} → ${d} »`;
    case 'envers': {
      const txt = `CHIFFRE ${n} = ${M.DIGIT_WORDS[d]}`;
      return `Des lettres en plastique collées sur une peluche, écrites à l'envers : « ${[...txt].reverse().join('')} »`;
    }
  }
}

function publicState(room) {
  const g = room.game;
  return {
    t: Math.max(0, Math.ceil((g.endAt - Date.now()) / 1000)),
    doorOpen: g.doorOpen,
    monsterForm: g.form,
    players: [...room.players.values()].map((p) => {
      // Transformé, le monstre n'a plus de pseudo : personne ne sait qui c'est
      if (p.id === g.monsterId && g.form) {
        return { id: 'monstre', name: '', color: '#000', x: +p.x.toFixed(2), z: +p.z.toFixed(2), ry: +p.ry.toFixed(2), alive: true, escaped: false, monster: true };
      }
      return {
        id: p.id, name: p.name, color: p.color, x: +p.x.toFixed(2), z: +p.z.toFixed(2), ry: +p.ry.toFixed(2),
        alive: p.alive, escaped: p.escaped,
      };
    }),
    clues: g.clues.map((c) => ({ id: c.id, type: c.type, i: c.i, j: c.j, repaired: c.repaired })),
    bodies: g.bodies,
  };
}

function humansLeft(room) {
  return [...room.players.values()].filter((p) => p.role === 'ouvrier' && p.alive && !p.escaped);
}

// Le monstre se transforme (on = monstre, off = redevient humain)
function setForm(room, on) {
  const g = room.game;
  if (g.form === on || g.winner) return false;
  if (Date.now() - g.lastForm < 4000) return false;
  g.form = on; g.lastForm = Date.now();
  const m = room.players.get(g.monsterId);
  io.to(room.code).emit('monsterForm', { on, x: m ? m.x : 0, z: m ? m.z : 0 });
  return true;
}

function endGame(room, winner) {
  const g = room.game;
  if (!g || g.winner) return;
  g.winner = winner;
  room.state = 'end';
  const m = room.players.get(g.monsterId);
  io.to(room.code).emit('end', {
    winner, monsterId: g.monsterId, monsterName: m ? m.name : '?', code: g.code.join(''),
    escaped: [...room.players.values()].filter((p) => p.escaped).map((p) => p.name),
  });
  sendLobby(room);
}

function tryCatch(room, monster, target) {
  const g = room.game;
  if (!g || g.winner || !g.form) return false; // il faut être transformé pour attraper
  if (monster.id !== g.monsterId || !target || target.role !== 'ouvrier' || !target.alive || target.escaped) return false;
  if (Date.now() - monster.lastCatch < 3000) return false;
  if (dist(monster, target) > 2.2) return false;
  monster.lastCatch = Date.now();
  target.alive = false;
  g.bodies.push({ x: +target.x.toFixed(2), z: +target.z.toFixed(2), color: target.color, name: target.name });
  io.to(room.code).emit('caught', { id: target.id, name: target.name, x: target.x, z: target.z });
  return true;
}

function sysChat(room, text) {
  io.to(room.code).emit('chat', { name: 'Usine', color: '#ffd60a', text, sys: true });
}

function handleChat(room, p, text) {
  text = String(text || '').replace(/[<>]/g, '').trim().slice(0, 140);
  if (!text) return;
  const ghost = room.state === 'game' && (!p.alive);
  const msg = { name: p.name, color: p.color, text, ghost };
  for (const q of room.players.values()) {
    if (q.bot) continue;
    const qGhost = room.state === 'game' && !q.alive;
    if (!ghost || qGhost) io.to(q.id).emit('chat', msg);
  }
  if (!ghost && room.state === 'game') {
    for (const b of room.players.values()) if (b.bot && b.alive) botHearChat(room, b, p, text);
  }
}

function tick(room) {
  const g = room.game;
  if (room.state !== 'game' || !g) return;
  const now = Date.now();
  for (const p of room.players.values()) if (p.bot) botTick(room, p, TICK / 1000);
  // Évasion
  if (g.doorOpen) {
    for (const p of room.players.values()) {
      if (p.role === 'ouvrier' && p.alive && !p.escaped && p.x >= M.EXIT_X) {
        p.escaped = true;
        io.to(room.code).emit('escaped', { id: p.id, name: p.name });
        sysChat(room, `🚪 ${p.name} s'est échappé de l'usine !`);
      }
    }
  }
  const escaped = [...room.players.values()].filter((p) => p.escaped).length;
  // Les ouvriers gagnent seulement si TOUS les vivants sont sortis
  if (humansLeft(room).length === 0) return endGame(room, escaped > 0 ? 'ouvriers' : 'monstre');
  if (now >= g.endAt) return endGame(room, 'monstre');
  if (!room.players.has(g.monsterId)) return endGame(room, 'ouvriers');
  io.to(room.code).emit('state', publicState(room));
}

// ---------------------------------------------------------------- Bots
function initBot(room, b) {
  b.bs = {
    path: null, goal: null, think: 0, known: {}, visited: new Set(), distrust: new Set(),
    wait: 0, repairing: null, announced: new Set(), fakeAt: Date.now() + 25000 + Math.random() * 30000,
    target: null, fleeUntil: 0, huntUntil: 0,
  };
}

function botSetGoal(room, b, i, j) {
  const path = M.findPath(b.x, b.z, i, j, room.game.doorOpen);
  b.bs.path = path; b.bs.goal = path ? [i, j] : null;
}

function botRandomRoom(room, b, farFrom) {
  let best = null, bestD = -1;
  for (let k = 0; k < 5; k++) {
    const r = rand(M.ROOMS.filter((r) => r.id !== 'sortie'));
    const i = r.x + 1 + Math.floor(Math.random() * (r.w - 2)), j = r.y + 1 + Math.floor(Math.random() * (r.h - 2));
    if (M.GRID[j][i] !== M.FLOOR) continue;
    const c = M.cellCenter(i, j);
    const d = farFrom ? dist(c, farFrom) : Math.random();
    if (d > bestD) { bestD = d; best = [i, j]; }
  }
  if (best) botSetGoal(room, b, best[0], best[1]);
}

function botMove(room, b, dt, speed) {
  const bs = b.bs;
  if (!bs.path || bs.path.length === 0) { bs.path = null; return true; }
  const [i, j] = bs.path[0];
  const c = M.cellCenter(i, j);
  const dx = c.x - b.x, dz = c.z - b.z, d = Math.hypot(dx, dz);
  const step = speed * dt;
  if (d <= step) { b.x = c.x; b.z = c.z; bs.path.shift(); }
  else { b.x += (dx / d) * step; b.z += (dz / d) * step; }
  if (d > 0.01) b.ry = Math.atan2(dx, dz);
  return false;
}

function botSay(room, b, text, delay = 1500) {
  setTimeout(() => { if (room.state === 'game' && b.alive && room.players.has(b.id)) handleChat(room, b, text); }, delay);
}

function botHearChat(room, b, from, text) {
  if (from.id === b.id || b.role !== 'ouvrier') return;
  const re = /chiffre\s*(?:n°|n|numéro|numero)?\s*(\d)\s*(?:=|:|est|→|->)\s*(\d)/gi;
  let m;
  while ((m = re.exec(text))) {
    const idx = +m[1] - 1, d = +m[2];
    if (idx < 0 || idx > 3) continue;
    if (b.bs.distrust.has(from.id)) continue;
    if (!b.bs.known[idx] || b.bs.known[idx].src !== 'self') b.bs.known[idx] = { d, src: from.id };
  }
}

function botTick(room, b, dt) {
  const g = room.game;
  const bs = b.bs;
  if (!b.alive || b.escaped) return;
  const now = Date.now();
  const humans = humansLeft(room).filter((h) => h.id !== b.id);

  if (b.role === 'monstre') {
    const seenBy = (pos, range) => humans.some((h) => dist(h, pos) < range && M.lineOfSight(h.x, h.z, pos.x, pos.z));
    if (g.form) {
      // Transformé : il chasse sa cible, puis redevient humain quand personne ne le voit
      if (!bs.target || !bs.target.alive || bs.target.escaped) {
        let best = null, bd = 1e9;
        for (const h of humans) { const d = dist(b, h); if (d < bd) { bd = d; best = h; } }
        bs.target = bd < 20 ? best : null;
      }
      if (!bs.target || now > bs.huntUntil) {
        if (!seenBy(b, 15) && setForm(room, false)) { bs.target = null; bs.path = null; bs.wait = now + 2000; }
        else { if (!bs.path) botRandomRoom(room, b, humans[0]); botMove(room, b, dt, 6.0); }
        return;
      }
      const t = bs.target, td = dist(b, t);
      if (td < 2.0) { if (tryCatch(room, b, t)) { bs.target = null; bs.huntUntil = now + 4000; } return; }
      if (td < 3 * M.CELL && M.lineOfSight(b.x, b.z, t.x, t.z)) {
        const dx = t.x - b.x, dz = t.z - b.z, d = Math.hypot(dx, dz);
        const nx = b.x + (dx / d) * 6.0 * dt, nz = b.z + (dz / d) * 6.0 * dt;
        if (!M.isBlocked(nx, nz, g.doorOpen)) { b.x = nx; b.z = nz; }
        b.ry = Math.atan2(dx, dz); bs.path = null;
        return;
      }
      if (!bs.path || now > bs.think) {
        bs.think = now + 1000;
        botSetGoal(room, b, Math.floor(t.x / M.CELL), Math.floor(t.z / M.CELL));
      }
      botMove(room, b, dt, 6.0);
      return;
    }
    // Humain : fait semblant de chercher, ment, et suit les ouvriers isolés
    if (now > bs.fakeAt) {
      bs.fakeAt = now + 60000;
      const idx = Math.floor(Math.random() * 4);
      let fake = Math.floor(Math.random() * 10);
      if (fake === g.code[idx]) fake = (fake + 3) % 10;
      botSay(room, b, rand([`j'ai trouvé un indice : chiffre ${idx + 1} = ${fake}`, `chiffre ${idx + 1} = ${fake}, je suis sûr`, `Chiffre ${idx + 1} : ${fake} !`]), 200);
    }
    if (now - g.lastForm > 15000) {
      if (!bs.target || !bs.target.alive || bs.target.escaped) {
        const lonely = humans.filter((h) => !humans.some((o) => o.id !== h.id && dist(o, h) < 13));
        bs.target = lonely.length && Math.random() < 0.5 ? rand(lonely) : null;
      }
      if (bs.target) {
        const t = bs.target;
        const others = humans.filter((h) => h.id !== t.id);
        const alone = !others.some((o) => dist(o, b) < 15 && M.lineOfSight(o.x, o.z, b.x, b.z));
        if (dist(b, t) < 6 && alone && setForm(room, true)) { bs.huntUntil = now + 15000; bs.path = null; return; }
        if (now > bs.think) { bs.think = now + 1500; botSetGoal(room, b, Math.floor(t.x / M.CELL), Math.floor(t.z / M.CELL)); }
      }
    }
    if (!bs.path) {
      if (bs.wait > now) return;
      bs.wait = now + 1000 + Math.random() * 3000;
      const c = rand(g.clues);
      if (Math.random() < 0.6) botSetGoal(room, b, c.i, c.j); else botRandomRoom(room, b);
    }
    botMove(room, b, dt, 4.2);
    return;
  }

  // ---- Ouvrier bot
  if (g.form) {
    const m = room.players.get(g.monsterId);
    if (m && dist(m, b) < 16 && M.lineOfSight(m.x, m.z, b.x, b.z) && now > bs.fleeUntil) {
      bs.fleeUntil = now + 2500;
      if (g.doorOpen) botSetGoal(room, b, 47, 17); else botRandomRoom(room, b, m);
      bs.repairing = null;
    }
    if (now < bs.fleeUntil) { botMove(room, b, dt, 6.0); return; }
  }
  if (g.doorOpen) {
    if (!bs.goal || bs.goal[0] !== 48) botSetGoal(room, b, 48, 18);
    botMove(room, b, dt, 4.5);
    return;
  }
  if (bs.repairing) {
    if (now > bs.repairing.until) {
      const c = g.clues.find((c) => c.id === bs.repairing.id);
      if (c && dist(b, M.cellCenter(c.i, c.j)) < 3.5) { c.repaired = true; botLearn(room, b, c); bs.wait = now + 2000; }
      bs.repairing = null;
    }
    return;
  }
  if (bs.path) { if (!botMove(room, b, dt, 3.4)) return; }
  if (bs.wait > now) return;
  // Arrivé quelque part : est-ce un indice ?
  for (const c of g.clues) {
    if (dist(b, M.cellCenter(c.i, c.j)) < 2.5 && !bs.visited.has(c.id + ':' + c.i + ':' + c.j)) {
      bs.visited.add(c.id + ':' + c.i + ':' + c.j);
      if (c.type === 'machine' && !c.repaired) { bs.repairing = { id: c.id, until: now + 4500 }; return; }
      botLearn(room, b, c);
      bs.wait = now + 3000 + Math.random() * 4000; // il lit, il réfléchit...
      return;
    }
  }
  // Connaît le code ? -> clavier
  const known = [0, 1, 2, 3].map((k) => bs.known[k]);
  if (known.every(Boolean)) {
    if (dist(b, M.KEYPAD_POS) < 3.5) {
      const guess = known.map((k) => k.d).join('');
      if (now > b.keypadLock) submitCode(room, b, guess);
      return;
    }
    botSetGoal(room, b, 45, 16);
    return;
  }
  // Sinon, va voir un indice dont il ne connaît pas le chiffre
  const todo = g.clues.filter((c) => !bs.known[c.digitIndex] && !bs.visited.has(c.id + ':' + c.i + ':' + c.j));
  if (todo.length && Math.random() < 0.35) { bs.wait = now + 1500; botRandomRoom(room, b); return; }
  if (todo.length) {
    // chaque bot part vers un indice au hasard (les plus proches ont plus de chances)
    const sorted = todo.sort((a, c2) => dist(b, M.cellCenter(a.i, a.j)) - dist(b, M.cellCenter(c2.i, c2.j)));
    const c = Math.random() < 0.5 ? sorted[0] : rand(sorted);
    botSetGoal(room, b, c.i, c.j);
  } else {
    bs.wait = now + 2000;
    botRandomRoom(room, b);
  }
}

function botLearn(room, b, c) {
  const d = room.game.code[c.digitIndex];
  const before = b.bs.known[c.digitIndex];
  b.bs.known[c.digitIndex] = { d, src: 'self' };
  if (before && before.d !== d && before.src !== 'self') {
    b.bs.distrust.add(before.src);
    const liar = room.players.get(before.src);
    if (liar) botSay(room, b, `${liar.name} a menti ! Le chiffre ${c.digitIndex + 1} c'est ${d}, pas ${before.d} !`);
    b.bs.announced.add(c.digitIndex);
    return;
  }
  if (before && before.d === d) return; // déjà annoncé par quelqu'un d'autre
  if (!b.bs.announced.has(c.digitIndex)) {
    b.bs.announced.add(c.digitIndex);
    botSay(room, b, rand([`J'ai trouvé ! Chiffre ${c.digitIndex + 1} = ${d}`, `chiffre ${c.digitIndex + 1} = ${d} (${M.ROOMS.find((r) => r.id === c.room).name})`, `Indice trouvé : chiffre ${c.digitIndex + 1} : ${d}`]));
  }
}

function submitCode(room, p, guess) {
  const g = room.game;
  if (g.doorOpen) return { ok: true };
  if (Date.now() < p.keypadLock) return { ok: false, locked: true };
  if (dist(p, M.KEYPAD_POS) > 4) return { ok: false, far: true };
  if (!/^\d{4}$/.test(guess)) return { ok: false };
  if (guess === g.code.join('')) {
    g.doorOpen = true;
    io.to(room.code).emit('door', { by: p.name });
    sysChat(room, `🔓 ${p.name} a ouvert la porte de sortie ! COUREZ !`);
    return { ok: true };
  }
  p.keypadLock = Date.now() + 5000;
  io.to(room.code).emit('wrongCode', { by: p.name });
  if (p.bot && p.bs) {
    // Le bot ne fait plus confiance aux chiffres donnés par les autres
    for (const [k, v] of Object.entries(p.bs.known)) {
      if (v.src !== 'self') { p.bs.distrust.add(v.src); delete p.bs.known[k]; }
    }
    p.bs.visited.clear();
    botSay(room, p, 'Le code est faux ! Quelqu\'un nous a menti…', 800);
  }
  return { ok: false };
}

// ---------------------------------------------------------------- Sockets
io.on('connection', (socket) => {
  let room = null;
  const me = () => room && room.players.get(socket.id);

  socket.on('create', ({ name }, ack) => {
    if (room) return ack && ack({ error: 'Déjà dans un salon' });
    const code = makeCode();
    room = { code, adminId: socket.id, players: new Map(), state: 'lobby', game: null, timer: null };
    rooms.set(code, room);
    room.players.set(socket.id, newPlayer(socket.id, cleanName(name)));
    socket.join(code);
    room.timer = setInterval(() => tick(room), TICK);
    ack && ack({ ok: true, code, you: socket.id });
    sendLobby(room);
  });

  socket.on('join', ({ name, code }, ack) => {
    if (room) return ack && ack({ error: 'Déjà dans un salon' });
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return ack && ack({ error: 'Ce code de salon n\'existe pas.' });
    if (r.state !== 'lobby') return ack && ack({ error: 'La partie a déjà commencé dans ce salon.' });
    if (r.players.size >= M.MAX_PLAYERS) return ack && ack({ error: 'Le salon est plein (10 joueurs max).' });
    room = r;
    room.players.set(socket.id, newPlayer(socket.id, cleanName(name)));
    socket.join(room.code);
    ack && ack({ ok: true, code: room.code, you: socket.id });
    sendLobby(room);
  });

  socket.on('addBot', () => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby' || room.players.size >= M.MAX_PLAYERS) return;
    const used = new Set([...room.players.values()].map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    const id = 'bot-' + Math.random().toString(36).slice(2, 8);
    room.players.set(id, newPlayer(id, name, true));
    sendLobby(room);
  });

  socket.on('removeBot', (id) => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby') return;
    const p = room.players.get(id);
    if (p && p.bot) { room.players.delete(id); sendLobby(room); }
  });

  socket.on('start', (ack) => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby') return;
    if (room.players.size < 3) return ack && ack({ error: 'Il faut au moins 3 joueurs (ajoute des bots pour tester).' });
    startGame(room);
    ack && ack({ ok: true });
  });

  socket.on('pos', (d) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive || p.escaped) return;
    if (typeof d?.x !== 'number' || typeof d?.z !== 'number') return;
    // petite vérification anti-téléportation
    if (Math.hypot(d.x - p.x, d.z - p.z) > 6) return;
    p.x = d.x; p.z = d.z; p.ry = +d.ry || 0;
  });

  socket.on('readClue', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return ack && ack({ error: 'Trop loin' });
    if (c.type === 'machine' && !c.repaired) return ack && ack({ needsRepair: true });
    ack && ack({ text: clueText(room, c), digitIndex: c.digitIndex });
  });

  socket.on('repair', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || c.type !== 'machine' || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return;
    c.repaired = true;
    ack && ack({ text: clueText(room, c), digitIndex: c.digitIndex });
  });

  // Le monstre peut cacher un indice ailleurs (ou casser une machine)
  socket.on('sabotage', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || p.id !== room.game.monsterId) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return;
    if (c.sabotagedAt && Date.now() - c.sabotagedAt < 45000) return ack && ack({ error: 'Tu as déjà touché à cet indice récemment.' });
    c.sabotagedAt = Date.now();
    if (c.type === 'machine' && c.repaired) { c.repaired = false; return ack && ack({ ok: true, text: 'Tu as cassé la machine.' }); }
    const used = new Set(room.game.clues.map((k) => k.room));
    const free = Object.keys(M.CLUE_SPOTS).filter((r) => !used.has(r));
    const r = rand(free.length ? free : Object.keys(M.CLUE_SPOTS));
    const [i, j] = rand(M.CLUE_SPOTS[r]);
    Object.assign(c, { room: r, i, j });
    ack && ack({ ok: true, text: `Tu as caché l'indice dans : ${M.ROOMS.find((x) => x.id === r).name}.` });
  });

  socket.on('catch', (targetId) => {
    const p = me();
    if (!p || room.state !== 'game') return;
    tryCatch(room, p, room.players.get(targetId));
  });

  // Maintenir T : se transformer en monstre / redevenir humain
  socket.on('transform', (ack) => {
    const p = me();
    if (!p || room.state !== 'game' || p.id !== room.game.monsterId) return;
    const ok = setForm(room, !room.game.form);
    ack && ack(ok ? { ok: true } : { error: 'Attends un peu avant de te retransformer.' });
  });

  socket.on('code', (guess, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive || p.escaped) return;
    ack && ack(submitCode(room, p, String(guess)));
  });

  socket.on('chat', (text) => { const p = me(); if (p) handleChat(room, p, text); });

  socket.on('backToLobby', () => {
    if (!room || room.adminId !== socket.id || room.state !== 'end') return;
    room.state = 'lobby'; room.game = null;
    sendLobby(room);
  });

  const leave = () => {
    if (!room) return;
    const r = room;
    room = null;
    socket.leave(r.code);
    const p = r.players.get(socket.id);
    r.players.delete(socket.id);
    const humans = [...r.players.values()].filter((q) => !q.bot);
    if (humans.length === 0) { clearInterval(r.timer); rooms.delete(r.code); return; }
    if (r.adminId === socket.id) r.adminId = humans[0].id;
    if (p && r.state === 'game') sysChat(r, `${p.name} a quitté la partie.`);
    sendLobby(r);
  };
  socket.on('leave', leave);
  socket.on('disconnect', leave);
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log(`L'Usine Imposteur tourne sur http://localhost:${PORT}`));
