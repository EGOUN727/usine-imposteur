// Serveur de « L'Usine Imposteur »
// Salons privés, rôles, code secret, indices, monstre, réunions et bots.
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { fileURLToPath } from 'url';
import path from 'path';
import * as M from './shared/map.js';
import { tr, STR } from './shared/lang.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// no-cache : les téléphones vérifient toujours s'il y a une nouvelle version du jeu
const noCache = { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') };
app.use(express.static(path.join(__dirname, 'public'), noCache));
app.use('/shared', express.static(path.join(__dirname, 'shared'), noCache));
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', 'three', 'build')));
// Les moteurs de recherche et les aperçus de liens ont le droit de lire la page
app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nAllow: /\n'));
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

// Pseudos : on remplace les gros mots (utile surtout en public)
const BAD = /(encul|connard|connass|salop|putain|pute|nique|niker|batard|bougnoul|negr|nigg|nazi|hitler|fuck|bitch|cunt|whore|rape|viol(?!et|on|a)|porn|sexe|penis|bite\b|chatte|pedo|fdp|ntm|pd\b|fag)/;
const isBad = (n) => BAD.test(n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/0/g, 'o').replace(/[1!]/g, 'i').replace(/3/g, 'e').replace(/4|@/g, 'a').replace(/5|\$/g, 's').replace(/[^a-z ]/g, ''));
const okHat = (h) => (M.HATS.some(([id]) => id === h) ? h : 'helmet');
function cleanName(n) {
  n = String(n || '').replace(/[<>]/g, '').trim().slice(0, 14);
  return !n || isBad(n) ? 'Ouvrier' + (10 + Math.floor(Math.random() * 90)) : n;
}

function newPlayer(id, name, bot = false) {
  return { id, name, bot, color: '#adb5bd', x: 0, z: 0, ry: 0, alive: true, escaped: false, lastCatch: 0, keypadLock: 0, hat: 'helmet' };
}

function lobbyInfo(room) {
  return {
    code: room.code,
    adminId: room.adminId,
    pub: !!room.pub,
    startIn: room.pub && room.pubAt ? Math.max(0, room.pubAt - Date.now()) : null,
    state: room.state,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, bot: p.bot })),
  };
}

function sendLobby(room) { io.to(room.code).emit('lobby', lobbyInfo(room)); }

// ---------------------------------------------------------------- Partie
function startGame(room) {
  room.lastSent = {}; room.pubAt = 0;
  const players = [...room.players.values()];
  const colors = shuffle(M.COLORS);
  const hall = M.ROOMS.find((r) => r.id === M.SPAWN_ROOM);
  players.forEach((p, i) => {
    p.color = colors[i % colors.length];
    p.alive = true; p.escaped = false; p.lastCatch = 0; p.keypadLock = 0;
    p.downs = 0; p.charges = 0; p.lastFlash = 0; p.lastHaunt = 0;
    p.lastMove = Date.now(); p.st = { digits: new Set(), saves: 0, catches: 0, flashes: 0 };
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
    monsterId: monster.id, form: false, formReady: 0, sac: null, sacUsed: false, sacReady: 0, redUntil: 0, stunUntil: 0, code, clues: clues.slice(0, 2), nextClues: clues.slice(2), read: new Set(), openAt: 0,
    batteries: shuffle(M.BATTERY_SPOTS).slice(0, 5).map(([i, j]) => ({ i, j, at: 0 })),
    power: true, powerCutAt: Date.now() + 100000, powerBackAt: 0, firstCaught: null,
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
  sysChat(room, 'sysStart');
}

function clueText(room, clue, lang) {
  const d = room.game.code[clue.digitIndex];
  const n = clue.digitIndex + 1;
  switch (clue.type) {
    case 'note': return tr(lang, 'clueNote', { n, d });
    case 'calcul': {
      const a = Math.floor(Math.random() * 10);
      return d >= a ? tr(lang, 'clueAdd', { n, a, b: d - a }) : tr(lang, 'clueSub', { n, a, b: a - d });
    }
    case 'machine': return tr(lang, 'clueMachine', { n, d });
    case 'envers': {
      const txt = tr(lang, 'clueBackwardsTxt', { n, word: tr(lang, 'digits')[d] });
      return tr(lang, 'clueBackwards', { txt: [...txt].reverse().join('') });
    }
  }
}

function publicState(room) {
  const g = room.game;
  return {
    t: Math.max(0, Math.ceil((g.endAt - (frozen(g) ? g.frozeAt : Date.now())) / 1000)),
    doorOpen: g.doorOpen,
    monsterForm: g.form,
    stun: Date.now() < g.stunUntil,
    doorIn: g.openAt && !g.doorOpen ? Math.max(0, Math.ceil((g.openAt - (frozen(g) ? g.frozeAt : Date.now())) / 1000)) : null,
    power: g.power, sacUsed: g.sacUsed, sac: sacState(room),
    batteries: g.batteries.filter((b) => !b.at).map((b) => [b.i, b.j]),
    players: [...room.players.values()].map((p) => {
      // Transformé, le monstre n'a plus de pseudo : personne ne sait qui c'est
      if (p.id === g.monsterId && g.form) {
        return { id: 'monstre', name: '', color: '#000', x: +p.x.toFixed(2), z: +p.z.toFixed(2), ry: +p.ry.toFixed(2), alive: true, escaped: false, monster: true, ch: 0 };
      }
      return {
        id: p.id, name: p.name, color: p.color, x: +p.x.toFixed(2), z: +p.z.toFixed(2), ry: +p.ry.toFixed(2),
        alive: p.alive, escaped: p.escaped, hat: p.hat, ch: p.charges,
        red: p.id === g.monsterId && Date.now() < g.redUntil,
      };
    }),
    clues: g.clues.map((c) => ({ id: c.id, type: c.type, i: c.i, j: c.j, repaired: c.repaired })),
    bodies: g.bodies.map((b) => ({ id: b.id, x: b.x, z: b.z, color: b.color, name: b.name, left: Math.max(0, Math.ceil((b.until - (frozen(g) ? g.frozeAt : Date.now())) / 1000)) })),
  };
}

// On n'envoie que ce qui a changé : 10 fois moins de données
function sendState(room) {
  const f = publicState(room), out = { m: [] }, last = room.lastSent;
  f.players = f.players.map(({ x, z, ry, ...rest }) => { out.m.push(x, z, ry); return rest; });
  for (const k in f) { const j = JSON.stringify(f[k]) ?? 'null'; if (last[k] !== j) { last[k] = j; out[k] = f[k]; } }
  io.to(room.code).emit('state', out);
}

function humansLeft(room) {
  return [...room.players.values()].filter((p) => p.role === 'ouvrier' && p.alive && !p.escaped);
}

// ---------------------------------------------------------------- Le sacrifice
const frozen = (g) => !!(g && g.sac && g.sac.phase !== 'vote');
const suspect = (b, id, n) => { b.bs.susp[id] = (b.bs.susp[id] || 0) + n; };
const topSuspect = (b, ids) => ids.filter((id) => b.bs.susp[id] >= 2).sort((x, y) => b.bs.susp[y] - b.bs.susp[x])[0] || null;
const living = (room) => [...room.players.values()].filter((p) => p.alive && !p.escaped);

function sacState(room) {
  const q = room.game.sac;
  if (!q) return null;
  const v = Object.values(q.votes);
  return { phase: q.phase, by: q.by, left: Math.max(0, Math.ceil((q.endAt - Date.now()) / 1000)), yes: v.filter(Boolean).length, no: v.filter((x) => !x).length, voted: Object.keys(q.votes), ids: q.ids, chooser: q.chooser };
}

function sacPropose(room, p) {
  const g = room.game, now = Date.now();
  if (!g || g.winner || g.sac || !p.alive || p.escaped) return 'sacNo';
  if (g.sacUsed) return 'sacUsedErr';
  if (g.doorOpen) return 'sacDoor';
  if (now < g.sacReady) return 'sacWait';
  g.sac = { phase: 'vote', by: p.name, endAt: now + M.SAC_VOTE_MS, votes: { [p.id]: true }, ids: [], chooser: null };
  io.to(room.code).emit('sac', { phase: 'vote', by: p.name });
  for (const b of living(room)) if (b.bot && b !== p) setTimeout(() => {
    if (room.game !== g || !g.sac || g.sac.phase !== 'vote' || !b.alive) return;
    const sure = b.role === 'ouvrier' && topSuspect(b, living(room).map((x) => x.id));
    g.sac.votes[b.id] = Math.random() < (sure ? 0.95 : b.role === 'monstre' ? 0.25 : g.firstCaught ? 0.6 : 0.3);
  }, 1500 + Math.random() * 6000);
  return null;
}

function sacPhase(room, phase, ms, extra = {}) {
  const q = room.game.sac;
  q.phase = phase; q.endAt = Date.now() + ms;
  io.to(room.code).emit('sac', { phase, ...extra });
}

function sacTick(room) {
  const g = room.game, q = g.sac, now = Date.now(), alive = living(room);
  if (q.phase === 'vote') {
    const v = alive.filter((p) => p.id in q.votes);
    if (now < q.endAt && v.length < alive.length) return;
    const yes = v.filter((p) => q.votes[p.id]).length;
    if (yes * 2 <= v.length || alive.length < 2 || g.doorOpen) {
      g.sac = null; g.sacReady = now + M.SAC_RETRY_MS;
      io.to(room.code).emit('sac', { phase: 'refused' });
      return;
    }
    // Tout le monde se retrouve en cercle dans l'atelier. Le temps s'arrête.
    g.sacUsed = true;
    if (g.form) { g.form = false; io.to(room.code).emit('monsterForm', { on: false, x: 0, z: 0, ms: 0, quiet: true }); }
    g.redUntil = 0; g.stunUntil = 0; g.frozeAt = now;
    q.ids = shuffle(alive.map((p) => p.id));
    const c = M.cellCenter(...M.SAC_CELL);
    q.ids.forEach((id, k) => {
      const p = room.players.get(id), a = k / q.ids.length * Math.PI * 2;
      p.back = [p.x, p.z]; p.x = c.x + Math.cos(a) * 3.6; p.z = c.z + Math.sin(a) * 3.6; p.ry = Math.atan2(c.x - p.x, c.z - p.z);
      if (p.bot) {
        p.bs.path = null; p.bs.repairing = null; p.bs.saving = null;
        const s = p.role === 'monstre' ? rand(q.ids.filter((i) => i !== p.id)) : topSuspect(p, q.ids.filter((i) => i !== p.id));
        const name = s && room.players.get(s).name;
        setTimeout(() => { if (room.game === g && g.sac) handleChat(room, p, name ? rand(tr(room.lang, 'botAccuse')).replace('{name}', name) : rand(tr(room.lang, 'botUnsure'))); }, 3000 + Math.random() * 20000);
        if (s && p.role === 'monstre') for (const o of alive) if (o.bot && o.role === 'ouvrier' && Math.random() < 0.25) suspect(o, s, 1);
      }
    });
    sacPhase(room, 'talk', M.SAC_TALK_MS, { tp: true });
    return;
  }
  if (now < q.endAt && !(q.phase === 'choose' && !(room.players.get(q.chooser)))) return;
  const present = q.ids.filter((id) => room.players.has(id));
  if (q.phase === 'talk') {
    q.chooser = rand(present);
    return sacPhase(room, 'wheel', M.SAC_WHEEL_MS, { ids: present, chooser: q.chooser });
  }
  if (q.phase === 'wheel') {
    const ch = room.players.get(q.chooser);
    sacPhase(room, 'choose', M.SAC_CHOOSE_MS, { chooser: q.chooser, name: ch ? ch.name : '?' });
    if (ch && ch.bot) setTimeout(() => {
      if (room.game !== g || !g.sac || g.sac.phase !== 'choose') return;
      const others = q.ids.filter((id) => id !== ch.id && room.players.has(id));
      sacChoose(room, ch, (ch.role === 'ouvrier' && topSuspect(ch, others)) || rand(others));
    }, 5000);
    return;
  }
  if (q.phase === 'choose') { io.to(room.code).emit('sac', { phase: 'nobody' }); return sacEnd(room); } // pas de choix : personne ne meurt
  if (q.phase === 'scene') {
    const v = room.players.get(q.victim);
    if (q.victim === g.monsterId) { g.sac = null; return endGame(room, 'ouvriers', true); }
    if (v) {
      v.alive = false; v.downs = 2;
      const [x, z] = v.back;
      g.bodies.push({ id: v.id, x: +x.toFixed(2), z: +z.toFixed(2), color: v.color, name: v.name, until: 0 });
    }
    sacEnd(room);
  }
}

function sacChoose(room, p, id) {
  const g = room.game, q = g && g.sac;
  if (!q || q.phase !== 'choose' || p.id !== q.chooser || id === p.id || !q.ids.includes(id)) return;
  const v = room.players.get(id);
  if (!v) return;
  q.victim = id;
  sacPhase(room, 'scene', M.SAC_SCENE_MS, { victim: id, name: v.name, color: v.color, hat: v.hat, monster: id === g.monsterId });
}

// La partie reprend : chacun retourne où il était et on rend le temps passé
function sacEnd(room) {
  const g = room.game, d = Date.now() - g.frozeAt;
  for (const id of g.sac.ids) { const p = room.players.get(id); if (p && p.back) { [p.x, p.z] = p.back; p.back = null; } }
  g.sac = null;
  for (const p of room.players.values()) p.lastMove = Date.now();
  g.endAt += d;
  for (const k of ['powerCutAt', 'powerBackAt', 'openAt']) if (g[k]) g[k] += d;
  for (const b of g.bodies) if (b.until) b.until += d;
  for (const b of g.batteries) if (b.at) b.at += d;
  io.to(room.code).emit('sac', { phase: 'over', tp: true });
}

// Le monstre se transforme (on = monstre, off = redevient humain)
function setForm(room, on, forced = false) {
  const g = room.game, now = Date.now();
  if (g.form === on || g.winner || frozen(g)) return false;
  if (on && now < g.formReady) return false;
  if (!on && !forced && now < g.stunUntil) return false;
  g.form = on;
  if (!on) { g.formReady = now + M.FORM_RECHARGE_MS; g.redUntil = now + M.RED_EYES_MS; g.stunUntil = 0; }
  const m = room.players.get(g.monsterId);
  // Les bots qui voient la transformation savent qui c'est
  if (m) for (const b of room.players.values()) if (b.bot && b.alive && b.role === 'ouvrier' && dist(b, m) < 18 && M.lineOfSight(b.x, b.z, m.x, m.z)) suspect(b, m.id, 4);
  io.to(room.code).emit('monsterForm', { on, x: m ? m.x : 0, z: m ? m.z : 0, ms: on ? 0 : M.FORM_RECHARGE_MS });
  return true;
}

// Flash : aveugle le monstre transformé. Sur un humain, c'est un test : les yeux du monstre deviennent rouges !
function useFlash(room, p) {
  const g = room.game, now = Date.now();
  if (!g || g.winner || !p.alive || p.escaped || p.charges < 1 || now - p.lastFlash < 800) return false;
  if (p.id === g.monsterId && g.form) return false;
  p.charges--; p.lastFlash = now;
  const m = room.players.get(g.monsterId);
  const dx = Math.sin(p.ry), dz = Math.cos(p.ry), d = m ? dist(p, m) : 99;
  let stun = false;
  if (m && m !== p && d < M.FLASH_RANGE && ((m.x - p.x) * dx + (m.z - p.z) * dz) / Math.max(d, 0.01) > 0.6 && M.lineOfSight(p.x, p.z, m.x, m.z)) {
    if (g.form) { g.stunUntil = now + M.STUN_MS; stun = true; } else g.redUntil = Math.max(g.redUntil, now + 2500);
    p.st.flashes++;
  }
  io.to(room.code).emit('flash', { x: p.x, z: p.z, by: p.id, stun });
  return true;
}

// Découdre un ouvrier changé en poupée
function revive(room, p, id) {
  const g = room.game;
  if (!g || g.winner || !p.alive || p.escaped || (p.id === g.monsterId && g.form)) return false;
  const b = g.bodies.find((q) => q.id === id), t = room.players.get(id);
  if (!b || !t || Date.now() > b.until || dist(p, b) > 3.2) return false;
  g.bodies = g.bodies.filter((q) => q !== b);
  t.alive = true; t.x = b.x; t.z = b.z; p.st.saves++;
  if (t.bot) { t.bs.path = null; t.bs.wait = Date.now() + 1000; }
  io.to(room.code).emit('revived', { id, name: t.name, by: p.name });
  return true;
}

function haunt(room, p, x, z) {
  if (room.state !== 'game' || p.alive || Date.now() - p.lastHaunt < M.HAUNT_MS) return false;
  p.lastHaunt = Date.now();
  io.to(room.code).emit('haunt', { x, z });
  return true;
}

// Un chiffre a été lu : quand les 2 premiers sont trouvés, le courant saute
function markRead(room, p, c) {
  const g = room.game;
  p.st.digits.add(c.digitIndex);
  if (p.id === g.monsterId) return;
  g.read.add(c.digitIndex);
  if (g.power && g.powerCutAt && g.read.has(0) && g.read.has(1)) g.powerCutAt = Math.min(g.powerCutAt, Date.now() + 4000);
}

function setPower(room, on, by) {
  const g = room.game;
  if (g.power === on) return;
  g.power = on;
  if (!on) g.powerBackAt = Date.now() + 45000;
  // Acte 2 : quand le courant revient, les 2 derniers indices apparaissent
  const clues = on && g.nextClues.length > 0;
  if (clues) { g.clues.push(...g.nextClues); g.nextClues = []; }
  io.to(room.code).emit('power', { on, by: by || null, clues });
}

// Expérience gagnée et récompenses de fin de partie
function results(room, winner) {
  const g = room.game, list = [...room.players.values()].map((p) => {
    const won = (winner === 'monstre') === (p.role === 'monstre');
    const s = p.st || { digits: new Set(), saves: 0, catches: 0, flashes: 0 };
    return { id: p.id, name: p.name, digits: s.digits.size, saves: s.saves, catches: s.catches, flashes: s.flashes,
      xp: 20 + (won ? 50 : 0) + (p.escaped ? 20 : 0) + s.digits.size * 15 + s.saves * 25 + s.catches * 20 + s.flashes * 15 };
  });
  const awards = [];
  const top = (key, award) => { const b = list.filter((x) => x.id !== g.monsterId).sort((a, c) => c[key] - a[key])[0]; if (b && b[key] > 0) awards.push({ award, name: b.name, n: b[key] }); };
  top('digits', 'awDetective'); top('saves', 'awHero'); top('flashes', 'awFlash');
  const m = list.find((x) => x.id === g.monsterId);
  if (m && m.catches) awards.push({ award: 'awMonster', name: m.name, n: m.catches });
  if (g.firstCaught) awards.push({ award: 'awFirst', name: g.firstCaught, n: 1 });
  return { players: list, awards };
}

function endGame(room, winner, sacrificed = false) {
  const g = room.game;
  if (!g || g.winner) return;
  g.winner = winner;
  room.state = 'end';
  if (room.pub) room.pubAt = Date.now() + M.PUB_END_MS;
  const m = room.players.get(g.monsterId);
  io.to(room.code).emit('end', {
    winner, monsterId: g.monsterId, monsterName: m ? m.name : '?', code: g.code.join(''),
    escaped: [...room.players.values()].filter((p) => p.escaped).map((p) => p.name),
    sacrificed,
    ...results(room, winner),
  });
  sendLobby(room);
}

function tryCatch(room, monster, target) {
  const g = room.game;
  if (!g || g.winner || !g.form) return false; // il faut être transformé pour attraper
  if (monster.id !== g.monsterId || !target || target.role !== 'ouvrier' || !target.alive || target.escaped) return false;
  if (Date.now() - monster.lastCatch < 3000 || Date.now() < g.stunUntil) return false;
  if (dist(monster, target) > 2.2) return false;
  monster.lastCatch = Date.now();
  target.alive = false;
  target.downs++; monster.st.catches++; g.firstCaught ??= target.name;
  // Première fois : changé en poupée, on peut encore le sauver. Deuxième fois : c'est fini.
  const until = target.downs === 1 ? Date.now() + M.RESCUE_MS : 0;
  g.bodies.push({ id: target.id, x: +target.x.toFixed(2), z: +target.z.toFixed(2), color: target.color, name: target.name, until });
  io.to(room.code).emit('caught', { id: target.id, name: target.name, x: target.x, z: target.z, final: !until });
  return true;
}

// Message de l'usine, envoyé à chaque joueur dans SA langue
function sysChat(room, key, params) {
  for (const q of room.players.values()) {
    if (q.bot) continue;
    io.to(q.id).emit('chat', { name: tr(q.lang, 'sysName'), color: '#ffd60a', text: tr(q.lang, key, params), sys: true });
  }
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

// ---------------------------------------------------------------- Parties publiques
function newRoom(code, extra) {
  const room = { code, adminId: null, players: new Map(), state: 'lobby', game: null, timer: null, lang: 'fr', lastSent: {}, ...extra };
  rooms.set(code, room);
  room.timer = setInterval(() => tick(room), TICK);
  return room;
}
function addBot(room) {
  const used = new Set([...room.players.values()].map((p) => p.name));
  const name = rand(BOT_NAMES.filter((n) => !used.has(n))) || 'Bot', id = 'bot-' + Math.random().toString(36).slice(2, 8);
  const np = newPlayer(id, name, true); np.hat = rand(['helmet', 'helmet', 'helmet', 'party', 'bunny', 'top']);
  room.players.set(id, np);
}
function pubTick(room) {
  const now = Date.now();
  if (now < room.pubAt) return;
  if (room.state === 'end') { // retour à la salle d'attente, on refait le plein de vrais joueurs
    for (const [id, p] of room.players) if (p.bot) room.players.delete(id);
    room.state = 'lobby'; room.game = null; room.pubAt = now + M.PUB_WAIT_MS;
    return sendLobby(room);
  }
  while (room.players.size < M.PUB_SIZE) addBot(room);
  startGame(room);
}
// Un joueur public qui part en pleine partie devient un bot (sinon la partie serait gâchée)
function toBot(room, p) { p.bot = true; initBot(room, p); }

// Phrases rapides, affichées à chacun dans sa langue
function quickSay(room, p, q) {
  const k = q && q.k, now = Date.now();
  if (!M.QUICK.includes(k) || now - (p.lastQuick || 0) < 1200) return;
  const n = Math.min(4, Math.max(1, q.n | 0)), d = Math.min(9, Math.max(0, q.d | 0)), t = room.players.get(q.target);
  if ((k === 'qSus' || k === 'qSafe') && !t) return;
  p.lastQuick = now;
  const r = M.roomAt(p.x, p.z), ghost = room.state === 'game' && !p.alive;
  for (const o of room.players.values()) {
    if (o.bot || (ghost && o.alive)) continue;
    io.to(o.id).emit('chat', { name: p.name, color: p.color, ghost, text: tr(o.lang, k, { n, d, name: t ? t.name : '', room: tr(o.lang, r ? 'room_' + r.id : 'corridor') }) });
  }
  if (ghost || room.state !== 'game') return;
  for (const b of room.players.values()) if (b.bot && b.alive) {
    if (k === 'qDigit') botHearChat(room, b, p, `chiffre ${n} = ${d}`);
    if (k === 'qSus' && b.role === 'ouvrier' && t !== b && Math.random() < 0.4) suspect(b, t.id, 1);
  }
}

function tick(room) {
  const g = room.game;
  if (room.pub && room.state !== 'game') pubTick(room);
  if (room.state !== 'game' || !g) return;
  const now = Date.now();
  // Public : un joueur absent est remplacé par un bot
  if (room.pub && !frozen(g)) for (const p of [...room.players.values()]) if (!p.bot && p.alive && !p.escaped && now - p.lastMove > M.AFK_MS) {
    io.to(p.id).emit('afk'); const k = io.sockets.sockets.get(p.id); if (k && k.data.leave) k.data.leave();
  }
  if (g.sac) sacTick(room);
  if (g.winner) return;
  if (!room.players.has(g.monsterId)) return endGame(room, 'ouvriers');
  if (frozen(g)) { sendState(room); return; }
  for (const p of room.players.values()) if (p.bot) botTick(room, p, TICK / 1000);
  if (g.power && g.powerCutAt && now > g.powerCutAt) { g.powerCutAt = 0; setPower(room, false); }
  if (!g.power && now > g.powerBackAt) setPower(room, true);
  // Piles pour le flash
  for (const b of g.batteries) {
    if (b.at) {
      if (now > b.at) { const free = M.BATTERY_SPOTS.filter(([i, j]) => !g.batteries.some((q) => q.i === i && q.j === j)); [b.i, b.j] = rand(free); b.at = 0; }
      continue;
    }
    const c = M.cellCenter(b.i, b.j);
    for (const p of room.players.values()) {
      if (!p.alive || p.escaped || p.charges >= M.MAX_CHARGES || (p.id === g.monsterId && g.form) || dist(p, c) > 1.4) continue;
      p.charges++; b.at = now + 35000;
      if (!p.bot) io.to(p.id).emit('battery');
      break;
    }
  }
  if (g.openAt && !g.doorOpen && now >= g.openAt) { g.doorOpen = true; io.to(room.code).emit('door', {}); }
  // Évasion
  if (g.doorOpen) {
    for (const p of room.players.values()) {
      if (p.role === 'ouvrier' && p.alive && !p.escaped && p.x >= M.EXIT_X) {
        p.escaped = true;
        io.to(room.code).emit('escaped', { id: p.id, name: p.name });
        sysChat(room, 'sysEscaped', { name: p.name });
      }
    }
  }
  const escaped = [...room.players.values()].filter((p) => p.escaped).length;
  // Les ouvriers gagnent seulement si TOUS les vivants sont sortis
  if (humansLeft(room).length === 0) return endGame(room, escaped > 0 ? 'ouvriers' : 'monstre');
  if (now >= g.endAt) return endGame(room, 'monstre');
  if (!room.players.has(g.monsterId)) return endGame(room, 'ouvriers');
  sendState(room);
}

// ---------------------------------------------------------------- Bots
function initBot(room, b) {
  b.bs = {
    path: null, goal: null, think: 0, known: {}, visited: new Set(), distrust: new Set(),
    wait: 0, repairing: null, announced: new Set(), fakeAt: Date.now() + 25000 + Math.random() * 30000,
    target: null, fleeUntil: 0, huntUntil: 0, susp: {}, nextHunt: Date.now() + 25000 + Math.random() * 30000, // le bot monstre attend son heure
   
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
  const re = /(?:chiffre|digit)\s*(?:n°|n|numéro|numero|#|no\.?)?\s*(\d)\s*(?:=|:|est|is|→|->)\s*(\d)/gi;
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
      if (now < g.stunUntil) return;
      // Transformé : il chasse sa cible, puis redevient humain quand personne ne le voit
      if (!bs.target || !bs.target.alive || bs.target.escaped) {
        let best = null, bd = 1e9;
        for (const h of humans) { const d = dist(b, h); if (d < bd) { bd = d; best = h; } }
        bs.target = bd < (g.openAt ? 200 : 20) ? best : null;
      }
      if (!bs.target || now > bs.huntUntil) {
        if (!seenBy(b, 15) && setForm(room, false)) { bs.nextHunt = now + 18000 + Math.random() * 20000; bs.target = null; bs.path = null; bs.wait = now + 2000; }
        else { if (!bs.path) botRandomRoom(room, b, humans[0]); botMove(room, b, dt, 6.0); }
        return;
      }
      const t = bs.target, td = dist(b, t);
      if (td < 2.0) { if (tryCatch(room, b, t)) { bs.target = null; bs.huntUntil = g.openAt ? now + 40000 : now + 7000; } return; }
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
      botSay(room, b, tr(room.lang, 'botFake').map((t) => t.replace('{n}', idx + 1).replace('{d}', fake))[Math.floor(Math.random() * 3)], 200);
    }
    if (g.openAt && now > g.formReady && setForm(room, true)) { bs.huntUntil = now + 40000; bs.target = null; return; }
    if (now > g.formReady && now > bs.nextHunt) {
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
    if (m && b.charges && now > g.stunUntil && dist(m, b) < 6 && M.lineOfSight(m.x, m.z, b.x, b.z) && Math.random() < 0.08) {
      b.ry = Math.atan2(m.x - b.x, m.z - b.z); useFlash(room, b);
    }
    if (m && dist(m, b) < 16 && M.lineOfSight(m.x, m.z, b.x, b.z) && now > bs.fleeUntil) {
      bs.fleeUntil = now + 2500;
      if (g.doorOpen) botSetGoal(room, b, 47, 17); else botRandomRoom(room, b, m);
      bs.repairing = null;
    }
    if (now < bs.fleeUntil) { botMove(room, b, dt, 6.0); return; }
  }
  // Voit des yeux rouges, et propose un sacrifice s'il est sûr de lui
  if (now < g.redUntil && Math.random() < 0.05) {
    const m = room.players.get(g.monsterId);
    if (m && dist(m, b) < 10 && M.lineOfSight(m.x, m.z, b.x, b.z)) suspect(b, m.id, 2);
  }
  if (!g.sacUsed && !g.sac && Math.random() < 0.004 && Object.values(bs.susp).some((v) => v >= 4)) sacPropose(room, b);
  // Va sauver un copain changé en poupée
  if (bs.saving) {
    const body = g.bodies.find((q) => q.id === bs.saving);
    if (!body || now > body.until) bs.saving = null;
    else if (dist(b, body) < 2) {
      bs.saveAt ??= now + 4000;
      if (now > bs.saveAt) { revive(room, b, body.id); bs.saving = null; bs.saveAt = null; }
      return;
    } else {
      bs.saveAt = null;
      if (!bs.path) botSetGoal(room, b, Math.floor(body.x / M.CELL), Math.floor(body.z / M.CELL));
      if (!bs.path) bs.saving = null; else botMove(room, b, dt, 4.6);
      return;
    }
  } else if (!g.form && Math.random() < 0.01) {
    const body = g.bodies.find((q) => q.until > now + 8000 && dist(q, b) < 45);
    if (body) { bs.saving = body.id; bs.saveAt = null; bs.path = null; bs.repairing = null; return; }
  }
  if (g.doorOpen) {
    if (!bs.goal || bs.goal[0] !== 48) botSetGoal(room, b, 48, 18);
    botMove(room, b, dt, 4.5);
    return;
  }
  // Un bot va remettre le courant
  const fz = M.cellCenter(...M.FUSE_CELL);
  if (!g.power && (g.fuseBot === b.id || !room.players.get(g.fuseBot)?.alive)) {
    g.fuseBot = b.id;
    if (dist(b, fz) < 2) { bs.fuseAt ??= now + 3500; if (now > bs.fuseAt) { setPower(room, true, b.name); bs.fuseAt = null; } return; }
    if (!bs.path || bs.goal[0] !== M.FUSE_CELL[0] || bs.goal[1] !== M.FUSE_CELL[1]) botSetGoal(room, b, ...M.FUSE_CELL);
    botMove(room, b, dt, 4.2); return;
  }
  // La porte s'ouvre : tout le monde attend devant
  if (g.openAt && !g.doorOpen) {
    if (!bs.gather) { bs.gather = true; bs.repairing = null; botSetGoal(room, b, 40 + Math.floor(Math.random() * 5), 16 + Math.floor(Math.random() * 4)); }
    if (bs.path) botMove(room, b, dt, 4.6);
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
  markRead(room, b, c);
  const before = b.bs.known[c.digitIndex];
  b.bs.known[c.digitIndex] = { d, src: 'self' };
  if (before && before.d !== d && before.src !== 'self') {
    b.bs.distrust.add(before.src); suspect(b, before.src, 1);
    const liar = room.players.get(before.src);
    if (liar) botSay(room, b, tr(room.lang, 'botLiar', { name: liar.name, n: c.digitIndex + 1, d, x: before.d }));
    b.bs.announced.add(c.digitIndex);
    return;
  }
  if (before && before.d === d) return; // déjà annoncé par quelqu'un d'autre
  if (!b.bs.announced.has(c.digitIndex)) {
    b.bs.announced.add(c.digitIndex);
    const roomName = tr(room.lang, 'room_' + c.room);
    botSay(room, b, rand(tr(room.lang, 'botFound')).replace('{n}', c.digitIndex + 1).replace('{d}', d).replace('{room}', roomName));
  }
}

function submitCode(room, p, guess) {
  const g = room.game;
  if (g.openAt) return { ok: true };
  if (Date.now() < p.keypadLock) return { ok: false, locked: true };
  if (dist(p, M.KEYPAD_POS) > 4) return { ok: false, far: true };
  if (!/^\d{4}$/.test(guess)) return { ok: false };
  if (guess === g.code.join('')) {
    // Acte 3 : la porte met du temps à s'ouvrir, et le monstre devient enragé
    g.openAt = Date.now() + M.DOOR_MS;
    g.formReady = Math.min(g.formReady, Date.now());
    io.to(room.code).emit('doorSoon', { by: p.name });
    sysChat(room, 'sysDoor', { name: p.name });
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
    botSay(room, p, tr(room.lang, 'botWrong'), 800);
  }
  return { ok: false };
}

// ---------------------------------------------------------------- Sockets
io.on('connection', (socket) => {
  let room = null;
  let lang = 'fr';
  const L = (key, params) => tr(lang, key, params);
  socket.on('lang', (l) => {
    if (!STR[l]) return;
    lang = l;
    const p = room && room.players.get(socket.id);
    if (p) p.lang = l;
    if (room && room.adminId === socket.id) room.lang = l;
  });
  const me = () => room && room.players.get(socket.id);
  // Pendant le sacrifice, tout est figé sauf le chat et les choix
  const FROZEN = new Set(['pos', 'readClue', 'repair', 'sabotage', 'catch', 'transform', 'flash', 'revive', 'haunt', 'fuse', 'code']);
  socket.use(([ev], next) => { if (!(FROZEN.has(ev) && room && frozen(room.game))) next(); });
  socket.on('sacPropose', (ack) => { const p = me(); if (!p || room.state !== 'game') return; const e = sacPropose(room, p); if (ack) ack(e ? { error: L(e) } : { ok: true }); });
  socket.on('sacVote', (yes) => { const p = me(), g = room && room.game; if (p && g && g.sac && g.sac.phase === 'vote' && p.alive && !p.escaped) g.sac.votes[p.id] = !!yes; });
  socket.on('sacChoose', (id) => { const p = me(); if (p && room.state === 'game') sacChoose(room, p, id); });

  socket.on('create', ({ name, lang: l, hat }, ack) => {
    if (STR[l]) lang = l;
    if (room) return ack && ack({ error: L('errInRoom') });
    if (rooms.size >= M.MAX_ROOMS) return ack && ack({ error: L('errBusy') });
    const code = makeCode();
    room = newRoom(code, { adminId: socket.id, lang });
    { const np = newPlayer(socket.id, cleanName(name)); np.lang = lang; np.hat = okHat(hat); room.players.set(socket.id, np); }
    socket.join(code);
    ack && ack({ ok: true, code, you: socket.id });
    sendLobby(room);
  });

  // Jouer en ligne : rejoint une salle publique qui attend, ou en ouvre une
  socket.on('playPublic', ({ name, lang: l, hat } = {}, ack) => {
    if (STR[l]) lang = l;
    if (room) return ack && ack({ error: L('errInRoom') });
    let r = [...rooms.values()].filter((q) => q.pub && q.state === 'lobby' && q.players.size < M.MAX_PLAYERS && q.pubAt - Date.now() > 1500).sort((a, b) => b.players.size - a.players.size)[0];
    if (!r) {
      if (rooms.size >= M.MAX_ROOMS) return ack && ack({ error: L('errBusy') });
      r = newRoom(makeCode(), { pub: true, lang, pubAt: Date.now() + M.PUB_WAIT_MS });
    }
    room = r;
    const np = newPlayer(socket.id, cleanName(name)); np.lang = lang; np.hat = okHat(hat);
    while ([...room.players.values()].some((q) => q.name === np.name)) np.name = np.name.slice(0, 12) + (2 + Math.floor(Math.random() * 90));
    room.players.set(socket.id, np);
    socket.join(room.code);
    if (room.players.size >= M.MAX_PLAYERS) room.pubAt = Math.min(room.pubAt, Date.now() + 4000); // complet : on lance
    ack && ack({ ok: true, you: socket.id });
    sendLobby(room);
  });
  socket.on('quick', (q) => { const p = me(); if (p && room.pub) quickSay(room, p, q); });

  socket.on('join', ({ name, code, lang: l, hat }, ack) => {
    if (STR[l]) lang = l;
    if (room) return ack && ack({ error: L('errInRoom') });
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r || r.pub) return ack && ack({ error: L('errNoRoom') });
    if (r.state !== 'lobby') return ack && ack({ error: L('errStarted') });
    if (r.players.size >= M.MAX_PLAYERS) return ack && ack({ error: L('errFull') });
    room = r;
    { const np = newPlayer(socket.id, cleanName(name)); np.lang = lang; np.hat = okHat(hat); room.players.set(socket.id, np); }
    socket.join(room.code);
    ack && ack({ ok: true, code: room.code, you: socket.id });
    sendLobby(room);
  });

  socket.on('addBot', () => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby' || room.players.size >= M.MAX_PLAYERS) return;
    const used = new Set([...room.players.values()].map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot';
    const id = 'bot-' + Math.random().toString(36).slice(2, 8);
    const np = newPlayer(id, name, true); np.hat = rand(['helmet', 'helmet', 'helmet', 'party', 'bunny', 'top']);
    room.players.set(id, np);
    sendLobby(room);
  });

  socket.on('removeBot', (id) => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby') return;
    const p = room.players.get(id);
    if (p && p.bot) { room.players.delete(id); sendLobby(room); }
  });

  socket.on('start', (ack) => {
    if (!room || room.adminId !== socket.id || room.state !== 'lobby') return;
    if (room.players.size < 3) return ack && ack({ error: L('errMin') });
    startGame(room);
    ack && ack({ ok: true });
  });

  socket.on('pos', (d) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive || p.escaped) return;
    if (typeof d?.x !== 'number' || typeof d?.z !== 'number') return;
    if (p.id === room.game.monsterId && Date.now() < room.game.stunUntil) return; // aveuglé
    // petite vérification anti-téléportation
    if (Math.hypot(d.x - p.x, d.z - p.z) > 6) return;
    if (Math.hypot(d.x - p.x, d.z - p.z) > 0.05 || Math.abs((+d.ry || 0) - p.ry) > 0.05) p.lastMove = Date.now();
    p.x = d.x; p.z = d.z; p.ry = +d.ry || 0;
  });

  socket.on('readClue', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return ack && ack({ error: 'Trop loin' });
    if (c.type === 'machine' && !c.repaired) return ack && ack({ needsRepair: true });
    markRead(room, p, c);
    ack && ack({ text: clueText(room, c, lang), digitIndex: c.digitIndex });
  });

  socket.on('repair', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || c.type !== 'machine' || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return;
    c.repaired = true;
    markRead(room, p, c);
    ack && ack({ text: clueText(room, c, lang), digitIndex: c.digitIndex });
  });

  // Le monstre peut cacher un indice ailleurs (ou casser une machine)
  socket.on('sabotage', (id, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || p.id !== room.game.monsterId) return;
    const c = room.game.clues.find((c) => c.id === id);
    if (!c || dist(p, M.cellCenter(c.i, c.j)) > 3.5) return;
    if (c.sabotagedAt && Date.now() - c.sabotagedAt < 45000) return ack && ack({ error: L('errSabRecent') });
    c.sabotagedAt = Date.now();
    if (c.type === 'machine' && c.repaired) { c.repaired = false; return ack && ack({ ok: true, text: L('sabBroke') }); }
    const used = new Set([...room.game.clues, ...room.game.nextClues].map((k) => k.room));
    const free = Object.keys(M.CLUE_SPOTS).filter((r) => !used.has(r));
    const r = rand(free.length ? free : Object.keys(M.CLUE_SPOTS));
    const [i, j] = rand(M.CLUE_SPOTS[r]);
    Object.assign(c, { room: r, i, j });
    ack && ack({ ok: true, text: L('sabHidden', { room: L('room_' + r) }) });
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
    ack && ack(ok ? { ok: true } : { error: L('errTooSoon') });
  });
  socket.on('flash', () => { const p = me(); if (p && room.state === 'game') useFlash(room, p); });
  socket.on('revive', (id) => { const p = me(); if (p && room.state === 'game') revive(room, p, id); });
  socket.on('haunt', (d) => { const p = me(); if (p && typeof d?.x === 'number' && typeof d?.z === 'number') haunt(room, p, d.x, d.z); });
  socket.on('fuse', () => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive || room.game.power || dist(p, M.cellCenter(...M.FUSE_CELL)) > 3.5) return;
    setPower(room, true, p.name);
  });
  // Rejouer tout de suite, sans repasser par le salon
  socket.on('again', (ack) => {
    if (!room || room.adminId !== socket.id || room.state !== 'end') return;
    if (room.players.size < 3) return ack && ack({ error: L('errMin') });
    startGame(room);
  });

  socket.on('code', (guess, ack) => {
    const p = me();
    if (!p || room.state !== 'game' || !p.alive || p.escaped) return;
    ack && ack(submitCode(room, p, String(guess)));
  });

  socket.on('chat', (text) => { const p = me(); if (p && !room.pub) handleChat(room, p, text); });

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
    if (r.pub && r.state === 'game' && p) toBot(r, p); else r.players.delete(socket.id);
    const humans = [...r.players.values()].filter((q) => !q.bot);
    if (humans.length === 0) { clearInterval(r.timer); rooms.delete(r.code); return; }
    if (r.adminId && r.adminId === socket.id) r.adminId = humans[0].id;
    if (p && r.state === 'game' && !r.pub) sysChat(r, 'sysLeft', { name: p.name });
    sendLobby(r);
  };
  socket.data.leave = leave;
  socket.on('leave', leave);
  socket.on('disconnect', leave);
});

const PORT = process.env.PORT || 3000;
http.listen(PORT, () => console.log(`L'Usine Imposteur tourne sur http://localhost:${PORT}`));
