// Carte de l'usine — utilisée par le serveur ET par le navigateur.
// La carte est une grille : chaque case fait CELL mètres de côté.
export const CELL = 3;
export const W = 50;
export const H = 36;

// Types de cases
export const WALL = 0, FLOOR = 1, PROP = 2, DOOR = 3, EXIT = 4;

export const ROOMS = [
  { id: 'hall', name: "Hall d'entrée", x: 2, y: 15, w: 8, h: 6 },
  { id: 'atelier', name: 'Grand atelier', x: 16, y: 13, w: 12, h: 10 },
  { id: 'chaine', name: 'Chaîne de montage', x: 14, y: 2, w: 16, h: 7 },
  { id: 'entrepot', name: 'Entrepôt', x: 14, y: 27, w: 16, h: 7 },
  { id: 'bureau', name: 'Bureau du directeur', x: 4, y: 3, w: 7, h: 6 },
  { id: 'machines', name: 'Salle des machines', x: 4, y: 27, w: 7, h: 6 },
  { id: 'peluches', name: 'Atelier des peluches', x: 34, y: 3, w: 9, h: 7 },
  { id: 'vestiaires', name: 'Vestiaires', x: 34, y: 26, w: 9, h: 7 },
  { id: 'sortie', name: 'Sas de sortie', x: 38, y: 15, w: 8, h: 6 },
];

const CORRIDORS = [
  [10, 17, 6, 2], // hall -> atelier
  [21, 9, 2, 4], // atelier -> chaîne
  [21, 23, 2, 4], // atelier -> entrepôt
  [11, 5, 3, 2], // bureau -> chaîne
  [11, 29, 3, 2], // machines -> entrepôt
  [6, 9, 2, 6], // bureau -> hall
  [6, 21, 2, 6], // machines -> hall
  [30, 5, 4, 2], // chaîne -> peluches
  [30, 29, 4, 2], // entrepôt -> vestiaires
  [38, 10, 2, 5], // peluches -> sortie
  [38, 21, 2, 5], // vestiaires -> sortie
  [28, 18, 10, 1], // couloir sombre atelier -> sortie
];

// Objets qui bloquent le passage (x, y, largeur, hauteur en cases + type pour le dessin)
export const PROPS = [
  { x: 17, y: 4, w: 10, h: 1, type: 'tapis' }, { x: 17, y: 6, w: 4, h: 1, type: 'tapis' }, { x: 23, y: 6, w: 4, h: 1, type: 'tapis' },
  { x: 16, y: 29, w: 4, h: 1, type: 'etagere' }, { x: 24, y: 29, w: 4, h: 1, type: 'etagere' },
  { x: 16, y: 31, w: 4, h: 1, type: 'etagere' }, { x: 24, y: 31, w: 4, h: 1, type: 'etagere' },
  { x: 18, y: 15, w: 2, h: 2, type: 'etabli' }, { x: 24, y: 19, w: 2, h: 2, type: 'etabli' },
  { x: 37, y: 6, w: 3, h: 2, type: 'peluches' },
];

export const DOOR_CELLS = [[46, 17], [46, 18]];
export const EXIT_X = 47 * CELL; // au-delà de cette position x, on est dehors
export const SPAWN_ROOM = 'hall';
export const KEYPAD_POS = { x: 45.5 * CELL, z: 16.2 * CELL }; // près de la porte
export const DOOR_POS = { x: 46.5 * CELL, z: 18 * CELL };

// Emplacements possibles des indices (une seule par pièce sera utilisée)
export const CLUE_SPOTS = {
  bureau: [[5, 4], [9, 7]],
  machines: [[5, 31], [9, 28]],
  chaine: [[16, 3], [28, 7], [24, 5]],
  entrepot: [[18, 30], [26, 32], [22, 28]],
  peluches: [[36, 4], [41, 8]],
  vestiaires: [[36, 31], [41, 27]],
  atelier: [[17, 21], [26, 14]],
};

function buildGrid() {
  const g = [];
  for (let y = 0; y < H; y++) g.push(new Array(W).fill(WALL));
  const carve = (x, y, w, h, v) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) g[j][i] = v;
  };
  for (const r of ROOMS) carve(r.x, r.y, r.w, r.h, FLOOR);
  for (const c of CORRIDORS) carve(c[0], c[1], c[2], c[3], FLOOR);
  for (const p of PROPS) carve(p.x, p.y, p.w, p.h, PROP);
  // caisses dans les coins des pièces (sauf hall, atelier et sortie)
  for (const r of ROOMS) {
    if (['hall', 'sortie', 'atelier'].includes(r.id)) continue;
    g[r.y][r.x] = PROP; g[r.y][r.x + r.w - 1] = PROP;
    g[r.y + r.h - 1][r.x] = PROP; g[r.y + r.h - 1][r.x + r.w - 1] = PROP;
  }
  for (const [x, y] of DOOR_CELLS) g[y][x] = DOOR;
  carve(47, 17, 2, 2, EXIT);
  return g;
}

export const GRID = buildGrid();

export function cellAt(x, z) {
  const i = Math.floor(x / CELL), j = Math.floor(z / CELL);
  if (i < 0 || j < 0 || i >= W || j >= H) return WALL;
  return GRID[j][i];
}

export function isBlocked(x, z, doorOpen) {
  const c = cellAt(x, z);
  return c === WALL || c === PROP || (c === DOOR && !doorOpen);
}

export function cellCenter(i, j) {
  return { x: (i + 0.5) * CELL, z: (j + 0.5) * CELL };
}

export function roomAt(x, z) {
  const i = Math.floor(x / CELL), j = Math.floor(z / CELL);
  for (const r of ROOMS) if (i >= r.x && i < r.x + r.w && j >= r.y && j < r.y + r.h) return r;
  return null;
}

// Ligne de vue entre deux points (murs et gros objets bloquent la vue)
export function lineOfSight(x1, z1, x2, z2) {
  const d = Math.hypot(x2 - x1, z2 - z1);
  const steps = Math.ceil(d / 0.5);
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const c = cellAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t);
    if (c === WALL || c === PROP || c === DOOR) return false;
  }
  return true;
}

// Chemin le plus court (en cases) — utilisé par les bots
export function findPath(fromX, fromZ, toI, toJ, doorOpen) {
  const si = Math.floor(fromX / CELL), sj = Math.floor(fromZ / CELL);
  const ok = (i, j) => {
    if (i < 0 || j < 0 || i >= W || j >= H) return false;
    const c = GRID[j][i];
    return c === FLOOR || c === EXIT || (c === DOOR && doorOpen);
  };
  if (!ok(toI, toJ)) return null;
  const prev = new Map();
  const key = (i, j) => j * W + i;
  const q = [[si, sj]];
  prev.set(key(si, sj), -1);
  while (q.length) {
    const [i, j] = q.shift();
    if (i === toI && j === toJ) break;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj;
      if (!ok(ni, nj) || prev.has(key(ni, nj))) continue;
      prev.set(key(ni, nj), key(i, j));
      q.push([ni, nj]);
    }
  }
  if (!prev.has(key(toI, toJ))) return null;
  const path = [];
  let k = key(toI, toJ);
  while (k !== -1 && k !== key(si, sj)) {
    path.push([k % W, Math.floor(k / W)]);
    k = prev.get(k);
  }
  return path.reverse();
}

export const DIGIT_WORDS = ['ZÉRO', 'UN', 'DEUX', 'TROIS', 'QUATRE', 'CINQ', 'SIX', 'SEPT', 'HUIT', 'NEUF'];

export const COLORS = [
  '#e63946', '#4895ef', '#52b788', '#f4a261', '#b5179e',
  '#ffd60a', '#90e0ef', '#ff8fab', '#a7c957', '#adb5bd',
];

export const GAME_SECONDS = 300;
export const MAX_PLAYERS = 10;

// ---- Règles de rythme (version 7)
export const FORM_RECHARGE_MS = 4000; // petite attente entre deux transformations
export const RED_EYES_MS = 10000;     // ses yeux restent rouges après
export const RESCUE_MS = 45000;       // temps pour sauver un ouvrier changé en poupée
export const STUN_MS = 4000;
export const FLASH_RANGE = 9;
export const MAX_CHARGES = 2;
export const HAUNT_MS = 12000;
export const FUSE_CELL = [9, 32];
export const BATTERY_SPOTS = [[8, 20], [27, 22], [22, 3], [22, 33], [38, 4], [38, 30], [12, 5], [44, 20]];
// Chapeaux à débloquer : [identifiant, niveau]
export const HATS = [['helmet', 1], ['party', 2], ['bunny', 3], ['top', 4], ['horns', 6], ['halo', 8], ['crown', 10]];
export const DOOR_MS = 20000; // la porte met 20 s à s'ouvrir après le bon code
// ---- Le sacrifice (une seule fois par partie)
export const SAC_VOTE_MS = 15000;   // vote : on fait un sacrifice ou pas ?
export const SAC_TALK_MS = 30000;   // discussion
export const SAC_WHEEL_MS = 6000;   // la roue tourne
export const SAC_CHOOSE_MS = 15000; // la personne tirée au sort choisit
export const SAC_SCENE_MS = 9000;   // la scène
export const SAC_RETRY_MS = 30000;  // attente si le vote est refusé
export const SAC_CELL = [22, 18];
// ---- Parties publiques
export const PUB_WAIT_MS = 25000;  // attente avant de lancer une partie publique
export const PUB_SIZE = 7;         // les bots complètent jusqu'à ce nombre
export const PUB_END_MS = 12000;   // temps pour lire l'écran de fin
export const AFK_MS = 60000;       // un joueur public qui ne bouge plus est remplacé
export const MAX_ROOMS = 40;
// Phrases rapides : en public, pas de texte libre entre inconnus
export const QUICK = ['qDigit', 'qSus', 'qSafe', 'qNotMe', 'qHelp', 'qClue', 'qFuse', 'qFollow', 'qSac', 'qYes', 'qNo', 'qThanks'];
