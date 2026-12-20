// L'Usine Imposteur — le jeu dans le navigateur
import * as THREE from 'three';
import * as M from '/shared/map.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* rien */ } },
};
const socket = io();

// ------------------------------------------------------------ État
let myName = store.get('usine-pseudo') || '';
let myId = null;
let lobby = null;
let role = null;
let gs = null; // dernier état reçu du serveur
let inGame = false, ended = false, firstState = true;
let myForm = false; // je suis le monstre et je suis transformé
const me = { x: 0, z: 0, yaw: 0, pitch: 0, stamina: 100, alive: true, escaped: false };
const keys = {};
let myClues = [];
let lastCatch = 0;
let target = null; // objet devant moi avec lequel on peut interagir
let repairT = 0, transformT = 0;
let spectIdx = 0;
let lastSend = 0;
let bob = 0;

// ------------------------------------------------------------ Écrans
function showScreen(id) {
  for (const s of ['screen-name', 'screen-menu', 'screen-lobby']) $(s).classList.toggle('hidden', s !== id);
}
const overlayOpen = () => ['clue-popup', 'keypad', 'end'].some((o) => !$(o).classList.contains('hidden'));
const chatOpen = () => $('chat').classList.contains('open');

$('name-input').value = myName;
$('name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('name-ok').click(); });
$('name-ok').onclick = () => {
  const n = $('name-input').value.replace(/[<>]/g, '').trim().slice(0, 14);
  if (!n) { $('name-input').focus(); return; }
  myName = n; store.set('usine-pseudo', n);
  $('menu-name').textContent = n;
  showScreen('screen-menu');
  initAudio();
};
$('btn-rename').onclick = () => showScreen('screen-name');
$('btn-create').onclick = () => {
  initAudio();
  socket.emit('create', { name: myName }, (r) => {
    if (r.error) { $('menu-error').textContent = r.error; return; }
    myId = r.you;
  });
};
$('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });
$('btn-join').onclick = () => {
  initAudio();
  const code = $('code-input').value.trim().toUpperCase();
  if (code.length !== 4) { $('menu-error').textContent = 'Le code fait 4 lettres.'; return; }
  socket.emit('join', { name: myName, code }, (r) => {
    if (r.error) { $('menu-error').textContent = r.error; return; }
    myId = r.you; $('menu-error').textContent = '';
  });
};
$('btn-addbot').onclick = () => socket.emit('addBot');
$('btn-start').onclick = () => socket.emit('start', (r) => { if (r && r.error) $('lobby-error').textContent = r.error; });
$('btn-leave').onclick = () => { socket.emit('leave'); lobby = null; showScreen('screen-menu'); };
$('btn-back').onclick = () => socket.emit('backToLobby');

socket.on('lobby', (info) => {
  lobby = info;
  if (info.state === 'lobby') {
    if (inGame) exitGame();
    showScreen('screen-lobby');
    renderLobby();
  }
  if (info.state === 'end') {
    $('btn-back').classList.toggle('hidden', info.adminId !== myId);
    $('end-wait').classList.toggle('hidden', info.adminId === myId);
  }
});

function renderLobby() {
  const admin = lobby.adminId === myId;
  $('lobby-code').textContent = lobby.code;
  $('lobby-admin').classList.toggle('hidden', !admin);
  $('lobby-wait').classList.toggle('hidden', admin);
  $('lobby-error').textContent = '';
  const ul = $('lobby-players');
  ul.innerHTML = '';
  for (const p of lobby.players) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = (p.id === lobby.adminId ? '👑 ' : '') + p.name + (p.bot ? ' 🤖' : '') + (p.id === myId ? ' (toi)' : '');
    li.appendChild(name);
    if (admin && p.bot) {
      const b = document.createElement('button');
      b.textContent = '✕';
      b.onclick = () => socket.emit('removeBot', p.id);
      li.appendChild(b);
    }
    ul.appendChild(li);
  }
  $('btn-start').textContent = `Lancer la partie (${lobby.players.length}/10)`;
}

// ------------------------------------------------------------ Son (fabriqué par le code)
let ac = null, master = null, noiseBuf = null, drone = null;
function initAudio() {
  if (ac) return;
  try {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain(); master.gain.value = 0.5; master.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch { ac = null; }
}
function tone(freq, dur, type = 'sine', vol = 0.2, slideTo = null, delay = 0) {
  if (!ac) return;
  const t = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.05);
}
function noise(dur, vol, freq, type = 'lowpass', delay = 0) {
  if (!ac) return;
  const t = ac.currentTime + delay;
  const s = ac.createBufferSource(); s.buffer = noiseBuf;
  const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq;
  const g = ac.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + 0.05);
}
const sfx = {
  clue() { tone(880, 0.15, 'triangle', 0.15); tone(1320, 0.3, 'triangle', 0.12, null, 0.12); },
  back() { tone(300, 0.6, 'sine', 0.12, 120); },
  scream(vol = 0.3) { noise(0.9, vol, 1400, 'bandpass'); tone(900, 0.9, 'sawtooth', vol * 0.4, 180); },
  door() { noise(1.8, 0.3, 180); tone(55, 1.8, 'sawtooth', 0.12, 40); },
  wrong() { tone(120, 0.45, 'square', 0.12); },
  beat(vol) { tone(58, 0.14, 'sine', vol); tone(52, 0.16, 'sine', vol * 0.8, null, 0.22); },
  step() { noise(0.06, 0.05, 500); },
  reveal() { tone(70, 2, 'sawtooth', 0.25, 35); noise(1.2, 0.25, 600, 'bandpass'); },
  win() { [523, 659, 784, 1046].forEach((f, k) => tone(f, 0.35, 'triangle', 0.15, null, k * 0.15)); },
  lose() { [392, 330, 262, 196].forEach((f, k) => tone(f, 0.5, 'sawtooth', 0.1, null, k * 0.25)); },
};
function startDrone() {
  if (!ac || drone) return;
  const g = ac.createGain(); g.gain.value = 0.05;
  const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 180;
  const o1 = ac.createOscillator(), o2 = ac.createOscillator();
  o1.type = o2.type = 'sawtooth'; o1.frequency.value = 46; o2.frequency.value = 47.3;
  o1.connect(f); o2.connect(f); f.connect(g); g.connect(master); o1.start(); o2.start();
  drone = { o1, o2, g };
}
function stopDrone() { if (drone) { drone.o1.stop(); drone.o2.stop(); drone = null; } }

// ------------------------------------------------------------ 3D
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const IS_TOUCH = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
if (IS_TOUCH) document.body.classList.add('touch');
renderer.setPixelRatio(Math.min(window.devicePixelRatio, IS_TOUCH ? 1 : 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x030303);
scene.fog = new THREE.FogExp2(0x030303, 0.06);
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 200);
scene.add(camera);
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

const ambient = new THREE.AmbientLight(0x8890a0, 0.55);
scene.add(ambient);
const flashlight = new THREE.SpotLight(0xfff1d0, 45, 32, 0.5, 0.55, 1);
flashlight.position.set(0.2, -0.15, 0);
camera.add(flashlight);
flashlight.target.position.set(0, -0.1, -1);
camera.add(flashlight.target);

function canvasTex(size, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function grime(g, s, n, a) {
  for (let k = 0; k < n; k++) {
    g.fillStyle = `rgba(0,0,0,${Math.random() * a})`;
    const r = 2 + Math.random() * s * 0.035;
    g.beginPath(); g.arc(Math.random() * s, Math.random() * s, r, 0, 7); g.fill();
  }
}
const wallTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#5d6b5e'; g.fillRect(0, 0, s, s);
  g.fillStyle = '#7a8a78'; g.fillRect(0, 0, s, s * 0.45);
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 2;
  for (let y = s * 0.5; y < s; y += 32) for (let x = 0; x < s; x += 32) g.strokeRect(x, y, 32, 32);
  g.fillStyle = '#8a1c1c'; g.fillRect(0, s * 0.45, s, 10);
  grime(g, s, 260, 0.22);
  g.fillStyle = 'rgba(40,20,10,.35)';
  for (let k = 0; k < 8; k++) g.fillRect(Math.random() * s, s * 0.45, 3, Math.random() * s * 0.5);
});
const floorTex = canvasTex(256, (g, s) => {
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    g.fillStyle = (x + y) % 2 ? '#3b3530' : '#4a443c'; g.fillRect(x * 64, y * 64, 64, 64);
  }
  grime(g, s, 300, 0.3);
}, M.W, M.H);
const crateTex = canvasTex(128, (g, s) => {
  g.fillStyle = '#7a5a34'; g.fillRect(0, 0, s, s);
  g.strokeStyle = '#4a3418'; g.lineWidth = 6; g.strokeRect(3, 3, s - 6, s - 6);
  g.beginPath(); g.moveTo(0, 0); g.lineTo(s, s); g.moveTo(s, 0); g.lineTo(0, s); g.stroke();
  grime(g, s, 30, 0.2);
});
const glowTex = canvasTex(64, (g, s) => {
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, 'rgba(255,240,180,1)'); gr.addColorStop(0.3, 'rgba(255,210,90,.6)'); gr.addColorStop(1, 'rgba(255,200,80,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
});

const WALL_H = 6;
const roomLights = [];
function buildWorld() {
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(M.W * M.CELL, M.H * M.CELL), new THREE.MeshLambertMaterial({ map: floorTex }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(M.W * M.CELL / 2, 0, M.H * M.CELL / 2);
  scene.add(floor);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(M.W * M.CELL, M.H * M.CELL), new THREE.MeshLambertMaterial({ color: 0x1a1a1a }));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(M.W * M.CELL / 2, WALL_H, M.H * M.CELL / 2);
  scene.add(ceil);

  const walls = [], props = [];
  for (let j = 0; j < M.H; j++) for (let i = 0; i < M.W; i++) {
    const c = M.GRID[j][i];
    if (c === M.WALL) {
      let edge = false;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const r = M.GRID[j + dj]; const v = r && r[i + di];
        if (v !== undefined && v !== M.WALL) edge = true;
      }
      if (edge) walls.push([i, j]);
    } else if (c === M.PROP) props.push([i, j]);
  }
  const wm = new THREE.InstancedMesh(new THREE.BoxGeometry(M.CELL, WALL_H, M.CELL), new THREE.MeshLambertMaterial({ map: wallTex }), walls.length);
  const mtx = new THREE.Matrix4();
  walls.forEach(([i, j], k) => { mtx.makeTranslation((i + 0.5) * M.CELL, WALL_H / 2, (j + 0.5) * M.CELL); wm.setMatrixAt(k, mtx); });
  scene.add(wm);

  const pm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ map: crateTex }), props.length);
  const col = new THREE.Color();
  props.forEach(([i, j], k) => {
    const h = 1.6 + ((i * 7 + j * 13) % 5) * 0.35;
    const s = M.CELL * 0.92;
    mtx.compose(new THREE.Vector3((i + 0.5) * M.CELL, h / 2, (j + 0.5) * M.CELL), new THREE.Quaternion(), new THREE.Vector3(s, h, s));
    pm.setMatrixAt(k, mtx);
    pm.setColorAt(k, col.setHSL(0.08, 0.3, 0.45 + ((i + j) % 3) * 0.12));
  });
  scene.add(pm);

  // Une lampe qui grésille dans chaque pièce
  for (const r of M.ROOMS) {
    const L = new THREE.PointLight(r.id === 'sortie' ? 0xff4040 : 0xffc890, 22, Math.max(r.w, r.h) * M.CELL * 0.9, 1);
    L.position.set((r.x + r.w / 2) * M.CELL, WALL_H - 0.6, (r.y + r.h / 2) * M.CELL);
    scene.add(L);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe0a0 }));
    bulb.position.copy(L.position); scene.add(bulb);
    roomLights.push({ L, bulb, base: L.intensity, off: 0 });
  }

  // Porte de sortie
  const dmat = new THREE.MeshLambertMaterial({ color: 0x6b1a1a });
  doorMesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4.5, 2 * M.CELL), dmat);
  doorMesh.position.set(M.DOOR_POS.x, 2.25, M.DOOR_POS.z); scene.add(doorMesh);
  const stripes = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.3, 2 * M.CELL), new THREE.MeshLambertMaterial({ color: 0xffcc00 }));
  stripes.position.y = 0.8; doorMesh.add(stripes);
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(M.CELL, WALL_H - 4.5, 2 * M.CELL), new THREE.MeshLambertMaterial({ map: wallTex }));
  lintel.position.set(M.DOOR_POS.x, 4.5 + (WALL_H - 4.5) / 2, M.DOOR_POS.z); scene.add(lintel);
  doorLamp = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
  doorLamp.position.set(M.DOOR_POS.x - 1.6, 4.9, M.DOOR_POS.z); scene.add(doorLamp);
  const daylight = new THREE.Mesh(new THREE.PlaneGeometry(2 * M.CELL, WALL_H), new THREE.MeshBasicMaterial({ color: 0xdfefff }));
  daylight.rotation.y = -Math.PI / 2; daylight.position.set(49 * M.CELL - 0.01, WALL_H / 2, M.DOOR_POS.z); scene.add(daylight);
  exitLight = new THREE.PointLight(0xdfefff, 0, 30, 1);
  exitLight.position.set(47.5 * M.CELL, 3, M.DOOR_POS.z); scene.add(exitLight);

  // Clavier à code
  const kp = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.7, 0.5), new THREE.MeshLambertMaterial({ color: 0x333a40 }));
  kp.position.set(46 * M.CELL - 0.08, 1.4, M.KEYPAD_POS.z); scene.add(kp);
  const kpScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.35, 0.15), new THREE.MeshBasicMaterial({ color: 0x30ff60 }));
  kpScreen.rotation.y = -Math.PI / 2; kpScreen.position.set(-0.08, 0.2, 0); kp.add(kpScreen);
}
let doorMesh, doorLamp, exitLight;
buildWorld();

// ------------------------------------------------------------ Personnages
const skin = new THREE.MeshLambertMaterial({ color: 0xf1c27d });
const black = new THREE.MeshBasicMaterial({ color: 0x111111 });
const pants = new THREE.MeshLambertMaterial({ color: 0x2b2d42 });
const helmetMat = new THREE.MeshLambertMaterial({ color: 0xffc300 });

function limb(w, h, mat, x, y) {
  const pivot = new THREE.Group(); pivot.position.set(x, y, 0);
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), mat); m.position.y = -h / 2;
  pivot.add(m); return pivot;
}
function makeWorker(color) {
  const g = new THREE.Group();
  const cloth = new THREE.MeshLambertMaterial({ color });
  const legL = limb(0.18, 0.8, pants, -0.12, 0.82), legR = limb(0.18, 0.8, pants, 0.12, 0.82);
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.45, 4, 10), cloth); body.position.y = 1.15;
  const armL = limb(0.13, 0.62, cloth, -0.4, 1.45), armR = limb(0.13, 0.62, cloth, 0.4, 1.45);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), skin); head.position.y = 1.72;
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmetMat); helmet.position.y = 1.76;
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.03, 16), helmetMat); brim.position.y = 1.76;
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 4), black); eyeL.position.set(-0.08, 1.73, 0.2);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.08;
  g.add(legL, legR, body, armL, armR, head, helmet, brim, eyeL, eyeR);
  return { g, legs: [legL, legR], arms: [armL, armR], tagY: 2.25 };
}
// Le monstre : une grande peluche déchirée (Isaac pourra le redessiner à son idée !)
function makeMonster() {
  const g = new THREE.Group();
  const fur = new THREE.MeshLambertMaterial({ color: 0x3d2b4f });
  const patch = new THREE.MeshLambertMaterial({ color: 0x7a5230 });
  const eye = new THREE.MeshBasicMaterial({ color: 0xff2020 });
  const tooth = new THREE.MeshLambertMaterial({ color: 0xf5f0e0 });
  const legL = limb(0.26, 1.1, fur, -0.22, 1.1), legR = limb(0.26, 1.1, fur, 0.22, 1.1);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.32, 1.2, 12), fur); torso.position.y = 1.7; torso.scale.z = 0.8;
  const p1 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.25, 0.05), patch); p1.position.set(0.12, 1.8, 0.37); p1.rotation.z = 0.3;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.48, 16, 12), fur); head.position.y = 2.65;
  const earL = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), fur); earL.position.set(-0.38, 3.05, 0);
  const earR = new THREE.Mesh(new THREE.SphereGeometry(0.17, 10, 8), patch); earR.position.set(0.4, 2.98, 0.05); earR.scale.set(1, 0.6, 1);
  const eL = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), eye); eL.position.set(-0.17, 2.78, 0.42);
  const eR = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), eye); eR.position.set(0.18, 2.76, 0.43);
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.18, 0.08), black); mouth.position.set(0, 2.5, 0.42);
  g.add(legL, legR, torso, p1, head, earL, earR, eL, eR, mouth);
  for (let k = 0; k < 9; k++) {
    const t = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.1, 5), tooth);
    t.position.set(-0.26 + k * 0.065, k % 2 ? 2.44 : 2.56, 0.46); t.rotation.x = k % 2 ? 0 : Math.PI;
    g.add(t);
  }
  const armL = limb(0.16, 1.6, fur, -0.58, 2.2), armR = limb(0.16, 1.6, fur, 0.58, 2.2);
  for (const arm of [armL, armR]) for (let k = -1; k <= 1; k++) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.22, 5), tooth);
    c.position.set(k * 0.05, -1.7, 0.04); c.rotation.x = Math.PI; arm.add(c);
  }
  g.add(armL, armR);
  return { g, legs: [legL, legR], arms: [armL, armR], tagY: 3.4 };
}
function makeTag(text, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 30px Trebuchet MS, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.85)'; g.strokeText(text, 128, 32);
  g.fillStyle = color; g.fillText(text, 128, 32);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
  sp.scale.set(1.6, 0.4, 1);
  return sp;
}

const pobjs = new Map();
function makePlayerObj(p) {
  const group = new THREE.Group();
  const isM = !!p.monster;
  const rig = isM ? makeMonster() : makeWorker(p.color);
  group.add(rig.g);
  let tag = null;
  if (!isM) { tag = makeTag(p.name, '#ffffff'); tag.position.y = rig.tagY; group.add(tag); }
  group.position.set(p.x, 0, p.z);
  return { group, rig, tag, isMonster: isM, tx: p.x, tz: p.z, tr: p.ry, phase: 0, name: p.name };
}

function syncPlayers(s) {
  const seen = new Set();
  for (const p of s.players) {
    if (p.id === myId || (p.monster && role === 'monstre')) continue; // c'est moi
    seen.add(p.id);
    let o = pobjs.get(p.id);
    if (!o) { o = makePlayerObj(p); pobjs.set(p.id, o); scene.add(o.group); }
    o.tx = p.x; o.tz = p.z; o.tr = p.ry; o.alive = p.alive; o.escaped = p.escaped;
    o.group.visible = p.alive && !p.escaped;
  }
  for (const [id, o] of pobjs) if (!seen.has(id)) { scene.remove(o.group); pobjs.delete(id); }
}

// ------------------------------------------------------------ Indices
const clueObjs = new Map();
function makeClueMesh(type) {
  const g = new THREE.Group();
  let screen = null;
  if (type === 'note') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 0.9, 0.8), new THREE.MeshLambertMaterial({ map: crateTex }));
    box.position.y = 0.45;
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), new THREE.MeshBasicMaterial({ color: 0xffe066 }));
    paper.rotation.x = -Math.PI / 2; paper.rotation.z = 0.4; paper.position.y = 0.91;
    g.add(box, paper);
  } else if (type === 'calcul') {
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.1, 0.08), new THREE.MeshLambertMaterial({ color: 0x1f3d2b }));
    board.position.y = 1.4;
    const chalk = canvasTex(128, (c) => { c.fillStyle = '#1f3d2b'; c.fillRect(0, 0, 128, 128); c.fillStyle = '#eee'; c.font = 'bold 34px Comic Sans MS, cursive'; c.fillText('? + ?', 18, 70); });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.0), new THREE.MeshBasicMaterial({ map: chalk, color: 0x999999 }));
    face.position.set(0, 1.4, 0.05);
    const leg1 = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.4, 0.08), new THREE.MeshLambertMaterial({ color: 0x5a3c1e }));
    leg1.position.set(-0.7, 0.7, 0); const leg2 = leg1.clone(); leg2.position.x = 0.7;
    g.add(board, face, leg1, leg2);
  } else if (type === 'machine') {
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.5, 1), new THREE.MeshLambertMaterial({ color: 0x55606a }));
    box.position.y = 0.75;
    screen = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.4), new THREE.MeshBasicMaterial({ color: 0xff2020 }));
    screen.position.set(0, 1.1, 0.51);
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.6), new THREE.MeshLambertMaterial({ color: 0x8a6a2a }));
    pipe.position.set(0.5, 1.5, -0.3);
    g.add(box, screen, pipe);
  } else {
    const fur = new THREE.MeshLambertMaterial({ color: 0x9c6b3c });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 10), fur); body.position.y = 0.4;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), fur); head.position.y = 0.95;
    const e1 = new THREE.Mesh(new THREE.SphereGeometry(0.1, 8, 6), fur); e1.position.set(-0.2, 1.18, 0);
    const e2 = e1.clone(); e2.position.x = 0.2;
    g.add(body, head, e1, e2);
    const cols = [0xe63946, 0x4895ef, 0x52b788, 0xffd60a];
    for (let k = 0; k < 6; k++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.05), new THREE.MeshLambertMaterial({ color: cols[k % 4] }));
      b.position.set(-0.4 + k * 0.16, 0.45 + (k % 2) * 0.05, 0.4); b.rotation.z = (k % 3 - 1) * 0.3;
      g.add(b);
    }
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  glow.scale.set(0.7, 0.7, 1); glow.position.y = 2.3;
  g.add(glow);
  return { g, screen, glow };
}
function syncClues(s) {
  for (const c of s.clues) {
    let o = clueObjs.get(c.id);
    if (!o) { o = makeClueMesh(c.type); o.type = c.type; clueObjs.set(c.id, o); scene.add(o.g); }
    if (o.i !== c.i || o.j !== c.j) {
      const p = M.cellCenter(c.i, c.j);
      o.g.position.set(p.x, 0, p.z); o.g.rotation.y = (c.i * 1.7 + c.j) % (Math.PI * 2);
      o.i = c.i; o.j = c.j;
    }
    o.repaired = c.repaired;
    if (o.screen) o.screen.material.color.set(c.repaired ? 0x30ff60 : 0xff2020);
  }
}

// ------------------------------------------------------------ Corps des ouvriers attrapés
let bodyObjs = [];
function syncBodies(s) {
  if (s.bodies.length === bodyObjs.length) return;
  for (const b of bodyObjs) scene.remove(b);
  bodyObjs = s.bodies.map((b) => {
    const w = makeWorker(b.color);
    w.g.rotation.x = -Math.PI / 2; w.g.position.set(b.x, 0.25, b.z); w.g.rotation.z = (b.x * 3) % 6;
    for (let k = 0; k < 5; k++) {
      const fluff = new THREE.Mesh(new THREE.SphereGeometry(0.1 + Math.random() * 0.08, 6, 5), new THREE.MeshLambertMaterial({ color: 0xeeeeee }));
      fluff.position.set((Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 0.8 + 1, 0.2);
      w.g.add(fluff);
    }
    scene.add(w.g);
    return w.g;
  });
}

// ------------------------------------------------------------ Partie
function enterGame(r) {
  role = r; inGame = true; ended = false; firstState = true; myForm = false;
  me.alive = true; me.escaped = false; me.stamina = 100;
  myClues = []; renderClues(); spectIdx = 0;
  lastCatch = performance.now();
  showScreen(null);
  for (const o of ['clue-popup', 'keypad', 'end']) $(o).classList.add('hidden');
  $('hud').classList.remove('hidden'); $('chat').classList.remove('hidden');
  if (IS_TOUCH) $('touch-ui').classList.remove('hidden');
  document.body.classList.add('ingame');
  $('chat-log').innerHTML = '';
  const badge = $('role-badge');
  badge.className = role;
  badge.textContent = role === 'monstre' ? '👹 MONSTRE (déguisé) — maintiens T : te transformer · G : saboter' : '👷 OUVRIER';
  toast(role === 'monstre'
    ? 'Tu es le MONSTRE 👹<br><small>Fais semblant de chercher et mens. Transforme-toi (T) quand ils sont seuls pour les attraper, puis redeviens humain sans te faire voir !</small>'
    : 'Tu es un OUVRIER 👷<br><small>Trouvez les 4 chiffres du code et sortez TOUS de l\'usine ! Méfie-toi de tout le monde…</small>', 6000);
  scene.fog.color.set(0x030303); scene.background.set(0x030303);
  ambient.intensity = 0.55; flashlight.visible = true;
  startDrone();
  updateTouchButtons();
  try { canvas.requestPointerLock(); } catch { /* le joueur cliquera */ }
}
function exitGame() {
  inGame = false; gs = null;
  $('hud').classList.add('hidden'); $('chat').classList.add('hidden'); $('chat').classList.remove('open');
  $('touch-ui').classList.add('hidden');
  document.body.classList.remove('ingame');
  for (const o of ['clue-popup', 'keypad', 'end']) $(o).classList.add('hidden');
  for (const o of pobjs.values()) scene.remove(o.group);
  pobjs.clear();
  for (const o of clueObjs.values()) scene.remove(o.g);
  clueObjs.clear();
  for (const b of bodyObjs) scene.remove(b);
  bodyObjs = [];
  doorMesh.position.y = 2.25; doorLamp.material.color.set(0xff0000); exitLight.intensity = 0;
  stopDrone();
  if (document.pointerLockElement) document.exitPointerLock();
}

socket.on('start', (d) => { myId = d.you; enterGame(d.role); });

socket.on('state', (s) => {
  if (!inGame) return;
  gs = s;
  const mine = s.players.find((p) => p.id === myId) || (role === 'monstre' ? s.players.find((p) => p.monster) : null);
  if (mine) {
    me.alive = mine.alive; me.escaped = mine.escaped;
    if (firstState || Math.hypot(mine.x - me.x, mine.z - me.z) > 5) {
      me.x = mine.x; me.z = mine.z;
      if (firstState) { me.yaw = mine.ry - Math.PI; me.pitch = 0; }
      firstState = false;
    }
  }
  syncPlayers(s); syncClues(s); syncBodies(s);
  const m = Math.floor(s.t / 60), sec = String(s.t % 60).padStart(2, '0');
  $('timer').textContent = `${m}:${sec}`;
  $('timer').classList.toggle('urgent', s.t <= 30);
});

socket.on('chat', (msg) => {
  const div = document.createElement('div');
  if (msg.sys) div.className = 'sys';
  if (msg.ghost) div.className = 'ghost';
  const n = document.createElement('b'); n.style.color = msg.color; n.textContent = (msg.ghost ? '👻 ' : '') + msg.name + ' : ';
  div.appendChild(n); div.appendChild(document.createTextNode(msg.text));
  const log = $('chat-log');
  log.appendChild(div);
  while (log.children.length > 40) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
  setTimeout(() => div.classList.add('old'), 12000);
});

function updateTouchButtons() {
  const m = role === 'monstre';
  $('t-form').classList.toggle('hidden', !m);
  $('t-sab').classList.toggle('hidden', !m || myForm);
  $('t-catch').classList.toggle('hidden', !m || !myForm);
  $('t-run').classList.toggle('hidden', myForm);
  $('t-form').textContent = myForm ? '🙂 Humain' : '👹 Monstre';
}
function setMyLook(on) {
  setTimeout(updateTouchButtons, 0);
  scene.fog.color.set(on ? 0x1a0000 : 0x030303); scene.background.set(on ? 0x1a0000 : 0x030303);
  ambient.intensity = on ? 3.2 : 0.55; flashlight.visible = !on;
  $('role-badge').textContent = on ? '👹 MONSTRE (transformé) — F : attraper · maintiens T : redevenir humain' : '👹 MONSTRE (déguisé) — maintiens T : te transformer · G : saboter';
}
socket.on('monsterForm', (d) => {
  const near = Math.hypot(d.x - me.x, d.z - me.z) < 30;
  if (role === 'monstre') {
    myForm = d.on; setMyLook(d.on);
    if (d.on) { sfx.reveal(); toast('Tu t\'es transformé ! 👹<br><small>Personne ne voit ton pseudo. Attrape-les, puis redeviens humain sans te faire voir…</small>', 4000); }
    else { sfx.back(); toast('Tu es redevenu humain 🙂<br><small>Ton pseudo est de nouveau visible.</small>', 2500); }
    return;
  }
  if (d.on) { if (near) { sfx.reveal(); flashRed(1200); } toast('⚠️ Le MONSTRE est apparu !<br><small>Qui est-ce ? Regarde qui manque…</small>', 3500); }
  else toast('Le monstre a disparu… Il se cache à nouveau parmi vous.', 3000);
});
socket.on('caught', (d) => {
  if (d.id === myId) {
    me.alive = false; sfx.scream(0.4); flashRed(2000);
    toast('Tu as été attrapé… 💀<br><small>Tu es un fantôme : tu peux regarder les autres (clic pour changer) et parler aux autres fantômes.</small>', 6000);
    if (document.pointerLockElement) document.exitPointerLock();
  } else {
    const d2 = Math.hypot(d.x - me.x, d.z - me.z);
    if (d2 < 25) sfx.scream(0.25 * (1 - d2 / 25) + 0.03);
    if (role === 'monstre') { lastCatch = performance.now(); toast(`Tu as attrapé ${d.name} !`, 2500); }
    else if (me.alive) toast(`💀 ${d.name} a été attrapé…`, 2500);
  }
});
socket.on('escaped', (d) => { if (d.id === myId) { me.escaped = true; sfx.win(); toast('Tu t\'es échappé ! 🎉<br><small>Il faut que TOUS les survivants sortent pour gagner…</small>', 5000); } });
socket.on('door', (d) => {
  sfx.door();
  toast(`🔓 ${d.by} a ouvert la porte !<br><small>Tous les survivants doivent sortir !</small>`, 4000);
  doorOpening = true; doorLamp.material.color.set(0x00ff40); exitLight.intensity = 30;
  closeKeypad();
});
socket.on('wrongCode', (d) => {
  if (Math.hypot(me.x - M.KEYPAD_POS.x, me.z - M.KEYPAD_POS.z) < 30) sfx.wrong();
  toast(`❌ ${d.by} a tapé un mauvais code…`, 2500);
});
socket.on('end', (d) => {
  ended = true;
  closeKeypad(); closeClue();
  if (document.pointerLockElement) document.exitPointerLock();
  const iWon = (d.winner === 'monstre') === (role === 'monstre');
  iWon ? sfx.win() : sfx.lose();
  $('end-title').textContent = d.winner === 'ouvriers' ? '🚪 LES OUVRIERS ONT GAGNÉ !' : '👹 LE MONSTRE A GAGNÉ !';
  $('end-text').innerHTML = `Le monstre était <b>${escapeHtml(d.monsterName)}</b>. Le code était <b>${d.code}</b>.<br>`
    + (d.escaped.length ? `Évadés : ${d.escaped.map(escapeHtml).join(', ')}` : 'Personne ne s\'est échappé…')
    + `<br><br>${iWon ? 'Bravo, tu as gagné ! 🏆' : 'Perdu… La prochaine fois !'}`;
  const admin = lobby && lobby.adminId === myId;
  $('btn-back').classList.toggle('hidden', !admin);
  $('end-wait').classList.toggle('hidden', admin);
  $('end').classList.remove('hidden');
});
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

let toastTimer = null;
function toast(html, ms = 3000) {
  const t = $('toast'); t.innerHTML = html; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function flashRed(ms) { const f = $('red-flash'); f.style.opacity = 1; setTimeout(() => { f.style.opacity = 0; }, ms); }

// ------------------------------------------------------------ Indices / clavier / réunion
function renderClues() {
  const ul = $('clues-list');
  ul.innerHTML = '';
  if (!myClues.length) { ul.innerHTML = '<li class="dim">Aucun pour l\'instant</li>'; return; }
  for (const c of myClues.slice().sort((a, b) => a.digitIndex - b.digitIndex)) {
    const li = document.createElement('li'); li.textContent = c.text; ul.appendChild(li);
  }
}
function showClue(r) {
  sfx.clue();
  $('clue-text').textContent = r.text;
  $('clue-popup').classList.remove('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
  if (!myClues.some((c) => c.text === r.text)) { myClues.push(r); renderClues(); }
}
function closeClue() { $('clue-popup').classList.add('hidden'); }
$('clue-close').onclick = () => { closeClue(); relock(); };
function relock() { if (inGame && me.alive && !me.escaped && !overlayOpen()) try { canvas.requestPointerLock(); } catch { /* */ } }

let kpEntry = '';
const kpGrid = $('kp-grid');
for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK']) {
  const b = document.createElement('button'); b.textContent = k;
  if (k === 'OK') b.className = 'ok'; if (k === '⌫') b.className = 'del';
  b.onclick = () => kpPress(k);
  kpGrid.appendChild(b);
}
function kpPress(k) {
  if (k === '⌫') kpEntry = kpEntry.slice(0, -1);
  else if (k === 'OK') return kpSubmit();
  else if (kpEntry.length < 4) kpEntry += k;
  tone(700 + kpEntry.length * 80, 0.06, 'square', 0.05);
  $('kp-screen').classList.remove('bad');
  $('kp-screen').textContent = kpEntry.padEnd(4, '_');
}
function kpSubmit() {
  if (kpEntry.length !== 4) return;
  socket.emit('code', kpEntry, (r) => {
    if (r && r.ok) return;
    $('kp-screen').classList.add('bad');
    $('kp-screen').textContent = r && r.locked ? 'BLOQUÉ' : 'FAUX';
    kpEntry = '';
  });
}
function openKeypad() {
  kpEntry = ''; $('kp-screen').textContent = '____'; $('kp-screen').classList.remove('bad');
  $('keypad').classList.remove('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
}
function closeKeypad() { $('keypad').classList.add('hidden'); }
$('kp-close').onclick = () => { closeKeypad(); relock(); };

// ------------------------------------------------------------ Clavier / souris
canvas.addEventListener('click', () => {
  if (!inGame) return;
  if (!me.alive || me.escaped) { spectIdx++; return; }
  if (!overlayOpen() && !chatOpen()) try { canvas.requestPointerLock(); } catch { /* */ }
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  me.yaw -= e.movementX * 0.0022;
  me.pitch = Math.max(-1.3, Math.min(1.3, me.pitch - e.movementY * 0.0022));
});
const chatInput = $('chat-input');
function openChat() {
  $('chat').classList.add('open'); chatInput.value = '';
  if (document.pointerLockElement) document.exitPointerLock();
  setTimeout(() => chatInput.focus(), 0);
}
function closeChat() { $('chat').classList.remove('open'); chatInput.blur(); }
chatInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const t = chatInput.value.trim();
    if (t) socket.emit('chat', t);
    closeChat(); relock();
  } else if (e.key === 'Escape') { closeChat(); relock(); }
});

document.addEventListener('keydown', (e) => {
  if (!inGame || document.activeElement === chatInput) return;
  if (!$('keypad').classList.contains('hidden')) {
    if (/^(Digit|Numpad)\d$/.test(e.code)) kpPress(e.code.slice(-1));
    else if (e.key === 'Backspace') kpPress('⌫');
    else if (e.key === 'Enter') kpPress('OK');
    else if (e.key === 'Escape') { closeKeypad(); relock(); }
    return;
  }
  if (!$('clue-popup').classList.contains('hidden')) {
    if (['KeyE', 'Escape', 'Enter', 'Space'].includes(e.code)) { closeClue(); relock(); }
    return;
  }
  if (e.key === 'Enter') { if (!ended) openChat(); return; }
  if (e.repeat) return;
  keys[e.code] = true;
  if (!me.alive || me.escaped) { if (e.code === 'Space') spectIdx++; return; }
  if (e.code === 'KeyE') interact();
  if (e.code === 'KeyF') tryCatchKey();
  if (e.code === 'KeyG') trySabotage();
  if (e.code === 'Space') e.preventDefault();
});
document.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function interact() {
  const t = target;
  if (!t) return;
  if (t.kind === 'clue') {
    if (t.needsRepair) return; // il faut maintenir E
    socket.emit('readClue', t.id, (r) => {
      if (!r) return;
      if (r.needsRepair) toast('La machine est cassée : maintiens E pour la réparer', 2500);
      else if (r.text) showClue(r);
    });
  } else if (t.kind === 'keypad') openKeypad();
}
function nearestVictim() {
  if (role !== 'monstre' || !gs || !myForm) return null;
  let best = null, bd = 2.0;
  for (const p of gs.players) {
    if (p.id === myId || p.monster || !p.alive || p.escaped) continue;
    const o = pobjs.get(p.id); if (!o) continue;
    const d = Math.hypot(o.group.position.x - me.x, o.group.position.z - me.z);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function catchCooldown() { return Math.max(0, 3000 - (performance.now() - lastCatch)); }
function tryCatchKey() {
  const v = nearestVictim();
  if (!v || catchCooldown() > 0) return;
  socket.emit('catch', v.id);
}
function trySabotage() {
  if (role !== 'monstre' || !target || target.kind !== 'clue') return;
  socket.emit('sabotage', target.id, (r) => { if (r) toast(r.error || r.text, 2500); });
}

// ------------------------------------------------------------ Boucle de jeu
function blockedAt(x, z) {
  const r = 0.35, open = gs && gs.doorOpen;
  return M.isBlocked(x - r, z - r, open) || M.isBlocked(x + r, z - r, open) || M.isBlocked(x - r, z + r, open) || M.isBlocked(x + r, z + r, open);
}
let doorOpening = false;
let beatT = 0, stepT = 0;
const clock = new THREE.Clock();

function update(dt, raw = dt) {
  const now = performance.now();
  // lampes qui grésillent
  for (const l of roomLights) {
    if (l.off > 0) l.off -= dt; else if (Math.random() < 0.004) l.off = 0.05 + Math.random() * 0.3;
    const on = l.off <= 0 || Math.random() < 0.3;
    l.L.intensity = on ? l.base : l.base * 0.08;
    l.bulb.visible = on;
  }
  if (!inGame || !gs) return;
  if (doorOpening && doorMesh.position.y < 6.6) doorMesh.position.y += dt * 1.5;

  const playing = me.alive && !me.escaped;
  const canMove = playing && !overlayOpen() && !chatOpen() && !ended;
  let moving = false;
  if (canMove) {
    let fx = 0, fz = 0;
    if (keys.KeyW || keys.ArrowUp) fz += 1;
    if (keys.KeyS || keys.ArrowDown) fz -= 1;
    if (keys.KeyA || keys.ArrowLeft) fx -= 1;
    if (keys.KeyD || keys.ArrowRight) fx += 1;
    if (joy.active && Math.hypot(joy.x, joy.y) > 0.15) { fx = joy.x; fz = -joy.y; }
    moving = fx !== 0 || fz !== 0;
    const sprint = (keys.ShiftLeft || keys.ShiftRight) && moving && me.stamina > 1 && !myForm;
    me.stamina = Math.max(0, Math.min(100, me.stamina + (sprint ? -28 : 14) * dt));
    const speed = myForm ? 6.3 : sprint ? 6.8 : 4.2;
    if (moving) {
      const sy = Math.sin(me.yaw), cy = Math.cos(me.yaw);
      let dx = -sy * fz + cy * fx, dz = -cy * fz - sy * fx;
      const len = Math.hypot(dx, dz); dx = dx / len * speed * dt; dz = dz / len * speed * dt;
      if (!blockedAt(me.x + dx, me.z)) me.x += dx;
      if (!blockedAt(me.x, me.z + dz)) me.z += dz;
      bob += dt * speed * 2.2;
      stepT -= dt; if (stepT <= 0) { stepT = sprint ? 0.28 : 0.42; sfx.step(); }
    }
  }
  $('stamina-bar').style.width = me.stamina + '%';
  $('stamina').style.display = playing && !myForm ? 'block' : 'none';
  if (playing && now - lastSend > 66) {
    lastSend = now;
    socket.emit('pos', { x: me.x, z: me.z, ry: me.yaw + Math.PI });
  }

  // Caméra
  if (playing) {
    const h = (myForm ? 2.6 : 1.62) + (moving ? Math.sin(bob) * 0.05 : 0);
    camera.position.set(me.x, h, me.z);
    camera.rotation.set(me.pitch, me.yaw, 0, 'YXZ');
  } else {
    const list = gs.players.filter((p) => p.alive && !p.escaped && p.id !== myId);
    if (list.length) {
      const p = list[spectIdx % list.length];
      const o = pobjs.get(p.id);
      if (o) {
        const back = new THREE.Vector3(-Math.sin(o.group.rotation.y) * 3.5, 0, -Math.cos(o.group.rotation.y) * 3.5);
        const want = o.group.position.clone().add(back); want.y = 2.8;
        camera.position.lerp(want, Math.min(1, dt * 4));
        camera.lookAt(o.group.position.x, 1.5, o.group.position.z);
        $('prompt').style.display = 'block';
        $('prompt').textContent = `👻 Tu regardes ${p.name} (clic pour changer)`;
      }
    }
  }

  // Autres joueurs : glisse vers la position reçue + marche
  for (const o of pobjs.values()) {
    const gp = o.group.position;
    const ox = gp.x, oz = gp.z;
    gp.x += (o.tx - gp.x) * Math.min(1, dt * 10);
    gp.z += (o.tz - gp.z) * Math.min(1, dt * 10);
    let dr = o.tr - o.group.rotation.y; dr = Math.atan2(Math.sin(dr), Math.cos(dr));
    o.group.rotation.y += dr * Math.min(1, dt * 10);
    const sp = Math.hypot(gp.x - ox, gp.z - oz) / Math.max(dt, 1e-3);
    const rig = o.rig;
    if (sp > 0.3) o.phase += dt * sp * 2.4;
    const sw = sp > 0.3 ? Math.sin(o.phase) * 0.7 : 0;
    rig.legs[0].rotation.x = sw; rig.legs[1].rotation.x = -sw;
    rig.arms[0].rotation.x = o.isMonster ? -0.4 - sw * 0.3 : -sw; rig.arms[1].rotation.x = o.isMonster ? -0.4 + sw * 0.3 : sw;
    if (o.tag) o.tag.visible = Math.hypot(gp.x - me.x, gp.z - me.z) < 14;
  }

  // Indices qui scintillent
  const tt = now / 1000;
  for (const o of clueObjs.values()) {
    o.glow.material.opacity = 0.35 + Math.sin(tt * 3 + o.i) * 0.25;
    if (o.screen && !o.repaired) o.screen.visible = Math.sin(tt * 8) > 0;
    else if (o.screen) o.screen.visible = true;
  }

  // Qu'est-ce qu'il y a devant moi ?
  target = null;
  let prompt = '';
  if (playing && !ended) {
    for (const [id, o] of clueObjs) {
      const d = Math.hypot(o.g.position.x - me.x, o.g.position.z - me.z);
      if (d < 2.6) {
        const needsRepair = o.type === 'machine' && !o.repaired;
        target = { kind: 'clue', id, needsRepair };
        prompt = needsRepair ? 'Maintiens <b>E</b> : réparer la machine' : '<b>E</b> : examiner l\'indice';
        if (role === 'monstre') prompt += ` · <b>G</b> : ${o.type === 'machine' && o.repaired ? 'casser la machine' : 'cacher l\'indice'}`;
      }
    }
    if (!target && Math.hypot(M.KEYPAD_POS.x - me.x, M.KEYPAD_POS.z - me.z) < 3 && !gs.doorOpen && role !== 'monstre') {
      target = { kind: 'keypad' }; prompt = '<b>E</b> : taper le code de la porte';
    }
    if (role === 'monstre') {
      const v = nearestVictim();
      const cd = catchCooldown();
      if (v) prompt = (prompt ? prompt + '<br>' : '') + (cd > 0 ? `Attraper ${escapeHtml(v.name)} : attends ${Math.ceil(cd / 1000)} s` : `<b>F</b> : ATTRAPER ${escapeHtml(v.name)}`);
      $('cooldown').textContent = myForm ? (cd > 0 ? `Prochaine attaque dans ${Math.ceil(cd / 1000)} s` : '🩸 Attaque prête') : '';
      // maintenir T pour se transformer / redevenir humain
      if (keys.KeyT && canMove) {
        transformT += Math.min(raw, 0.25);
        $('progress').style.display = 'block'; $('progress-bar').style.width = Math.min(100, transformT / 1.2 * 100) + '%';
        $('progress-bar').style.background = '#e01e3c';
        if (transformT > 1.2) { transformT = 0; keys.KeyT = false; socket.emit('transform', (r) => { if (r && r.error) toast(r.error, 2000); }); }
      } else transformT = 0;
    } else $('cooldown').textContent = '';
  }
  // Réparation : maintenir E
  if (target && target.needsRepair && keys.KeyE && canMove) {
    repairT += Math.min(raw, 0.25);
    $('progress').style.display = 'block'; $('progress-bar').style.background = '#52b788';
    $('progress-bar').style.width = Math.min(100, repairT / 4 * 100) + '%';
    if (repairT >= 4) {
      repairT = 0;
      socket.emit('repair', target.id, (r) => { if (r && r.text) showClue(r); });
    }
  } else { repairT = 0; if (!transformT) $('progress').style.display = 'none'; }
  if (playing) {
    $('prompt').innerHTML = prompt;
    $('prompt').style.display = prompt && !overlayOpen() ? 'block' : 'none';
  }

  // Cœur qui bat quand le monstre démasqué est proche
  if (role === 'ouvrier' && gs.monsterForm && playing) {
    const o = pobjs.get('monstre');
    if (o) {
      const d = Math.hypot(o.group.position.x - me.x, o.group.position.z - me.z);
      if (d < 18) {
        beatT -= dt;
        if (beatT <= 0) { beatT = 0.35 + d / 18 * 0.9; sfx.beat(0.35 * (1 - d / 18) + 0.05); }
        $('red-flash').style.opacity = String(Math.max(0, 0.7 - d / 18));
      }
    }
  }
  const r = M.roomAt(me.x, me.z);
  $('room-name').textContent = playing ? (r ? '📍 ' + r.name : '📍 Couloir') : '';
}

function loop() {
  if (window.__freeze) { renderer.render(scene, camera); requestAnimationFrame(loop); return; }
  const raw = clock.getDelta();
  update(Math.min(0.05, raw), raw);
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
// Vue d'ambiance derrière les menus
camera.position.set(19 * M.CELL, 1.7, 18 * M.CELL);
camera.rotation.set(0, -Math.PI / 2 + 0.3, 0, 'YXZ');
loop();

// ------------------------------------------------------------ Commandes tactiles (téléphone / tablette)
const joy = { active: false, id: null, cx: 0, cy: 0, x: 0, y: 0 };
let lookTouch = null;
(function setupTouch() {
  const zone = $('t-joy'), knob = $('t-knob');
  const R = 55;
  zone.addEventListener('touchstart', (e) => {
    e.preventDefault(); initAudio();
    const t = e.changedTouches[0];
    const r = zone.getBoundingClientRect();
    joy.active = true; joy.id = t.identifier; joy.cx = r.left + r.width / 2; joy.cy = r.top + r.height / 2;
    moveJoy(t);
  }, { passive: false });
  function moveJoy(t) {
    let dx = t.clientX - joy.cx, dy = t.clientY - joy.cy;
    const d = Math.hypot(dx, dy); if (d > R) { dx = dx / d * R; dy = dy / d * R; }
    joy.x = dx / R; joy.y = dy / R;
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }
  zone.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) if (t.identifier === joy.id) moveJoy(t);
  }, { passive: false });
  const endJoy = (e) => {
    for (const t of e.changedTouches) if (t.identifier === joy.id) {
      joy.active = false; joy.x = joy.y = 0; knob.style.transform = '';
    }
  };
  zone.addEventListener('touchend', endJoy); zone.addEventListener('touchcancel', endJoy);

  // Glisser le doigt sur le reste de l'écran : regarder autour
  canvas.addEventListener('touchstart', (e) => {
    initAudio();
    const t = e.changedTouches[0];
    if (!me.alive || me.escaped) { spectIdx++; return; }
    lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY };
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    e.preventDefault();
    for (const t of e.changedTouches) if (lookTouch && t.identifier === lookTouch.id) {
      me.yaw -= (t.clientX - lookTouch.x) * 0.006;
      me.pitch = Math.max(-1.3, Math.min(1.3, me.pitch - (t.clientY - lookTouch.y) * 0.006));
      lookTouch.x = t.clientX; lookTouch.y = t.clientY;
    }
  }, { passive: false });
  canvas.addEventListener('touchend', () => { lookTouch = null; });

  // Boutons : on « appuie » sur la touche du clavier correspondante
  const hold = (id, code, onPress) => {
    const b = $(id);
    b.addEventListener('touchstart', (e) => {
      e.preventDefault(); e.stopPropagation(); initAudio();
      if (code) keys[code] = true;
      b.classList.add('down');
      if (onPress && inGame && me.alive && !me.escaped) onPress();
    }, { passive: false });
    const up = (e) => { e.preventDefault(); if (code) keys[code] = false; b.classList.remove('down'); };
    b.addEventListener('touchend', up); b.addEventListener('touchcancel', up);
  };
  hold('t-act', 'KeyE', () => interact());
  hold('t-run', 'ShiftLeft');
  hold('t-form', 'KeyT');
  hold('t-catch', null, () => tryCatchKey());
  hold('t-sab', null, () => trySabotage());
  hold('t-chat', null, () => { if (!ended) openChat(); });
})();

// pour les tests
window.__usine = { me, get gs() { return gs; }, scene, camera, renderer, pobjs, clueObjs, makeMonster };
showScreen('screen-name');
if (myName) $('name-input').select();
