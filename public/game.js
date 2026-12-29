// L'Usine Imposteur — le jeu dans le navigateur
import * as THREE from '/vendor/three.module.js';
import * as M from '/shared/map.js';
import { tr, STR } from '/shared/lang.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* rien */ } },
};
const socket = io();
const IS_TOUCH = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

// ------------------------------------------------------------ Paramètres (enregistrés sur l'appareil)
const DEFAULTS = {
  sens: 1, invert: false, fov: 75, master: 80, music: 60, sfx: 80,
  quality: IS_TOUCH ? 'med' : 'high', grain: true,
  lang: (navigator.language || 'fr').toLowerCase().startsWith('fr') ? 'fr' : 'en',
};
let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(store.get('usine-settings') || '{}')); } catch { /* rien */ }
if (!STR[settings.lang]) settings.lang = 'fr';
const saveSettings = () => store.set('usine-settings', JSON.stringify(settings));
const t = (key, params) => tr(settings.lang, key, params);

// Met toutes les phrases de la page dans la bonne langue
function applyLang() {
  document.documentElement.lang = settings.lang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
  const ctrl = t(IS_TOUCH ? 'controlsTouch' : 'controlsPc');
  $('lobby-controls').innerHTML = ctrl; $('howto-controls').innerHTML = ctrl;
  $('gear-btn').title = t('settings').replace(/^\S+\s+/, '');
  renderLocker();
  if (lobby) renderLobby();
  if (typeof renderClues === 'function' && inGame) renderClues();
  if (inGame) { setBadge(); updateTouchButtons(); }
  socket.emit('lang', settings.lang);
}

// ------------------------------------------------------------ Niveau et chapeaux (gardés sur l'appareil)
let progress = { xp: 0, hat: 'helmet' };
try { Object.assign(progress, JSON.parse(store.get('usine-progress') || '{}')); } catch { /* rien */ }
const HAT_ICON = { helmet: '⛑️', party: '🎉', bunny: '🐰', top: '🎩', horns: '😈', halo: '😇', crown: '👑' };
const xpFor = (lvl) => 60 * lvl * (lvl - 1); // niveau 2 = 120 XP, niveau 3 = 360 XP...
const levelOf = (xp) => { let l = 1; while (xp >= xpFor(l + 1)) l++; return l; };
function renderLocker() {
  const l = levelOf(progress.xp), a = xpFor(l), b = xpFor(l + 1);
  $('lk-level').textContent = t('level', { n: l });
  $('lk-fill').style.width = (progress.xp - a) / (b - a) * 100 + '%';
  const box = $('lk-hats'); box.innerHTML = '';
  for (const [id, need] of M.HATS) {
    const btn = document.createElement('button');
    if (l < need) { btn.className = 'locked'; btn.textContent = '🔒 ' + t('unlock', { n: need }); }
    else {
      btn.textContent = HAT_ICON[id]; btn.classList.toggle('on', progress.hat === id);
      btn.onclick = () => { progress.hat = id; store.set('usine-progress', JSON.stringify(progress)); setHat(menuWorker, id); renderLocker(); };
    }
    box.appendChild(btn);
  }
}

// ------------------------------------------------------------ État
let formReadyAt = 0, formEndAt = 0, stunnedUntil = 0, hauntAt = 0, blackoutUntil = 0, foundDigits = new Set(), mapOpen = false, shake = 0;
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
  for (const s of ['screen-home', 'screen-lobby']) $(s).classList.toggle('hidden', s !== id);
}
const overlayOpen = () => ['clue-popup', 'keypad', 'end', 'settings', 'howto'].some((o) => !$(o).classList.contains('hidden'));
const chatOpen = () => $('chat').classList.contains('open');

$('name-input').value = myName;
function readName() {
  const n = $('name-input').value.replace(/[<>]/g, '').trim().slice(0, 14);
  if (!n) { $('menu-error').textContent = t('needName'); $('name-input').focus(); return null; }
  myName = n; store.set('usine-pseudo', n);
  return n;
}
$('name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-create').focus(); });
$('btn-create').onclick = () => {
  initAudio();
  if (!readName()) return;
  socket.emit('create', { name: myName, lang: settings.lang, hat: progress.hat }, (r) => {
    if (r.error) { $('menu-error').textContent = r.error; return; }
    myId = r.you; $('menu-error').textContent = '';
  });
};
$('btn-public').onclick = () => {
  initAudio();
  if (!readName()) return;
  socket.emit('playPublic', { name: myName, lang: settings.lang, hat: progress.hat }, (r) => {
    if (r.error) { $('menu-error').textContent = r.error; return; }
    myId = r.you; $('menu-error').textContent = '';
  });
};
// Lien d'invitation : ...?salon=ABCD remplit le code tout seul
const inviteCode = (new URLSearchParams(location.search).get('salon') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
if (inviteCode) $('code-input').value = inviteCode;
$('btn-copy').onclick = async () => {
  const url = `${location.origin}/?salon=${lobby.code}`;
  try { if (IS_TOUCH && navigator.share) await navigator.share({ title: "L'Usine Imposteur", url }); else await navigator.clipboard.writeText(url); } catch { /* annulé */ return; }
  $('btn-copy').textContent = t('copied'); setTimeout(() => { $('btn-copy').textContent = t('copyLink'); }, 2500);
};
const goHome = () => { socket.emit('leave'); lobby = null; if (inGame) exitGame(); showScreen('screen-home'); };
$('btn-quit').onclick = goHome;
socket.on('afk', () => { goHome(); $('menu-error').textContent = t('afk'); });
let pubStartAt = 0;
setInterval(() => {
  if (!lobby || !lobby.pub || !pubStartAt) return;
  const s = Math.max(0, Math.ceil((pubStartAt - performance.now()) / 1000));
  if (lobby.state === 'lobby') { $('lobby-code').textContent = s; $('lobby-codelabel').textContent = t('pubIn', { s }); }
  else if (lobby.state === 'end') $('end-wait').textContent = t('pubNext', { s });
}, 200);
$('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });
$('btn-join').onclick = () => {
  initAudio();
  if (!readName()) return;
  const code = $('code-input').value.trim().toUpperCase();
  if (code.length !== 4) { $('menu-error').textContent = t('codeLen'); return; }
  socket.emit('join', { name: myName, code, lang: settings.lang, hat: progress.hat }, (r) => {
    if (r.error) { $('menu-error').textContent = r.error; return; }
    myId = r.you; $('menu-error').textContent = '';
  });
};
$('btn-howto').onclick = () => $('howto').classList.remove('hidden');
$('howto-close').onclick = () => $('howto').classList.add('hidden');
$('btn-settings').onclick = () => openSettings();
$('gear-btn').onclick = (e) => { e.stopPropagation(); openSettings(); };
$('btn-addbot').onclick = () => socket.emit('addBot');
$('btn-start').onclick = () => socket.emit('start', (r) => { if (r && r.error) $('lobby-error').textContent = r.error; });
$('btn-leave').onclick = () => { socket.emit('leave'); lobby = null; showScreen('screen-home'); };
$('btn-back').onclick = () => socket.emit('backToLobby');
$('btn-again').onclick = () => socket.emit('again', (r) => { if (r && r.error) { socket.emit('backToLobby'); } });

socket.on('lobby', (info) => {
  lobby = info;
  pubStartAt = info.startIn != null ? performance.now() + info.startIn : 0;
  $('btn-quit').classList.toggle('hidden', !info.pub);
  if (info.state === 'lobby') {
    if (inGame) exitGame();
    showScreen('screen-lobby');
    renderLobby();
  }
  if (info.state === 'end') {
    $('btn-back').classList.toggle('hidden', info.adminId !== myId);
    $('btn-again').classList.toggle('hidden', info.adminId !== myId);
    $('end-wait').classList.toggle('hidden', info.adminId === myId);
  }
});

function renderLobby() {
  const admin = lobby.adminId === myId;
  const pub = lobby.pub;
  $('lobby-title').textContent = t(pub ? 'pubTitle' : 'privateRoom');
  if (!pub) $('lobby-code').textContent = lobby.code;
  $('lobby-codelabel').textContent = t(pub ? 'pubIn' : 'codeForFriends', { s: '…' });
  $('btn-copy').classList.toggle('hidden', !!pub);
  $('lobby-wait').textContent = t(pub ? 'pubHint' : 'waitAdmin');
  $('lobby-admin').classList.toggle('hidden', !admin);
  $('lobby-wait').classList.toggle('hidden', admin);
  $('lobby-error').textContent = '';
  const ul = $('lobby-players');
  ul.innerHTML = '';
  for (const p of lobby.players) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = (p.id === lobby.adminId ? '👑 ' : '') + p.name + (p.bot ? ' 🤖' : '') + (p.id === myId ? ' ' + t('you') : '');
    li.appendChild(name);
    if (admin && p.bot) {
      const b = document.createElement('button');
      b.textContent = '✕';
      b.onclick = () => socket.emit('removeBot', p.id);
      li.appendChild(b);
    }
    ul.appendChild(li);
  }
  $('btn-start').textContent = t('start', { n: lobby.players.length });
}

// ------------------------------------------------------------ Écran Paramètres
function openSettings() {
  initAudio();
  if (document.pointerLockElement) document.exitPointerLock();
  syncSettingsUI();
  $('settings').classList.remove('hidden');
}
function closeSettings() { $('settings').classList.add('hidden'); relock(); }
function syncSettingsUI() {
  $('st-sens').value = settings.sens; $('st-sens-v').textContent = settings.sens.toFixed(1) + '×';
  $('st-invert').checked = settings.invert;
  $('st-fov').value = settings.fov; $('st-fov-v').textContent = settings.fov + '°';
  for (const k of ['master', 'music', 'sfx']) { $('st-' + k).value = settings[k]; $('st-' + k + '-v').textContent = settings[k] + '%'; }
  $('st-grain').checked = settings.grain;
  for (const b of $('st-quality').children) b.classList.toggle('on', b.dataset.v === settings.quality);
  for (const b of $('st-lang').children) b.classList.toggle('on', b.dataset.v === settings.lang);
}
function setSetting(k, v) { settings[k] = v; saveSettings(); applySettings(k); syncSettingsUI(); }
$('st-sens').oninput = (e) => setSetting('sens', +e.target.value);
$('st-invert').onchange = (e) => setSetting('invert', e.target.checked);
$('st-fov').oninput = (e) => setSetting('fov', +e.target.value);
for (const k of ['master', 'music', 'sfx']) $('st-' + k).oninput = (e) => setSetting(k, +e.target.value);
$('st-grain').onchange = (e) => setSetting('grain', e.target.checked);
for (const b of $('st-quality').children) b.onclick = () => setSetting('quality', b.dataset.v);
for (const b of $('st-lang').children) b.onclick = () => setSetting('lang', b.dataset.v);
$('st-reset').onclick = () => { const lang = settings.lang; settings = { ...DEFAULTS, lang }; saveSettings(); applySettings('all'); syncSettingsUI(); };
$('st-close').onclick = () => closeSettings();

// ------------------------------------------------------------ Son et musique (tout est fabriqué par le code)
let ac = null, master = null, sfxBus = null, musicBus = null, ambBus = null, reverb = null, noiseBuf = null;
function makeImpulse(seconds, decay) {
  const len = ac.sampleRate * seconds, buf = ac.createBuffer(2, len, ac.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}
function gainNode(v, to) { const g = ac.createGain(); g.gain.value = v; if (to) g.connect(to); return g; }
function initAudio() {
  if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
  try {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    // limiteur : même quand c'est fort, le son ne grésille pas
    const lim = ac.createDynamicsCompressor(); lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.15; lim.connect(ac.destination);
    master = gainNode(settings.master / 100 * 0.8, lim);
    reverb = ac.createConvolver(); reverb.buffer = makeImpulse(3, 2.2);
    reverb.connect(gainNode(0.7, master));
    sfxBus = gainNode(settings.sfx / 100, master); sfxBus.connect(gainNode(0.2, reverb));
    musicBus = gainNode(0, master); musicBus.connect(gainNode(0.8, reverb));
    ambBus = gainNode(0, reverb); // les bruits lointains passent surtout par l'écho
    ambBus.connect(gainNode(0.25, master));
    noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    music.start();
  } catch { ac = null; }
}
function tone(freq, dur, type = 'sine', vol = 0.2, slideTo = null, delay = 0, dest = null, attack = 0.005) {
  if (!ac) return;
  const t = ac.currentTime + delay;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest || sfxBus); o.start(t); o.stop(t + dur + 0.05);
}
function noise(dur, vol, freq, type = 'lowpass', delay = 0, dest = null, q = 1) {
  if (!ac) return;
  const t = ac.currentTime + delay;
  const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ac.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(dest || sfxBus); s.start(t, Math.random()); s.stop(t + dur + 0.05);
}
const sfx = {
  clue() { tone(1320, 0.5, 'triangle', 0.12); tone(1760, 0.8, 'sine', 0.1, null, 0.12); tone(2640, 1, 'sine', 0.05, null, 0.24); },
  back() { tone(300, 0.6, 'sine', 0.12, 120); },
  scream(vol = 0.3) { noise(1.1, vol, 1400, 'bandpass', 0, null, 3); tone(950, 1.1, 'sawtooth', vol * 0.35, 160); tone(700, 0.9, 'square', vol * 0.15, 140, 0.05); },
  door() { noise(2.2, 0.35, 160); tone(55, 2.2, 'sawtooth', 0.14, 38); for (let k = 0; k < 6; k++) noise(0.08, 0.15, 2500, 'bandpass', 0.3 * k); },
  wrong() { tone(110, 0.25, 'square', 0.12); tone(104, 0.4, 'square', 0.12, null, 0.28); },
  beat(vol) { tone(62, 0.16, 'sine', vol, 40); tone(55, 0.18, 'sine', vol * 0.8, 36, 0.24); },
  step() { noise(0.07, 0.06, 380 + Math.random() * 150, 'bandpass', 0, null, 2); },
  reveal() { tone(70, 2.2, 'sawtooth', 0.25, 30); tone(105, 2, 'sawtooth', 0.15, 45); noise(1.5, 0.3, 500, 'bandpass', 0, null, 2); tone(1200, 1.5, 'sine', 0.06, 1180, 0.2); },
  win() { [523, 659, 784, 1046].forEach((f, k) => tone(f, 0.6, 'triangle', 0.14, null, k * 0.15)); },
  lose() { [440, 415, 392, 370, 349].forEach((f, k) => tone(f, 0.7, 'sawtooth', 0.08, null, k * 0.3)); },
  siren() { for (let k = 0; k < 9; k++) tone(420, 1.0, 'square', 0.05, 760, k * 2.1); },
  flash() { noise(0.18, 0.4, 5000, 'highpass'); tone(2400, 0.5, 'sine', 0.08, 6000); },
  battery() { tone(660, 0.12, 'square', 0.06); tone(990, 0.2, 'square', 0.06, null, 0.1); },
  haunt(v) { [1046, 1174, 988, 1318, 932].forEach((f, i) => tone(f, 0.2, 'triangle', 0.16 * v, f * 0.9, i * 0.12)); noise(1.4, 0.2 * v, 400, 'bandpass', 0, null, 6); },
  power(on) { if (on) { tone(60, 0.9, 'sawtooth', 0.15, 120); } else { tone(220, 1.6, 'sawtooth', 0.2, 28); noise(0.3, 0.4, 900); } },
  stitch() { noise(0.05, 0.12, 3000, 'bandpass', 0, null, 4); },
  key(n) { tone(700 + n * 80, 0.06, 'square', 0.05); },
};

// La musique : une boîte à musique qui se dérègle + nappe sombre + bruits d'usine + poursuite
const MELODY = [12, 7, 3, 7, 12, 7, 3, null, 10, 7, 3, 7, 10, 7, 2, null, 8, 3, 0, 3, 8, 3, -1, null, 7, 3, 0, 3, 2, -1, -5, null,
  12, 15, 14, 12, 10, 12, 7, null, 8, 7, 3, 2, 3, 0, null, null];
const BASS = [-24, -26, -28, -29, -24, -26, -28, -31];
const music = {
  mode: 'menu', chase: 0, timer: null, next: 0, step: 0, nextAmb: 0, nextBeat: 0, pad: null, chaseG: null,
  start() {
    // nappe sombre (seulement en partie)
    const padG = gainNode(0, musicBus);
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.connect(padG);
    for (const f of [55, 55.6, 82.4]) { const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(lp); o.start(); }
    const lfo = ac.createOscillator(), lfoG = gainNode(160); lfo.frequency.value = 0.07; lfo.connect(lfoG); lfoG.connect(lp.frequency); lfo.start();
    this.pad = padG;
    // cordes de poursuite (dissonantes, qui tremblent)
    this.chaseG = gainNode(0, master); this.chaseG.connect(gainNode(0.4, reverb));
    const sf = ac.createBiquadFilter(); sf.type = 'lowpass'; sf.frequency.value = 1400; sf.connect(this.chaseG);
    const trem = gainNode(0.5, sf);
    for (const f of [220, 233.1, 311.1]) { const o = ac.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; const g = gainNode(0.05, trem); o.connect(g); o.start(); }
    const tl = ac.createOscillator(), tlg = gainNode(0.5); tl.frequency.value = 9; tl.connect(tlg); tlg.connect(trem.gain); tl.start();
    this.next = ac.currentTime + 0.3;
    this.timer = setInterval(() => this.schedule(), 80);
    this.setMode(this.mode);
  },
  setMode(m) {
    this.mode = m;
    if (!ac) return;
    const t = ac.currentTime;
    musicBus.gain.cancelScheduledValues(t); musicBus.gain.setValueAtTime(musicBus.gain.value, t);
    musicBus.gain.linearRampToValueAtTime((m === 'menu' ? 0.5 : m === 'game' ? 0.32 : 0) * settings.music / 100, t + 2);
    this.pad.gain.cancelScheduledValues(t); this.pad.gain.setValueAtTime(this.pad.gain.value, t);
    this.pad.gain.linearRampToValueAtTime(m === 'game' ? 0.25 : 0, t + 3);
    ambBus.gain.setValueAtTime(m === 'game' ? settings.sfx / 100 : 0, t);
    if (m !== 'game') this.setChase(0);
  },
  setChase(level) {
    if (!ac || Math.abs(level - this.chase) < 0.04) return;
    this.chase = level;
    const t = ac.currentTime;
    this.chaseG.gain.cancelScheduledValues(t); this.chaseG.gain.setValueAtTime(this.chaseG.gain.value, t);
    this.chaseG.gain.linearRampToValueAtTime(level * 0.55 * settings.music / 100, t + 0.6);
  },
  bell(f, t, vol) {
    for (const [mult, v, d] of [[1, 1, 1.6], [2.76, 0.35, 0.6], [5.4, 0.12, 0.3]]) {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(f * mult, t);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol * v, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(musicBus); o.start(t); o.stop(t + d + 0.05);
    }
  },
  schedule() {
    if (!ac || this.mode === 'off') return;
    const now = ac.currentTime;
    // boîte à musique
    while (this.next < now + 0.3) {
      const n = MELODY[this.step % MELODY.length];
      const wobble = this.mode === 'game' ? (Math.random() - 0.5) * 0.03 : 0; // elle se dérègle...
      const vol = this.chase > 0.3 ? 0.03 : 0.09;
      if (n !== null) this.bell(880 * Math.pow(2, n / 12 + wobble), this.next, vol);
      if (this.step % 8 === 0) {
        const b = BASS[(this.step / 8) % BASS.length];
        tone(440 * Math.pow(2, b / 12), 3.2, 'triangle', vol * 0.8, null, this.next - now, musicBus, 0.3);
      }
      const slow = this.mode === 'game' && this.step % 48 > 40 ? 0.16 : 0; // ralentit comme si elle s'essoufflait
      this.next += 0.42 + slow + (this.mode === 'game' ? Math.random() * 0.04 : 0);
      this.step++;
    }
    // percussions de poursuite
    if (this.chase > 0.05) {
      if (this.nextBeat < now) this.nextBeat = now + 0.05;
      while (this.nextBeat < now + 0.3) {
        const d = this.nextBeat - now;
        tone(95, 0.3, 'sine', 0.5 * this.chase, 42, d, master);
        noise(0.05, 0.08 * this.chase, 6000, 'highpass', d + 0.2, master);
        this.nextBeat += 0.4;
      }
    }
    // bruits lointains de l'usine abandonnée
    if (this.mode === 'game' && now > this.nextAmb) {
      this.nextAmb = now + 5 + Math.random() * 10;
      const k = Math.floor(Math.random() * 5);
      if (k === 0) { noise(0.5, 0.5, 900, 'bandpass', 0, ambBus, 4); tone(130, 0.9, 'triangle', 0.4, 90, 0, ambBus); } // clang métallique
      else if (k === 1) tone(190, 1.6, 'sawtooth', 0.12, 120, 0, ambBus, 0.3); // grincement
      else if (k === 2) for (let i = 0; i < 3; i++) tone(1900, 0.09, 'sine', 0.25, 800, i * 0.7, ambBus); // gouttes
      else if (k === 3) { [1046, 1174, 988, 1318, 932].forEach((f, i) => tone(f, 0.16, 'triangle', 0.18, f * 0.97, i * 0.13, ambBus)); } // rire de jouet
      else for (let i = 0; i < 4; i++) noise(0.12, 0.4, 250, 'lowpass', i * 0.55, ambBus); // pas lointains
    }
  },
};
function applyAudioSettings() {
  if (!ac) return;
  const now = ac.currentTime;
  master.gain.setTargetAtTime(settings.master / 100 * 0.8, now, 0.05);
  sfxBus.gain.setTargetAtTime(settings.sfx / 100, now, 0.05);
  music.setMode(music.mode);
  music.chase = -1; // force la mise à jour
}
document.addEventListener('pointerdown', () => initAudio(), { once: true });

// ------------------------------------------------------------ 3D
const canvas = $('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: !('ontouchstart' in window) });
} catch (err) {
  showBootError('La 3D (WebGL) ne marche pas sur cet appareil.');
  throw err;
}
// grain de film (petite image de bruit qui bouge)
(() => {
  const c = document.createElement('canvas'); c.width = c.height = 160;
  const g = c.getContext('2d'), d = g.createImageData(160, 160);
  for (let k = 0; k < d.data.length; k += 4) { const v = Math.random() * 255; d.data[k] = d.data[k + 1] = d.data[k + 2] = v; d.data[k + 3] = 255; }
  g.putImageData(d, 0, 0);
  $('fx-grain').style.backgroundImage = `url(${c.toDataURL()})`;
})();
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
{ flashlight.shadow.mapSize.set(1024, 1024); flashlight.shadow.camera.near = 0.3; flashlight.shadow.camera.far = 32; flashlight.shadow.bias = -0.002; }
camera.add(flashlight);
flashlight.target.position.set(0, -0.1, -1);
camera.add(flashlight.target);

function canvasTex(size, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
// Hasard « fixe » : tout le monde voit les mêmes décors
function seeded(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = seeded(1234);
function speckle(g, s, n, color, maxA, maxR = 2) {
  for (let k = 0; k < n; k++) {
    g.fillStyle = `rgba(${color},${Math.random() * maxA})`;
    g.fillRect(Math.random() * s, Math.random() * s, 1 + Math.random() * maxR, 1 + Math.random() * maxR);
  }
}
function stains(g, s, n, color, maxA, maxR) {
  for (let k = 0; k < n; k++) {
    const x = Math.random() * s, y = Math.random() * s, r = 4 + Math.random() * maxR;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${color},${Math.random() * maxA})`); gr.addColorStop(1, `rgba(${color},0)`);
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
}
const wallTex = canvasTex(512, (g, s) => {
  // haut : peinture verte qui s'écaille
  g.fillStyle = '#5f7466'; g.fillRect(0, 0, s, s * 0.48);
  for (let k = 0; k < 40; k++) {
    g.fillStyle = `rgba(170,175,150,${0.25 + Math.random() * 0.3})`;
    const x = Math.random() * s, y = Math.random() * s * 0.45, w = 6 + Math.random() * 40, h = 4 + Math.random() * 22;
    g.beginPath(); g.ellipse(x, y, w / 2, h / 2, Math.random() * 3, 0, 7); g.fill();
  }
  // bas : carrelage blanc sale
  g.fillStyle = '#b8b4a6'; g.fillRect(0, s * 0.5, s, s * 0.5);
  for (let y = s * 0.5; y < s; y += 32) for (let x = 0; x < s; x += 32) {
    g.fillStyle = `rgba(${150 + Math.random() * 40},${145 + Math.random() * 35},${120 + Math.random() * 30},.5)`;
    g.fillRect(x + 2, y + 2, 28, 28);
  }
  g.strokeStyle = 'rgba(40,35,30,.55)'; g.lineWidth = 2;
  for (let y = s * 0.5; y <= s; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(s, y); g.stroke(); }
  for (let x = 0; x <= s; x += 32) { g.beginPath(); g.moveTo(x, s * 0.5); g.lineTo(x, s); g.stroke(); }
  // bande rouge
  g.fillStyle = '#7d1a18'; g.fillRect(0, s * 0.47, s, 14);
  // coulures de rouille et saleté
  for (let k = 0; k < 18; k++) {
    const x = Math.random() * s, y0 = Math.random() * s * 0.5, len = 40 + Math.random() * 220;
    const gr = g.createLinearGradient(0, y0, 0, y0 + len);
    gr.addColorStop(0, 'rgba(90,45,15,.55)'); gr.addColorStop(1, 'rgba(90,45,15,0)');
    g.fillStyle = gr; g.fillRect(x, y0, 2 + Math.random() * 5, len);
  }
  stains(g, s, 30, '20,15,10', 0.35, 50);
  const floorGr = g.createLinearGradient(0, s * 0.8, 0, s);
  floorGr.addColorStop(0, 'rgba(15,10,5,0)'); floorGr.addColorStop(1, 'rgba(15,10,5,.55)');
  g.fillStyle = floorGr; g.fillRect(0, s * 0.8, s, s * 0.2);
  speckle(g, s, 3000, '0,0,0', 0.25);
});
const floorTex = canvasTex(512, (g, s) => {
  g.fillStyle = '#4b463f'; g.fillRect(0, 0, s, s);
  speckle(g, s, 9000, '0,0,0', 0.3, 2); speckle(g, s, 4000, '200,190,170', 0.12, 2);
  stains(g, s, 18, '10,8,5', 0.55, 70); // flaques d'huile
  g.strokeStyle = 'rgba(20,15,10,.6)'; g.lineWidth = 3; g.strokeRect(0, 0, s, s); // joints de dalles
  g.strokeStyle = 'rgba(15,12,8,.5)'; g.lineWidth = 1.5;
  for (let k = 0; k < 5; k++) { // fissures
    let x = Math.random() * s, y = Math.random() * s; g.beginPath(); g.moveTo(x, y);
    for (let n = 0; n < 8; n++) { x += (Math.random() - 0.5) * 60; y += (Math.random() - 0.5) * 60; g.lineTo(x, y); }
    g.stroke();
  }
}, M.W, M.H);
const ceilTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#1d1c1a'; g.fillRect(0, 0, s, s);
  g.strokeStyle = '#0c0b0a'; g.lineWidth = 6; g.strokeRect(0, 0, s, s);
  stains(g, s, 10, '60,40,20', 0.4, 40); speckle(g, s, 2000, '0,0,0', 0.4);
}, M.W, M.H);
const crateTex = canvasTex(256, (g, s) => {
  g.fillStyle = '#8a6a3e'; g.fillRect(0, 0, s, s);
  for (let y = 0; y < s; y += 32) { g.fillStyle = `rgba(0,0,0,${0.05 + Math.random() * 0.1})`; g.fillRect(0, y, s, 30); g.fillStyle = 'rgba(30,20,8,.6)'; g.fillRect(0, y + 30, s, 2); }
  g.strokeStyle = '#4a3418'; g.lineWidth = 16; g.strokeRect(8, 8, s - 16, s - 16);
  g.beginPath(); g.moveTo(16, 16); g.lineTo(s - 16, s - 16); g.stroke();
  g.fillStyle = 'rgba(30,20,10,.75)'; g.font = 'bold 30px Arial'; g.fillText('FRAGILE', 70, 140);
  speckle(g, s, 1500, '0,0,0', 0.25);
});
const cardTex = canvasTex(128, (g, s) => {
  g.fillStyle = '#a98656'; g.fillRect(0, 0, s, s);
  g.fillStyle = 'rgba(80,60,30,.6)'; g.fillRect(0, s * 0.45, s, 12);
  speckle(g, s, 800, '0,0,0', 0.2);
});
const rustTex = canvasTex(128, (g, s) => {
  g.fillStyle = '#6b5a4a'; g.fillRect(0, 0, s, s);
  stains(g, s, 25, '110,50,15', 0.6, 25); speckle(g, s, 1500, '0,0,0', 0.3);
});
const glowTex = canvasTex(64, (g, s) => {
  const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  gr.addColorStop(0, 'rgba(255,240,180,1)'); gr.addColorStop(0.3, 'rgba(255,210,90,.6)'); gr.addColorStop(1, 'rgba(255,200,80,0)');
  g.fillStyle = gr; g.fillRect(0, 0, s, s);
});

const redTex = canvasTex(64, (g, s) => { const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2); gr.addColorStop(0, 'rgba(255,40,30,.9)'); gr.addColorStop(1, 'rgba(255,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s); });
// Affiches et graffitis de l'usine
const POSTERS = [
  { bg: '#e9c46a', fg: '#7d1a18', lines: ['SOURIEZ !', '☺', 'Les jouets', 'vous regardent'] },
  { bg: '#2a9d8f', fg: '#fff', lines: ['ICI ON', 'FABRIQUE', 'DU BONHEUR'] },
  { bg: '#f1e3c6', fg: '#222', lines: ['RÈGLE N°1', 'Ne restez', 'JAMAIS seul'] },
  { bg: '#264653', fg: '#e9c46a', lines: ['QUI EST', 'VRAIMENT', 'VOTRE', 'COLLÈGUE ?'] },
  { bg: '#e76f51', fg: '#fff', lines: ['EMPLOYÉ', 'DU MOIS', '???'] },
  { bg: '#ddd', fg: '#7d1a18', lines: ['ATTENTION', 'Machines', 'en marche'] },
];
const posterTex = POSTERS.map((p, n) => canvasTex(256, (g, s) => {
  g.fillStyle = p.bg; g.fillRect(0, 0, s, s * 1.4);
  g.fillStyle = p.fg; g.textAlign = 'center'; g.font = 'bold 34px Arial Black, Arial';
  p.lines.forEach((l, k) => g.fillText(l, s / 2, 60 + k * 46));
  g.strokeStyle = p.fg; g.lineWidth = 6; g.strokeRect(10, 10, s - 20, s - 20);
  speckle(g, s, 2500, '0,0,0', 0.35, 3); stains(g, s, 6, '60,40,20', 0.5, 40);
  // coin déchiré
  g.fillStyle = 'rgba(0,0,0,1)'; g.globalCompositeOperation = 'destination-out';
  g.beginPath(); g.moveTo(s, s); g.lineTo(s - 50 - n * 6, s); g.lineTo(s, s - 40 - n * 5); g.fill();
}));
const GRAFFITI = ['AIDE-MOI', 'IL EST PARMI NOUS', 'NE LUI FAIS PAS CONFIANCE', 'SORTEZ', '4 CHIFFRES...'];
const graffitiTex = GRAFFITI.map((t) => {
  const tex = canvasTex(512, (g, s) => {
    g.clearRect(0, 0, s, s);
    g.fillStyle = 'rgba(140,10,10,.85)'; g.font = `bold ${t.length > 12 ? 44 : 70}px Comic Sans MS, cursive`;
    g.textAlign = 'center'; g.save(); g.translate(s / 2, s / 2); g.rotate(-0.08); g.fillText(t, 0, 0); g.restore();
    for (let k = 0; k < 14; k++) { const x = 60 + Math.random() * (s - 120); g.fillRect(x, s / 2 + 10, 3, 10 + Math.random() * 60); }
    // mains
    for (let h = 0; h < 2; h++) {
      const hx = 80 + h * 330 + Math.random() * 30, hy = 120 + Math.random() * 60;
      g.beginPath(); g.ellipse(hx, hy + 30, 22, 28, 0, 0, 7); g.fill();
      for (let f = 0; f < 5; f++) { g.beginPath(); g.ellipse(hx - 22 + f * 11, hy - 8 - (f === 0 ? -14 : Math.abs(2 - f) * -4), 5, 16, (f - 2) * 0.15, 0, 7); g.fill(); }
    }
  });
  return tex;
});

const WALL_H = 6;
const roomLights = [];
const dust = { points: null };
const mats = {
  metal: new THREE.MeshLambertMaterial({ color: 0x5b6066 }),
  darkMetal: new THREE.MeshLambertMaterial({ color: 0x2a2d30 }),
  rust: new THREE.MeshLambertMaterial({ map: rustTex }),
  rubber: new THREE.MeshLambertMaterial({ color: 0x151515 }),
  wood: new THREE.MeshLambertMaterial({ color: 0x6b4a2a }),
  card: new THREE.MeshLambertMaterial({ map: cardTex }),
  crate: new THREE.MeshLambertMaterial({ map: crateTex }),
  white: new THREE.MeshLambertMaterial({ color: 0xe8e2d0 }),
  eye: new THREE.MeshBasicMaterial({ color: 0x111111 }),
};
const toyColors = [0xe63946, 0x4895ef, 0x52b788, 0xffd60a, 0xb5179e, 0xf4a261, 0x9c6b3c, 0xff8fab];
const toyMat = toyColors.map((c) => new THREE.MeshLambertMaterial({ color: c }));
const G = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 10),
  sph: new THREE.SphereGeometry(1, 12, 9),
};
function part(geo, mat, x, y, z, sx, sy, sz, parent) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.scale.set(sx, sy, sz);
  m.castShadow = true; m.receiveShadow = true; (parent || scene).add(m); return m;
}
// Petits jouets (ours, cubes, balles, têtes de poupée)
function toy(x, y, z, size, parent) {
  const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = rnd() * 6.3;
  const k = Math.floor(rnd() * 4), mat = toyMat[Math.floor(rnd() * toyMat.length)];
  if (k === 0) { // ourson
    part(G.sph, mat, 0, size * 0.5, 0, size * 0.45, size * 0.5, size * 0.4, g);
    part(G.sph, mat, 0, size * 1.15, 0, size * 0.33, size * 0.33, size * 0.33, g);
    part(G.sph, mat, -size * 0.25, size * 1.4, 0, size * 0.12, size * 0.12, size * 0.12, g);
    part(G.sph, mat, size * 0.25, size * 1.4, 0, size * 0.12, size * 0.12, size * 0.12, g);
    part(G.sph, mats.eye, -size * 0.12, size * 1.2, size * 0.3, size * 0.05, size * 0.05, size * 0.05, g);
    part(G.sph, mats.eye, size * 0.12, size * 1.2, size * 0.3, size * 0.05, size * 0.05, size * 0.05, g);
  } else if (k === 1) { // cube de lettres
    part(G.box, mat, 0, size * 0.4, 0, size * 0.8, size * 0.8, size * 0.8, g);
  } else if (k === 2) { // balle
    part(G.sph, mat, 0, size * 0.4, 0, size * 0.4, size * 0.4, size * 0.4, g);
  } else { // tête de poupée qui fixe
    part(G.sph, new THREE.MeshLambertMaterial({ color: 0xf0d5c0 }), 0, size * 0.4, 0, size * 0.4, size * 0.42, size * 0.4, g);
    part(G.sph, mats.eye, -size * 0.14, size * 0.48, size * 0.35, size * 0.07, size * 0.07, size * 0.07, g);
    part(G.sph, mats.eye, size * 0.14, size * 0.48, size * 0.35, size * 0.07, size * 0.07, size * 0.07, g);
  }
  (parent || scene).add(g); return g;
}

function buildProp(p) {
  const C = M.CELL;
  const x0 = p.x * C, z0 = p.y * C, W = p.w * C, D = p.h * C, cx = x0 + W / 2, cz = z0 + D / 2;
  if (p.type === 'tapis') {
    part(G.box, mats.rubber, cx, 1.0, cz, W - 0.2, 0.12, D * 0.62);
    part(G.box, mats.metal, cx, 0.95, cz - D * 0.33, W - 0.1, 0.25, 0.1);
    part(G.box, mats.metal, cx, 0.95, cz + D * 0.33, W - 0.1, 0.25, 0.1);
    for (let x = x0 + 0.6; x < x0 + W; x += 2.4) {
      part(G.box, mats.darkMetal, x, 0.45, cz - D * 0.3, 0.12, 0.9, 0.12);
      part(G.box, mats.darkMetal, x, 0.45, cz + D * 0.3, 0.12, 0.9, 0.12);
    }
    for (const ex of [x0 + 0.15, x0 + W - 0.15]) {
      const r = part(G.cyl, mats.metal, ex, 1.0, cz, 0.18, D * 0.62, 0.18); r.rotation.x = Math.PI / 2;
    }
    for (let x = x0 + 1; x < x0 + W - 0.5; x += 1.3 + rnd() * 1.5) toy(x, 1.06, cz + (rnd() - 0.5) * 0.8, 0.35 + rnd() * 0.2);
  } else if (p.type === 'etagere') {
    const sh = [0.25, 1.05, 1.85, 2.65];
    for (const y of sh) part(G.box, mats.rust, cx, y, cz, W - 0.3, 0.06, D * 0.7);
    for (let x = x0 + 0.2; x <= x0 + W - 0.15; x += (W - 0.4) / Math.round(W / 3)) {
      part(G.box, mats.darkMetal, x, 1.5, cz - D * 0.33, 0.1, 3.0, 0.1);
      part(G.box, mats.darkMetal, x, 1.5, cz + D * 0.33, 0.1, 3.0, 0.1);
    }
    for (const y of sh) for (let x = x0 + 0.6; x < x0 + W - 0.5; x += 0.9 + rnd() * 0.6) {
      if (rnd() < 0.25) continue;
      if (rnd() < 0.7) { const s = 0.5 + rnd() * 0.3; const b = part(G.box, mats.card, x, y + s / 2 + 0.03, cz + (rnd() - 0.5) * 0.6, s, s * (0.7 + rnd() * 0.5), s); b.rotation.y = (rnd() - 0.5) * 0.4; }
      else toy(x, y + 0.03, cz, 0.3);
    }
  } else if (p.type === 'etabli') {
    part(G.box, mats.wood, cx, 1.0, cz, W * 0.8, 0.12, D * 0.55);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(G.box, mats.darkMetal, cx + sx * W * 0.37, 0.5, cz + sz * D * 0.24, 0.12, 1.0, 0.12);
    part(G.box, mats.wood, cx, 0.3, cz, W * 0.75, 0.06, D * 0.5);
    for (let k = 0; k < 6; k++) toy(cx + (rnd() - 0.5) * W * 0.7, 1.06, cz + (rnd() - 0.5) * D * 0.4, 0.25 + rnd() * 0.15);
    part(G.box, mats.metal, cx - W * 0.3, 1.2, cz, 0.3, 0.3, 0.3); // étau
    const lampArm = part(G.cyl, mats.darkMetal, cx + W * 0.3, 1.5, cz - D * 0.2, 0.03, 1.0, 0.03); lampArm.rotation.z = 0.4;
    part(G.sph, new THREE.MeshBasicMaterial({ color: 0xffe9a8 }), cx + W * 0.2, 1.95, cz - D * 0.2, 0.1, 0.1, 0.1);
  } else if (p.type === 'peluches') {
    for (let k = 0; k < (IS_TOUCH ? 35 : 70); k++) {
      const a = rnd() * 6.3, r = rnd(), h = (1 - r) * 2.2;
      const x = cx + Math.cos(a) * r * W * 0.45, z = cz + Math.sin(a) * r * D * 0.45;
      const s = 0.25 + rnd() * 0.25;
      part(G.sph, toyMat[Math.floor(rnd() * toyMat.length)], x, h + s * 0.6, z, s, s * 0.9, s);
      if (rnd() < 0.4) part(G.sph, mats.eye, x + s * 0.3, h + s * 0.8, z + s * 0.8, 0.05, 0.05, 0.05);
    }
  }
}

function buildWorld() {
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.25;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(M.W * M.CELL, M.H * M.CELL), new THREE.MeshLambertMaterial({ map: floorTex }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(M.W * M.CELL / 2, 0, M.H * M.CELL / 2);
  floor.receiveShadow = true;
  scene.add(floor);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(M.W * M.CELL, M.H * M.CELL), new THREE.MeshLambertMaterial({ map: ceilTex }));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(M.W * M.CELL / 2, WALL_H, M.H * M.CELL / 2);
  scene.add(ceil);

  const walls = [], crates = [];
  const isFloor = (i, j) => { const r = M.GRID[j]; const v = r && r[i]; return v === M.FLOOR || v === M.EXIT; };
  for (let j = 0; j < M.H; j++) for (let i = 0; i < M.W; i++) {
    const c = M.GRID[j][i];
    if (c === M.WALL) {
      let edge = false;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const r = M.GRID[j + dj]; const v = r && r[i + di];
        if (v !== undefined && v !== M.WALL) edge = true;
      }
      if (edge) walls.push([i, j]);
    } else if (c === M.PROP && !M.PROPS.some((p) => i >= p.x && i < p.x + p.w && j >= p.y && j < p.y + p.h)) crates.push([i, j]);
  }
  const wm = new THREE.InstancedMesh(new THREE.BoxGeometry(M.CELL, WALL_H, M.CELL), new THREE.MeshLambertMaterial({ map: wallTex }), walls.length);
  const mtx = new THREE.Matrix4();
  walls.forEach(([i, j], k) => { mtx.makeTranslation((i + 0.5) * M.CELL, WALL_H / 2, (j + 0.5) * M.CELL); wm.setMatrixAt(k, mtx); });
  wm.castShadow = true; wm.receiveShadow = true;
  scene.add(wm);

  // Caisses empilées dans les coins
  for (const [i, j] of crates) {
    const n = 1 + Math.floor(rnd() * 2);
    for (let k = 0; k < n; k++) {
      const s = M.CELL * (0.8 - k * 0.15);
      const b = part(G.box, mats.crate, (i + 0.5) * M.CELL + (rnd() - 0.5) * 0.2, k * M.CELL * 0.8 + s / 2 - (k ? 0.05 : 0), (j + 0.5) * M.CELL, s, s, s);
      b.rotation.y = (rnd() - 0.5) * 0.5;
    }
  }
  for (const p of M.PROPS) buildProp(p);

  // Tuyaux au plafond, le long des pièces
  for (const r of M.ROOMS) {
    const zA = r.y * M.CELL + 0.35, zB = (r.y + r.h) * M.CELL - 0.35, x0 = r.x * M.CELL, len = r.w * M.CELL;
    for (const [z, y, rad] of [[zA, 5.3, 0.14], [zA + 0.4, 5.55, 0.08], [zB, 5.4, 0.18]]) {
      const pipe = part(G.cyl, mats.rust, x0 + len / 2, y, z, rad, len, rad); pipe.rotation.z = Math.PI / 2; pipe.castShadow = false;
    }
    const vp = part(G.cyl, mats.rust, x0 + 0.5 + rnd() * (len - 1), 2.7, zB - 0.05, 0.1, 5.4, 0.1); vp.castShadow = false;
  }

  // Affiches et graffitis sur les murs
  const spots = [];
  for (let j = 1; j < M.H - 1; j++) for (let i = 1; i < M.W - 1; i++) {
    if (!isFloor(i, j)) continue;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (M.GRID[j + dj][i + di] === M.WALL) spots.push([i, j, di, dj]);
  }
  for (let k = 0; k < (IS_TOUCH ? 30 : 46); k++) {
    const [i, j, di, dj] = spots[Math.floor(rnd() * spots.length)];
    const graff = rnd() < 0.35;
    const tex = graff ? graffitiTex[Math.floor(rnd() * graffitiTex.length)] : posterTex[Math.floor(rnd() * posterTex.length)];
    const w = graff ? 2.8 : 1.1, h = graff ? 2.8 : 1.5;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.05 }));
    const cxp = (i + 0.5) * M.CELL + di * (M.CELL / 2 - 0.02 - k * 0.0005), czp = (j + 0.5) * M.CELL + dj * (M.CELL / 2 - 0.02 - k * 0.0005);
    m.position.set(cxp + (dj ? (rnd() - 0.5) * 1.2 : 0), graff ? 2.4 : 2.0 + rnd() * 0.4, czp + (di ? (rnd() - 0.5) * 1.2 : 0));
    m.rotation.y = Math.atan2(-di, -dj); m.rotation.z = graff ? 0 : (rnd() - 0.5) * 0.12;
    m.receiveShadow = true;
    scene.add(m);
  }

  // Jouets abandonnés par terre
  const floorCells = [];
  for (let j = 0; j < M.H; j++) for (let i = 0; i < M.W; i++) if (M.GRID[j][i] === M.FLOOR) floorCells.push([i, j]);
  for (let k = 0; k < (IS_TOUCH ? 25 : 55); k++) {
    const [i, j] = floorCells[Math.floor(rnd() * floorCells.length)];
    const t = toy((i + rnd()) * M.CELL, 0, (j + rnd()) * M.CELL, 0.25 + rnd() * 0.15);
    if (rnd() < 0.5) t.rotation.z = Math.PI / 2; // renversé
  }

  // Lampes suspendues qui grésillent
  const shadeGeo = new THREE.ConeGeometry(0.55, 0.45, 14, 1, true);
  const shadeMat = new THREE.MeshLambertMaterial({ color: 0x3a4a3a, side: THREE.DoubleSide });
  for (const r of M.ROOMS) {
    const big = r.w * r.h > 60;
    const pts = big ? [[r.x + r.w * 0.3, r.y + r.h / 2], [r.x + r.w * 0.7, r.y + r.h / 2]] : [[r.x + r.w / 2, r.y + r.h / 2]];
    pts.forEach(([lx, lz], n) => {
      const X = lx * M.CELL, Z = lz * M.CELL;
      const color = r.id === 'sortie' ? 0xff3030 : 0xffc890;
      let L = null;
      if (n === 0 || !IS_TOUCH) {
        L = new THREE.PointLight(color, 26, Math.max(r.w, r.h) * M.CELL * (big ? 0.6 : 0.9), 1);
        L.position.set(X, WALL_H - 1.25, Z); scene.add(L);
      }
      const cable = part(G.cyl, mats.darkMetal, X, WALL_H - 0.5, Z, 0.015, 1.0, 0.015); cable.castShadow = false;
      const shade = new THREE.Mesh(shadeGeo, shadeMat); shade.position.set(X, WALL_H - 1.05, Z); scene.add(shade);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), new THREE.MeshBasicMaterial({ color: r.id === 'sortie' ? 0xff6060 : 0xfff0c0 }));
      bulb.position.set(X, WALL_H - 1.25, Z); scene.add(bulb);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.6 }));
      halo.scale.set(1.6, 1.6, 1); halo.position.copy(bulb.position); scene.add(halo);
      roomLights.push({ L, bulb, halo, base: 26, off: 0 });
    });
  }

  // Poussière qui flotte dans l'air
  const N = IS_TOUCH ? 250 : 600;
  const pos = new Float32Array(N * 3);
  for (let k = 0; k < N; k++) { pos[k * 3] = (Math.random() - 0.5) * 30; pos[k * 3 + 1] = Math.random() * WALL_H; pos[k * 3 + 2] = (Math.random() - 0.5) * 30; }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  dust.points = new THREE.Points(dg, new THREE.PointsMaterial({ color: 0xd8cbb0, size: 0.05, transparent: true, opacity: 0.55, depthWrite: false }));
  scene.add(dust.points);

  // Panneau SORTIE au-dessus de la porte
  const signTex = canvasTex(256, (g, s) => { g.fillStyle = '#0a3d12'; g.fillRect(0, 0, s, s); g.fillStyle = '#4dff6a'; g.font = 'bold 60px Arial'; g.textAlign = 'center'; g.fillText('SORTIE', s / 2, s / 2 + 20); });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.6), new THREE.MeshBasicMaterial({ map: signTex }));
  sign.position.set(M.DOOR_POS.x - 0.36, 5.1, M.DOOR_POS.z - 1.8); sign.rotation.y = -Math.PI / 2; scene.add(sign);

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

function limb(w, h, mat, x, y, extra) {
  const pivot = new THREE.Group(); pivot.position.set(x, y, 0);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(w / 2, Math.max(0.01, h - w), 4, 8), mat); m.position.y = -h / 2;
  pivot.add(m);
  if (extra) { extra.position.y = -h; pivot.add(extra); }
  return pivot;
}
const bootMat = new THREE.MeshLambertMaterial({ color: 0x2a1d12 });
const strapMat = new THREE.MeshLambertMaterial({ color: 0x23262b });
function makeWorker(color) {
  const g = new THREE.Group();
  const cloth = new THREE.MeshLambertMaterial({ color });
  const boot = () => { const b = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.3), bootMat); b.position.z = 0.05; return b; };
  const hand = () => new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), skin);
  const legL = limb(0.19, 0.78, pants, -0.12, 0.84, boot()), legR = limb(0.19, 0.78, pants, 0.12, 0.84, boot());
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.42, 4, 12), cloth); body.position.y = 1.15; body.scale.z = 0.8;
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.07, 14), strapMat); belt.position.y = 0.92; belt.scale.z = 0.8;
  const strapL = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.5, 0.02), strapMat); strapL.position.set(-0.13, 1.3, 0.235);
  const strapR = strapL.clone(); strapR.position.x = 0.13;
  const pocket = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, 0.02), strapMat); pocket.position.set(0, 1.15, 0.245);
  const armL = limb(0.13, 0.62, cloth, -0.4, 1.45, hand()), armR = limb(0.13, 0.62, cloth, 0.4, 1.45, hand());
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.12, 8), skin); neck.position.y = 1.52;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), skin); head.position.y = 1.72;
  const hatG = new THREE.Group();
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.245, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmetMat); helmet.position.y = 1.77;
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.03, 18), helmetMat); brim.position.y = 1.77;
  const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 10), new THREE.MeshBasicMaterial({ color: 0xfff3c0 }));
  lamp.rotation.x = Math.PI / 2; lamp.position.set(0, 1.86, 0.22);
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 4), black); eyeL.position.set(-0.08, 1.73, 0.2);
  const eyeR = eyeL.clone(); eyeR.position.x = 0.08;
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.015, 0.01), black); mouth.position.set(0, 1.63, 0.21);
  g.add(legL, legR, body, belt, strapL, strapR, pocket, armL, armR, neck, head, hatG, eyeL, eyeR, mouth);
  hatG.add(helmet, brim, lamp);
  const redGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: redTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  redGlow.scale.set(0.7, 0.4, 1); redGlow.position.set(0, 1.73, 0.26); redGlow.visible = false; g.add(redGlow);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return { g, legs: [legL, legR], arms: [armL, armR], tagY: 2.62, eyes: [eyeL, eyeR], redGlow, hatG, hatBase: [helmet, brim, lamp], red: false };
}
const redEye = new THREE.MeshBasicMaterial({ color: 0xff1010, fog: false });
function setRedEyes(rig, on) {
  if (!rig.eyes || rig.red === on) return;
  rig.red = on;
  for (const e of rig.eyes) { e.material = on ? redEye : black; e.scale.setScalar(on ? 1.5 : 1); }
  rig.redGlow.visible = on;
}
const hairMat = new THREE.MeshLambertMaterial({ color: 0x3a2414 });
function setHat(rig, id) {
  const h = rig.hatG;
  h.clear();
  if (id === 'helmet' || !HAT_ICON[id]) { h.add(...rig.hatBase); return; }
  const mk = (geo, color, x, y, z, basic) => { const m = new THREE.Mesh(geo, basic ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshLambertMaterial({ color })); m.position.set(x, y, z); h.add(m); return m; };
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.23, 14, 8, 0, 6.3, 0, 1.35), hairMat); hair.position.y = 1.74; h.add(hair);
  if (id === 'party') { mk(new THREE.ConeGeometry(0.15, 0.4, 14), 0xb5179e, 0, 2.13, 0); mk(new THREE.SphereGeometry(0.055, 8, 6), 0xffd60a, 0, 2.35, 0); mk(new THREE.TorusGeometry(0.12, 0.02, 6, 16), 0xffd60a, 0, 2.03, 0).rotation.x = 1.57; }
  else if (id === 'bunny') for (const sx of [-1, 1]) { const e = mk(new THREE.CapsuleGeometry(0.055, 0.32, 4, 8), 0xf4f0ea, sx * 0.1, 2.16, 0); e.rotation.z = -sx * 0.18; const i = mk(new THREE.CapsuleGeometry(0.03, 0.26, 4, 8), 0xff8fab, sx * 0.1, 2.16, 0.04); i.rotation.z = -sx * 0.18; }
  else if (id === 'top') { mk(new THREE.CylinderGeometry(0.17, 0.16, 0.34, 18), 0x15151a, 0, 2.1, 0); mk(new THREE.CylinderGeometry(0.29, 0.29, 0.03, 20), 0x15151a, 0, 1.94, 0); mk(new THREE.CylinderGeometry(0.172, 0.17, 0.06, 18), 0xb3122e, 0, 1.99, 0); }
  else if (id === 'horns') for (const sx of [-1, 1]) mk(new THREE.ConeGeometry(0.05, 0.22, 10), 0xc1121f, sx * 0.13, 2.02, 0.03).rotation.z = -sx * 0.45;
  else if (id === 'halo') mk(new THREE.TorusGeometry(0.19, 0.022, 8, 28), 0xffe98a, 0, 2.16, 0, true).rotation.x = 1.45;
  else if (id === 'crown') { mk(new THREE.CylinderGeometry(0.2, 0.18, 0.12, 18, 1, true), 0xffc300, 0, 1.97, 0).material.side = THREE.DoubleSide; for (let k = 0; k < 6; k++) { const a = k / 6 * 6.283; mk(new THREE.ConeGeometry(0.045, 0.13, 6), 0xffc300, Math.cos(a) * 0.18, 2.09, Math.sin(a) * 0.18); mk(new THREE.SphereGeometry(0.025, 6, 5), 0xe63946, Math.cos(a) * 0.19, 1.98, Math.sin(a) * 0.19); } }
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
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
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
  if (!isM) setHat(rig, p.hat);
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
    if (!o.isMonster) setRedEyes(o.rig, !!p.red);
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
let bodyObjs = [], bodySig = '';
function syncBodies(s) {
  const sig = s.bodies.map((b) => b.id + b.x).join();
  if (sig === bodySig) return;
  bodySig = sig;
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

// ------------------------------------------------------------ Piles, disjoncteur, flash et jumpscare
const batObjs = new Map();
function syncBatteries(s) {
  const seen = new Set();
  for (const [i, j] of s.batteries) {
    const k = i + ',' + j; seen.add(k);
    if (batObjs.has(k)) continue;
    const g = new THREE.Group(), c = M.cellCenter(i, j);
    part(G.cyl, new THREE.MeshLambertMaterial({ color: 0x2fbf5a, emissive: 0x0c5a24 }), 0, 0.55, 0, 0.11, 0.34, 0.11, g);
    part(G.cyl, mats.metal, 0, 0.75, 0, 0.05, 0.07, 0.05, g);
    const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x66ff88, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.6 }));
    gl.scale.set(1.1, 1.1, 1); gl.position.y = 0.6; g.add(gl);
    g.position.set(c.x, 0, c.z); scene.add(g); batObjs.set(k, g);
  }
  for (const [k, o] of batObjs) if (!seen.has(k)) { scene.remove(o); batObjs.delete(k); }
}
const fuse = M.cellCenter(...M.FUSE_CELL);
part(G.box, mats.rust, fuse.x, 1.5, fuse.z + 1.35, 0.9, 1.2, 0.25);
const fuseLamp = part(G.sph, new THREE.MeshBasicMaterial({ color: 0x30ff60 }), fuse.x, 1.9, fuse.z + 1.2, 0.07, 0.07, 0.07);
part(G.box, new THREE.MeshLambertMaterial({ color: 0xc1121f }), fuse.x, 1.45, fuse.z + 1.18, 0.1, 0.35, 0.12);
const burst = new THREE.PointLight(0xffffff, 0, 22, 1); burst.position.y = 1.7; scene.add(burst);
// Le jumpscare : le monstre te saute au visage quand il t'attrape
const jump = makeMonster(); jump.g.visible = false; jump.g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; } }); scene.add(jump.g);
const jumpLight = new THREE.PointLight(0xff5030, 0, 6, 1); scene.add(jumpLight);
let jumpT = 0;
function startJump() { jumpT = 1.15; jump.yaw = me.yaw; jump.g.visible = true; }
function updateJump(dt) {
  if (jumpT <= 0) return false;
  jumpT -= dt;
  const k = Math.min(1, (1.15 - jumpT) / 0.22), d = 2.6 - 1.65 * k, fx = -Math.sin(jump.yaw), fz = -Math.cos(jump.yaw);
  const j = () => (Math.random() - 0.5) * 0.09 * k;
  camera.position.set(me.x + j(), 1.62 + j(), me.z + j());
  camera.rotation.set(j(), jump.yaw + j(), j() * 2, 'YXZ');
  jump.g.position.set(me.x + fx * d, 1.62 - 2.66, me.z + fz * d); jump.g.rotation.y = jump.yaw;
  jump.arms[0].rotation.x = jump.arms[1].rotation.x = -1.9 - Math.sin(jumpT * 40) * 0.15;
  jumpLight.position.set(me.x, 2.1, me.z); jumpLight.intensity = 9;
  if (jumpT <= 0) { jump.g.visible = false; jumpLight.intensity = 0; }
  return true;
}
function useFlashKey() {
  if (!inGame || !me.alive || me.escaped || (role === 'monstre' && myForm)) return;
  if (!myCharges()) { toast(t('noCharge'), 1800); return; }
  socket.emit('pos', { x: me.x, z: me.z, ry: me.yaw + Math.PI });
  socket.emit('flash');
}
const myState = () => gs && (gs.players.find((p) => p.id === myId) || (role === 'monstre' ? gs.players.find((p) => p.monster) : null));
const myCharges = () => (myState() || {}).ch || 0;
function hauntKey() {
  if (!inGame || me.alive || ended || performance.now() < hauntAt) return;
  hauntAt = performance.now() + M.HAUNT_MS;
  socket.emit('haunt', { x: camera.position.x, z: camera.position.z });
}
socket.on('flash', (d) => {
  burst.position.set(d.x, 1.7, d.z); burst.intensity = 90;
  if (Math.hypot(d.x - me.x, d.z - me.z) < 25) sfx.flash();
  if (d.stun) {
    if (role === 'monstre') { stunnedUntil = performance.now() + M.STUN_MS; $('white-flash').style.opacity = 1; setTimeout(() => { $('white-flash').style.opacity = 0; }, 1200); toast(t('youStunned'), 2500); }
    else toast(t('stunned'), 2500);
  }
});
socket.on('battery', () => { sfx.battery(); toast(t(IS_TOUCH ? 'batteryT' : 'battery'), 2000); });
socket.on('haunt', (d) => { const q = Math.hypot(d.x - camera.position.x, d.z - camera.position.z); if (q < 30) { blackoutUntil = performance.now() + 2200; sfx.haunt(1 - q / 40); } });
socket.on('power', (d) => { sfx.power(d.on); toast(d.clues ? t('newClues') : d.on ? (d.by ? t('powerOnBy', { name: escapeHtml(d.by) }) : t('powerOn')) : t('powerOff'), 4000); fuseLamp.material.color.set(d.on ? 0x30ff60 : 0xff2020); });
socket.on('revived', (d) => {
  sfx.clue();
  if (d.id === myId) { me.alive = true; me.stamina = 100; me.pitch = 0; toast(t('youRevived', { by: escapeHtml(d.by) }), 4000); relock(); }
  else toast(t('revived', { by: escapeHtml(d.by), name: escapeHtml(d.name) }), 3000);
});

// ------------------------------------------------------------ Le sacrifice
const sacFrozen = () => !!(gs && gs.sac && gs.sac.phase !== 'vote') || !!sc.on;
const sc = { on: false, t: 0, g: null, worker: null, mon: null, d: null, said: 0 };
const altar = M.cellCenter(...M.SAC_CELL);
const sacLight = new THREE.SpotLight(0xff2030, 0, 16, 0.42, 0.6, 1); sacLight.position.set(altar.x, 5.9, altar.z); sacLight.target.position.set(altar.x, 0, altar.z); scene.add(sacLight, sacLight.target);
let sacMyVote = null, sacSig = '', wheel = null;
function proposeSac() {
  if (!inGame || !me.alive || me.escaped || ended) return;
  socket.emit('sacPropose', (r) => { if (r && r.error) toast(r.error, 2500); });
}
function sacVote(v) { sacMyVote = v; socket.emit('sacVote', v); sfx.key(v ? 4 : 1); }
socket.on('sac', (d) => {
  if (d.tp) { firstState = true; for (const k in keys) keys[k] = false; closeKeypad(); closeClue(); if (mapOpen) toggleMap(); }
  document.body.classList.toggle('sac', ['talk', 'wheel', 'choose', 'scene'].includes(d.phase));
  if (d.phase === 'vote') { sacMyVote = null; sfx.siren(); }
  if (d.phase === 'refused') toast(t('sacRefused'), 3000);
  if (d.phase === 'nobody') toast(t('sacNobody'), 3500);
  if (d.phase === 'talk') { sfx.reveal(); jumpT = 0; jump.g.visible = false; jumpLight.intensity = 0; }
  if (d.phase === 'wheel') wheel = { ids: d.ids, k: d.ids.indexOf(d.chooser), t0: performance.now(), last: -1 };
  if (d.phase === 'choose') { sfx.clue(); if (d.chooser === myId && document.pointerLockElement) document.exitPointerLock(); }
  if (d.phase === 'scene') startSacScene(d);
  if (d.phase === 'over') endSacScene();
});
function drawWheel() {
  const cv = $('sac-wheel'), g = cv.getContext('2d'), n = wheel.ids.length, A = Math.PI * 2 / n;
  const k = Math.min(1, (performance.now() - wheel.t0) / 4600), e = 1 - Math.pow(1 - k, 3);
  // la flèche est en haut : on arrive pile au milieu de la case tirée au sort
  const rot = e * (Math.PI * 2 * 6 - (wheel.k + 0.5) * A) - Math.PI / 2;
  g.clearRect(0, 0, 420, 420); g.save(); g.translate(210, 216);
  wheel.ids.forEach((id, i) => {
    const p = gs.players.find((q) => q.id === id) || { name: '?', color: '#555' };
    g.fillStyle = p.color; g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, 195, rot + i * A, rot + (i + 1) * A); g.fill(); g.strokeStyle = '#1a0508'; g.lineWidth = 4; g.stroke();
    g.save(); g.rotate(rot + (i + 0.5) * A); g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 5; g.font = 'bold 22px Arial'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.strokeText(p.name, 180, 0, 125); g.fillText(p.name, 180, 0, 125); g.restore();
  });
  g.fillStyle = '#1a0508'; g.beginPath(); g.arc(0, 0, 26, 0, 7); g.fill(); g.restore();
  g.fillStyle = '#ffd60a'; g.beginPath(); g.moveTo(210, 44); g.lineTo(190, 2); g.lineTo(230, 2); g.fill();
  const tick = Math.floor((rot + 100) / A); if (tick !== wheel.last) { wheel.last = tick; tone(1200, 0.03, 'square', 0.05); }
}
function updateSacUI() {
  const q = gs.sac, box = $('sac');
  box.classList.toggle('hidden', !q || ended || q.phase === 'scene');
  $('sac-wheel').style.display = q && q.phase === 'wheel' ? 'block' : 'none';
  if (!q || q.phase === 'scene') { sacSig = ''; return; }
  const p = { by: q.by, s: q.left }, ch = gs.players.find((x) => x.id === q.chooser), mine = q.chooser === myId;
  if (q.phase === 'vote') { setText('sac-title', t('sacVoteT', p)); setText('sac-sub', t('sacVoteS', p)); }
  else if (q.phase === 'talk') { setText('sac-title', t('sacTalkT')); setText('sac-sub', t('sacTalkS', p)); }
  else if (q.phase === 'wheel') { setText('sac-title', t('sacWheelT')); setText('sac-sub', ''); if (wheel) drawWheel(); }
  else { setText('sac-title', mine ? t('sacChooseMe') : t('sacChooseT', { name: ch ? ch.name : '?' })); setText('sac-sub', t(mine ? 'sacChooseMeS' : 'sacChooseS', p)); }
  const sig = [q.phase, q.yes, q.no, sacMyVote, mine, me.alive, settings.lang].join();
  if (sig === sacSig) return;
  sacSig = sig;
  const btns = $('sac-btns'); btns.innerHTML = '';
  const add = (txt, cls, fn) => { const b = document.createElement('button'); b.textContent = txt; b.className = cls; b.onclick = fn; btns.appendChild(b); return b; };
  if (q.phase === 'vote') {
    const voted = sacMyVote !== null ? sacMyVote : q.voted.includes(myId) ? true : null, can = me.alive && !me.escaped;
    const y = add(`${t('sacYes')} (${IS_TOUCH ? '' : 'O · '}${q.yes})`, 'yes' + (voted === true ? ' on' : ''), () => sacVote(true)), n = add(`${t('sacNoB')} (${IS_TOUCH ? '' : 'N · '}${q.no})`, voted === false ? 'on' : '', () => sacVote(false));
    y.disabled = n.disabled = !can;
  } else if (q.phase === 'choose' && mine) {
    for (const id of q.ids) { const x = gs.players.find((o) => o.id === id); if (!x || id === myId) continue; const b = add(x.name, '', () => { socket.emit('sacChoose', id); }); b.style.borderColor = x.color; b.style.color = x.color; }
  }
}
// La scène : la lumière rouge tombe, et si c'était lui, le monstre sort du corps... puis meurt
function startSacScene(d) {
  endSacScene();
  sc.on = true; sc.t = 0; sc.d = d; sc.said = 0; sc.g = new THREE.Group(); sc.g.position.set(altar.x, 0, altar.z); sc.g.rotation.y = Math.PI / 2;
  sc.worker = makeWorker(d.color); setHat(sc.worker, d.hat); sc.g.add(sc.worker.g);
  if (d.monster) { sc.mon = makeMonster(); sc.mon.g.visible = false; sc.g.add(sc.mon.g); }
  scene.add(sc.g);
  sfx.power(false); toast(t('sacScene', { name: escapeHtml(d.name) }), 2600);
}
function endSacScene() {
  if (!sc.on) return;
  scene.remove(sc.g); sc.on = false; sc.mon = null; sacLight.intensity = 0;
  for (const o of pobjs.values()) o.group.visible = o.alive && !o.escaped;
}
function updateSacScene(dt) {
  if (!sc.on) return false;
  sc.t += dt;
  const T = sc.t, w = sc.worker, own = pobjs.get(sc.d.victim), ease = (a, b) => { const k = Math.max(0, Math.min(1, (T - a) / (b - a))); return k * k * (3 - 2 * k); };
  if (own) own.group.visible = false;
  for (const o of pobjs.values()) if (o !== own && o.group.position.distanceTo(camera.position) < 1.6) o.group.visible = false;
  sacLight.intensity = 140 * ease(0, 0.6);
  let shakeAmt = 0;
  if (sc.d.monster) {
    const m = sc.mon;
    // 1. il tremble, les yeux rouges  2. le monstre sort du corps  3. il hurle, se débat et s'écroule
    const tremble = ease(1, 2.6) * (T < 3 ? 1 : 0);
    w.g.position.x = (Math.random() - 0.5) * 0.12 * tremble; w.arms[0].rotation.z = -tremble * 1.2; w.arms[1].rotation.z = tremble * 1.2;
    setRedEyes(w, T > 1.2);
    if (T > 2.8 && sc.said < 1) { sc.said = 1; sfx.scream(0.5); sfx.reveal(); flashRed(700); toast(t('sacMonster', { name: escapeHtml(sc.d.name) }), 5500); }
    const out = ease(2.8, 3.7), die = ease(5.6, 7.2);
    m.g.visible = T > 2.8;
    m.g.scale.set(out, 0.35 + 0.65 * out, out); m.g.position.set(0, 0.9 * (1 - out), 0.75 * out);
    w.g.rotation.x = -Math.PI / 2 * ease(3, 3.9); w.g.position.y = 0.25 * ease(3, 3.9); w.g.position.z = -0.6 * ease(3, 3.9);
    const pain = T > 3.7 ? 1 - die : 0;
    m.arms[0].rotation.x = -2.6 * pain + Math.sin(T * 17) * 0.4 * pain; m.arms[1].rotation.x = -2.6 * pain + Math.cos(T * 19) * 0.4 * pain;
    m.g.rotation.z = Math.sin(T * 13) * 0.12 * pain + die * 1.5; m.g.position.y += die * 0.25;
    if (T > 5.6 && sc.said < 2) { sc.said = 2; sfx.scream(0.35); tone(110, 2, 'sawtooth', 0.2, 25); }
    if (T > 7.2) { const f = 1 - ease(7.2, 8.7); m.g.scale.setScalar(Math.max(0.001, f)); }
    shakeAmt = 0.05 * out * (1 - die);
  } else {
    // il s'écroule, puis... rien
    const fall = ease(1.6, 2.6);
    w.g.rotation.x = -Math.PI / 2 * fall; w.g.position.y = 0.25 * fall;
    if (T > 2.5 && sc.said < 1) { sc.said = 1; noise(0.3, 0.4, 200); }
    if (T > 5 && sc.said < 2) { sc.said = 2; sfx.lose(); toast(sc.d.victim === myId ? t('sacMine') : t('sacInnocent', { name: escapeHtml(sc.d.name) }), 4500); }
  }
  const a = -0.35 + T * 0.07, r = 4.6;
  camera.position.set(altar.x + Math.cos(a) * r + (Math.random() - 0.5) * shakeAmt, 1.7 + (Math.random() - 0.5) * shakeAmt, altar.z + Math.sin(a) * r);
  camera.lookAt(altar.x, sc.d.monster && T > 2.8 ? 1.5 : 1.1, altar.z);
  return true;
}

// Plan de l'usine (touche M)
function toggleMap() { if (!inGame) return; mapOpen = !mapOpen; $('map-box').classList.toggle('hidden', !mapOpen); }
let mapBg = null;
function drawMap() {
  const cv = $('map-cv'), g = cv.getContext('2d'), k = 12;
  if (!mapBg || mapBg.lang !== settings.lang) {
    mapBg = document.createElement('canvas'); mapBg.width = 600; mapBg.height = 432; mapBg.lang = settings.lang;
    const b = mapBg.getContext('2d');
    for (let j = 0; j < M.H; j++) for (let i = 0; i < M.W; i++) {
      const c = M.GRID[j][i]; if (c === M.WALL) continue;
      b.fillStyle = c === M.PROP ? '#4a4f58' : c === M.DOOR ? '#ff3344' : c === M.EXIT ? '#5dff7e' : '#2c3a4a'; b.fillRect(i * k, j * k, k, k);
    }
    b.fillStyle = '#e8eef5'; b.font = 'bold 12px Arial'; b.textAlign = 'center'; b.textBaseline = 'middle'; b.shadowColor = '#000'; b.shadowBlur = 4;
    for (const r of M.ROOMS) b.fillText(t('room_' + r.id), (r.x + r.w / 2) * k, (r.y + r.h / 2) * k, r.w * k + 30);
  }
  g.clearRect(0, 0, 600, 432); g.drawImage(mapBg, 0, 0);
  const s = k / M.CELL;
  if (gs && !gs.power) { g.font = '18px Arial'; g.textAlign = 'center'; g.fillText('⚡', fuse.x * s, fuse.z * s); }
  g.save(); g.translate(me.x * s, me.z * s); g.rotate(-me.yaw); g.fillStyle = '#ffd60a'; g.beginPath(); g.moveTo(0, -10); g.lineTo(7, 7); g.lineTo(-7, 7); g.fill(); g.restore();
}

// ------------------------------------------------------------ Partie
function enterGame(r, grace) {
  if (inGame) exitGame();
  formReadyAt = performance.now() + (grace || 0); stunnedUntil = 0; blackoutUntil = 0; hauntAt = 0; foundDigits = new Set(); jumpT = 0;
  fuseLamp.material.color.set(0x30ff60);
  role = r; inGame = true; ended = false; firstState = true; myForm = false;
  me.alive = true; me.escaped = false; me.stamina = 100;
  myClues = []; renderClues(); spectIdx = 0;
  lastCatch = 0;
  showScreen(null);
  for (const o of ['clue-popup', 'keypad', 'end']) $(o).classList.add('hidden');
  $('hud').classList.remove('hidden'); $('chat').classList.remove('hidden');
  if (IS_TOUCH) $('touch-ui').classList.remove('hidden');
  document.body.classList.add('ingame');
  $('chat-log').innerHTML = '';
  $('role-badge').className = role;
  setBadge();
  toast(t(role === 'monstre' ? 'introMonster' : 'introWorker'), 6000);
  scene.fog.color.set(0x030303); scene.background.set(0x030303);
  ambient.intensity = 0.55; flashlight.visible = true;
  music.setMode('game');
  updateTouchButtons();
  try { lockMouse(); } catch { /* le joueur cliquera */ }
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
  bodyObjs = []; bodySig = '';
  for (const o of batObjs.values()) scene.remove(o);
  batObjs.clear(); doorOpening = false;
  endSacScene(); $('sac').classList.add('hidden'); document.body.classList.remove('sac');
  jump.g.visible = false; $('map-box').classList.add('hidden'); mapOpen = false;
  doorMesh.position.y = 2.25; doorLamp.material.color.set(0xff0000); exitLight.intensity = 0;
  music.setMode('menu');
  if (document.pointerLockElement) document.exitPointerLock();
}

socket.on('start', (d) => { myId = d.you; enterGame(d.role, d.grace); });

const cur = {}; // dernier état complet : le serveur n'envoie que les changements
socket.on('state', (d) => {
  if (!inGame) return;
  for (const k in d) if (k === 'players') cur.stat = d.players; else if (k !== 'm') cur[k] = d[k];
  const s = { ...cur, players: cur.stat.map((p, i) => ({ ...p, x: d.m[i * 3], z: d.m[i * 3 + 1], ry: d.m[i * 3 + 2] })) };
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
  syncPlayers(s); syncClues(s); syncBodies(s); syncBatteries(s);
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
  // Sur téléphone : le chat reste replié, on montre juste un compteur et une petite ligne
  if (IS_TOUCH && !chatOpen()) {
    unread++;
    $('t-badge').textContent = unread > 9 ? '9+' : unread; $('t-badge').classList.remove('hidden');
    const tk = $('chat-ticker');
    tk.textContent = (msg.ghost ? '👻 ' : '') + msg.name + ' : ' + msg.text;
    tk.style.color = msg.sys ? '#ffd60a' : '#fff';
    tk.classList.add('show');
    clearTimeout(tickerTimer); tickerTimer = setTimeout(() => tk.classList.remove('show'), 4000);
  }
});
let unread = 0, tickerTimer = null;

function updateTouchButtons() {
  const m = role === 'monstre';
  $('t-form').classList.toggle('hidden', !m);
  $('t-sab').classList.toggle('hidden', !m || myForm);
  $('t-catch').classList.toggle('hidden', !m || !myForm);
  $('t-run').classList.toggle('hidden', myForm);
  $('t-flash').classList.toggle('hidden', myForm);
  $('t-form').textContent = t(myForm ? 'tHuman' : 'tMonster');
}
function setBadge() {
  $('role-badge').textContent = role === 'monstre' ? t(myForm ? 'monsterShown' : 'monsterHidden') : t('worker');
}
function setMyLook(on) {
  setTimeout(updateTouchButtons, 0);
  scene.fog.color.set(on ? 0x1a0000 : 0x030303); scene.background.set(on ? 0x1a0000 : 0x030303);
  ambient.intensity = on ? 3.2 : 0.55; flashlight.visible = !on;
  setBadge();
}
socket.on('monsterForm', (d) => {
  const near = Math.hypot(d.x - me.x, d.z - me.z) < 30;
  if (role === 'monstre') {
    myForm = d.on; setMyLook(d.on);
    if (d.quiet) return;
    if (!d.on) { formReadyAt = performance.now() + d.ms; stunnedUntil = 0; }
    if (d.on) { sfx.reveal(); toast(t('youTransformed'), 4000); }
    else { sfx.back(); toast(t('youHuman'), 2500); }
    return;
  }
  if (d.quiet) return;
  if (d.on) { if (near) { sfx.reveal(); flashRed(1200); } toast(t('monsterAppeared'), 3500); }
  else toast(t('monsterGone'), 4000);
});
socket.on('caught', (d) => {
  if (d.id === myId) {
    me.alive = false; sfx.scream(0.5); startJump(); closeKeypad(); closeClue();
    setTimeout(() => { flashRed(900); toast(t(d.final ? 'youCaughtFinal' : 'youCaught'), 6000); }, 1100);
    if (document.pointerLockElement) document.exitPointerLock();
  } else {
    const d2 = Math.hypot(d.x - me.x, d.z - me.z);
    if (d2 < 25) sfx.scream(0.25 * (1 - d2 / 25) + 0.03);
    if (role === 'monstre') { lastCatch = performance.now(); toast(t('youCaughtX', { name: escapeHtml(d.name) }), 2500); }
    else toast(t(d.final ? 'xCaughtFinal' : 'xCaught', { name: escapeHtml(d.name) }), 2500);
  }
});
socket.on('escaped', (d) => { if (d.id === myId) { me.escaped = true; sfx.win(); toast(t('youEscaped'), 5000); } });
socket.on('door', (d) => {
  sfx.door();
  toast(t('doorOpen2'), 4000);
  doorOpening = true; doorLamp.material.color.set(0x00ff40); exitLight.intensity = 30;
  closeKeypad();
});
socket.on('doorSoon', (d) => {
  sfx.siren(); closeKeypad(); doorLamp.material.color.set(0xffaa00);
  toast(t('doorSoon', { name: escapeHtml(d.by) }), 5000);
  if (role === 'monstre') formReadyAt = 0;
});
socket.on('wrongCode', (d) => {
  if (Math.hypot(me.x - M.KEYPAD_POS.x, me.z - M.KEYPAD_POS.z) < 30) sfx.wrong();
  toast(t('wrongCodeBy', { name: escapeHtml(d.by) }), 2500);
});
socket.on('end', (d) => {
  ended = true; endSacScene(); $('sac').classList.add('hidden'); document.body.classList.remove('sac');
  closeKeypad(); closeClue();
  if (document.pointerLockElement) document.exitPointerLock();
  $('map-box').classList.add('hidden'); mapOpen = false;
  const iWon = (d.winner === 'monstre') === (role === 'monstre');
  iWon ? sfx.win() : sfx.lose();
  $('end-title').textContent = t(d.sacrificed ? 'endSac' : d.winner === 'ouvriers' ? 'winWorkers' : 'winMonster');
  $('end-text').innerHTML = t('endMonster', { name: escapeHtml(d.monsterName), code: d.code }) + '<br>'
    + (d.sacrificed ? '' : d.escaped.length ? t('endEscaped', { list: d.escaped.map(escapeHtml).join(', ') }) : t('endNobody'))
    + '<br><br>' + t(iWon ? 'endWin' : 'endLose');
  $('end-awards').innerHTML = (d.awards || []).map((a) => t(a.award, { name: escapeHtml(a.name), n: a.n })).join('<br>');
  const mine = (d.players || []).find((p) => p.id === myId);
  if (mine) {
    const before = levelOf(progress.xp);
    progress.xp += mine.xp; store.set('usine-progress', JSON.stringify(progress));
    const after = levelOf(progress.xp);
    $('end-xp').innerHTML = t('xpWon', { n: mine.xp }) + ' · ' + (after > before ? t('levelUp', { n: after }) + (M.HATS.some(([, l]) => l > before && l <= after) ? '<br>' + t('newHat') : '') : t('level', { n: after }));
    renderLocker();
  }
  $('end-wait').textContent = t('waitAdmin2');
  const admin = lobby && lobby.adminId === myId;
  $('btn-again').classList.toggle('hidden', !admin);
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
  if (!myClues.length) { ul.innerHTML = `<li class="dim">${t('noClues')}</li>`; return; }
  for (const c of myClues.slice().sort((a, b) => a.digitIndex - b.digitIndex)) {
    const li = document.createElement('li'); li.textContent = c.text; ul.appendChild(li);
  }
}
function showClue(r) {
  sfx.clue(); foundDigits.add(r.digitIndex);
  $('clue-text').textContent = r.text;
  $('clue-popup').classList.remove('hidden');
  if (document.pointerLockElement) document.exitPointerLock();
  if (!myClues.some((c) => c.text === r.text)) { myClues.push(r); renderClues(); }
}
function closeClue() { $('clue-popup').classList.add('hidden'); }
$('clue-close').onclick = () => { closeClue(); relock(); };
function relock() { if (inGame && me.alive && !me.escaped && !overlayOpen()) try { lockMouse(); } catch { /* */ } }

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
  sfx.key(kpEntry.length);
  $('kp-screen').classList.remove('bad');
  $('kp-screen').textContent = kpEntry.padEnd(4, '_');
}
function kpSubmit() {
  if (kpEntry.length !== 4) return;
  socket.emit('code', kpEntry, (r) => {
    if (r && r.ok) return;
    $('kp-screen').classList.add('bad');
    $('kp-screen').textContent = t(r && r.locked ? 'kpLocked' : 'kpWrong');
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
function lockMouse() { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); }
canvas.addEventListener('click', () => {
  if (!inGame) return;
  if (!me.alive || me.escaped) { spectIdx++; return; }
  if (!overlayOpen() && !chatOpen()) try { lockMouse(); } catch { /* */ }
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  const k = 0.0022 * settings.sens;
  me.yaw -= e.movementX * k;
  me.pitch = Math.max(-1.3, Math.min(1.3, me.pitch - e.movementY * k * (settings.invert ? -1 : 1)));
});
const chatInput = $('chat-input');
function openChat() {
  const pub = lobby && lobby.pub;
  $('chat').classList.toggle('pub', !!pub);
  if (pub) quickMenu();
  $('chat').classList.add('open'); chatInput.value = '';
  unread = 0; $('t-badge').classList.add('hidden'); $('chat-ticker').classList.remove('show');
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  if (document.pointerLockElement) document.exitPointerLock();
  if (!pub) setTimeout(() => chatInput.focus(), 0);
}
// Phrases rapides des parties publiques
function quickMenu() {
  const box = $('quick'); box.innerHTML = '';
  const btn = (txt, fn, cls = '') => { const b = document.createElement('button'); b.textContent = txt; b.className = cls; b.onclick = fn; box.appendChild(b); };
  const say = (q) => { socket.emit('quick', q); closeChat(); relock(); };
  const title = (k) => { box.innerHTML = ''; const p = document.createElement('p'); p.textContent = t(k); box.appendChild(p); };
  const who = (k) => { title('qPickP'); for (const p of (gs ? gs.players : [])) if (p.id !== myId && !p.monster && !p.escaped) btn(p.name, () => say({ k, target: p.id })); btn(t('back'), quickMenu, 'bk'); };
  btn(t('qbDigit'), () => { title('qPickN'); for (let n = 1; n <= 4; n++) btn(String(n), () => { title('qPickD'); for (let d = 0; d <= 9; d++) btn(String(d), () => say({ k: 'qDigit', n, d }), 'sm'); btn(t('back'), quickMenu, 'bk'); }, 'sm'); btn(t('back'), quickMenu, 'bk'); });
  btn(t('qbSus'), () => who('qSus')); btn(t('qbSafe'), () => who('qSafe'));
  const r = M.roomAt(me.x, me.z), p = { room: r ? t('room_' + r.id) : t('corridor') };
  for (const k of M.QUICK.slice(3)) btn(t(k, p), () => say({ k }));
}
function closeChat() { $('chat').classList.remove('open'); chatInput.blur(); }
$('chat-close').onclick = () => closeChat();
chatInput.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const t = chatInput.value.trim();
    if (t) socket.emit('chat', t);
    closeChat(); relock();
  } else if (e.key === 'Escape') { closeChat(); relock(); }
});

document.addEventListener('keydown', (e) => {
  if (document.activeElement === chatInput) return;
  if (e.key === 'Escape') {
    if (!$('settings').classList.contains('hidden')) { closeSettings(); return; }
    if (!$('howto').classList.contains('hidden')) { $('howto').classList.add('hidden'); return; }
    if (inGame && !overlayOpen() && !chatOpen() && !ended) { openSettings(); return; }
  }
  if (!inGame || !$('settings').classList.contains('hidden')) return;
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
  if (chatOpen()) { if (e.key === 'Escape' || e.key === 'Enter') { closeChat(); relock(); } return; }
  if (e.key === 'Enter') { if (!ended) openChat(); return; }
  if (e.repeat) return;
  keys[e.code] = true;
  if (e.code === 'KeyM') { toggleMap(); return; }
  if (!me.alive || me.escaped) { if (e.code === 'Space') spectIdx++; if (e.code === 'KeyE') hauntKey(); return; }
  if (e.code === 'KeyV') { proposeSac(); return; }
  if (gs && gs.sac && gs.sac.phase === 'vote' && (e.code === 'KeyO' || e.code === 'KeyY')) { sacVote(true); return; }
  if (gs && gs.sac && gs.sac.phase === 'vote' && e.code === 'KeyN') { sacVote(false); return; }
  if (sacFrozen()) return;
  if (e.code === 'KeyE') interact();
  if (e.code === 'KeyF') { if (role === 'monstre' && myForm) tryCatchKey(); else useFlashKey(); }
  if (e.code === 'KeyG') trySabotage();
  if (e.code === 'Space') e.preventDefault();
});
document.addEventListener('keyup', (e) => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

function interact() {
  const tg = target;
  if (!tg) return;
  if (tg.kind === 'clue') {
    if (tg.hold) return; // il faut maintenir E
    socket.emit('readClue', tg.id, (r) => {
      if (!r) return;
      if (r.needsRepair) toast(t('machineBroken'), 2500);
      else if (r.text) showClue(r);
    });
  } else if (tg.kind === 'keypad') openKeypad();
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
    const dark = inGame && ((gs && !gs.power) || (now < blackoutUntil && Math.random() < 0.8));
    const on = !dark && (l.off <= 0 || Math.random() < 0.3);
    if (l.L) l.L.intensity = on ? l.base : dark ? 0 : l.base * 0.08;
    l.bulb.visible = on; l.halo.visible = on;
  }
  // poussière autour de la caméra
  if (dust.points) {
    const a = dust.points.geometry.attributes.position, cx = camera.position.x, cz = camera.position.z;
    dust.points.position.set(0, 0, 0);
    for (let k = 0; k < a.count; k++) {
      let x = a.array[k * 3], y = a.array[k * 3 + 1], z = a.array[k * 3 + 2];
      y -= dt * 0.08; x += Math.sin(clock.elapsedTime * 0.3 + k) * dt * 0.05;
      if (y < 0) y += WALL_H;
      if (x - cx > 15) x -= 30; else if (cx - x > 15) x += 30;
      if (z - cz > 15) z -= 30; else if (cz - z > 15) z += 30;
      a.array[k * 3] = x; a.array[k * 3 + 1] = y; a.array[k * 3 + 2] = z;
    }
    a.needsUpdate = true;
  }
  burst.intensity = Math.max(0, burst.intensity - dt * 260);
  if (!inGame || !gs) return;
  if (doorOpening && doorMesh.position.y < 6.6) doorMesh.position.y += dt * 1.5;

  const playing = me.alive && !me.escaped;
  const canMove = playing && !sacFrozen() && now > stunnedUntil && !overlayOpen() && !chatOpen() && !ended;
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
  if (playing && !sacFrozen() && now - lastSend > 66) {
    lastSend = now;
    socket.emit('pos', { x: me.x, z: me.z, ry: me.yaw + Math.PI });
  }

  // Caméra
  if (updateSacScene(raw)) { $('prompt').style.display = 'none'; } else if (updateJump(raw)) { $('prompt').style.display = 'none'; } else if (playing) {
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
        $('prompt').textContent = t('watching', { name: p.name || '???', how: t(IS_TOUCH ? 'tapScreen' : 'click') });
      }
    }
  }

  // Autres joueurs : glisse vers la position reçue + marche
  for (const o of pobjs.values()) {
    const gp = o.group.position;
    const ox = gp.x, oz = gp.z;
    gp.x += (o.tx - gp.x) * Math.min(1, dt * 10);
    gp.z += (o.tz - gp.z) * Math.min(1, dt * 10);
    if (o.isMonster && gs.stun) { o.group.rotation.y += Math.sin(now / 40) * 0.2; continue; }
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
        target = { kind: 'clue', id, hold: needsRepair ? 4 : 0, done: () => socket.emit('repair', id, (r) => { if (r && r.text) showClue(r); }) };
        prompt = t(needsRepair ? 'pRepair' : 'pExamine');
        if (role === 'monstre') prompt += ` · <b>G</b> : ${t(o.type === 'machine' && o.repaired ? 'pBreak' : 'pHide')}`;
      }
    }
    if (!gs.power && Math.hypot(fuse.x - me.x, fuse.z - me.z) < 3 && !myForm) { target = { kind: 'fuse', hold: 3, done: () => socket.emit('fuse') }; prompt = t('pFuse'); }
    if (!myForm) for (const b of gs.bodies) if (b.left > 0 && Math.hypot(b.x - me.x, b.z - me.z) < 2.6) {
      target = { kind: 'body', id: b.id, hold: 4, done: () => socket.emit('revive', b.id) }; prompt = t('pRevive', { name: escapeHtml(b.name), s: b.left });
    }
    if (!target && Math.hypot(M.KEYPAD_POS.x - me.x, M.KEYPAD_POS.z - me.z) < 3 && !gs.doorOpen && gs.doorIn === null && role !== 'monstre') {
      target = { kind: 'keypad' }; prompt = t('pKeypad');
    }
    if (role === 'monstre') {
      const v = nearestVictim();
      const cd = catchCooldown();
      if (v) prompt = (prompt ? prompt + '<br>' : '') + (cd > 0 ? t('pCatchWait', { name: escapeHtml(v.name), s: Math.ceil(cd / 1000) }) : t('pCatch', { name: escapeHtml(v.name) }));
      const wait = Math.ceil((formReadyAt - now) / 1000);
      $('cooldown').textContent = myForm ? t('formOn') + ' · ' + (cd > 0 ? t('cdWait', { s: Math.ceil(cd / 1000) }) : t('cdReady')) : wait > 0 ? t('formWait', { s: wait }) : t('formReady');
      // maintenir T pour se transformer / redevenir humain
      if (keys.KeyT && canMove) {
        transformT += Math.min(raw, 0.25);
        $('progress').style.display = 'block'; $('progress-bar').style.width = Math.min(100, transformT / 1.2 * 100) + '%';
        $('progress-bar').style.background = '#e01e3c';
        if (transformT > 1.2) { transformT = 0; keys.KeyT = false; socket.emit('transform', (r) => { if (r && r.error) toast(r.error, 2000); }); }
      } else transformT = 0;
    }
  }
  // Maintenir E : réparer, sauver un ami, remettre le courant
  if (target && target.hold && keys.KeyE && canMove) {
    if (Math.floor(repairT * 4) !== Math.floor((repairT + raw) * 4)) sfx.stitch();
    repairT += Math.min(raw, 0.25);
    $('progress').style.display = 'block'; $('progress-bar').style.background = '#52b788';
    $('progress-bar').style.width = Math.min(100, repairT / target.hold * 100) + '%';
    if (repairT >= target.hold) { repairT = 0; keys.KeyE = false; target.done(); }
  } else { repairT = 0; if (!transformT) $('progress').style.display = 'none'; }
  updateObjective(playing, now); updateSacUI();
  setText('sac-hud', t(gs.sacUsed ? 'sacHudUsed' : 'sacHud')); $('sac-hud').style.opacity = gs.sacUsed ? 0.5 : 1; $('t-sac').classList.toggle('empty', gs.sacUsed);
  if (mapOpen) drawMap();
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
  // musique de poursuite
  let chase = 0;
  if (gs.monsterForm && !ended) {
    if (role === 'monstre') chase = 0.55;
    else if (playing) { const o = pobjs.get('monstre'); if (o) chase = Math.max(0.15, 1 - Math.hypot(o.group.position.x - me.x, o.group.position.z - me.z) / 30); }
    else chase = 0.15;
  }
  if (gs.doorIn !== null && !ended) chase = Math.max(chase, 0.5);
  music.setChase(chase);
  const r = M.roomAt(me.x, me.z);
  $('room-name').textContent = playing ? '📍 ' + (r ? t('room_' + r.id) : t('corridor')) : '';
}

function setText(id, v) { const e = $(id); if (e.textContent !== v) e.textContent = v; }
function updateObjective(playing, now) {
  const body = gs.bodies.find((b) => b.id === myId);
  let key = 'obFind', digits = '';
  if (!me.alive) key = body && body.left > 0 ? 'obDoll' : 'obGhost';
  else if (gs.doorIn !== null) key = 'obWait';
  else if (role === 'monstre') key = 'obMonster';
  else if (gs.doorOpen) key = 'obRun';
  else { key = foundDigits.size === 4 ? 'obDoor' : !gs.power ? 'obFuse' : gs.clues.length < 4 ? 'obFind2' : 'obFind'; digits = [0, 1, 2, 3].map((k) => (foundDigits.has(k) ? '✔' : '·')).join(' '); }
  setText('ob-text', t(key, { s: gs.doorIn !== null && me.alive ? gs.doorIn : body ? body.left : 0 })); setText('ob-digits', digits);
  const ch = myCharges();
  setText('charges', '📸 ' + (ch ? '🔋'.repeat(ch) : '—')); setText('t-flash-n', String(ch)); $('t-flash').classList.toggle('empty', !ch);
  $('charges').style.display = playing && !myForm ? '' : 'none';
  if (!me.alive && !ended && jumpT <= 0) {
    const w = Math.ceil((hauntAt - now) / 1000);
    setText('cooldown', w > 0 ? t('pHauntWait', { s: w }) : t('pHaunt').replace(/<[^>]+>/g, ''));
  } else if (role !== 'monstre') setText('cooldown', '');
}

function loop() {
  if (window.__freeze) { renderer.render(scene, camera); requestAnimationFrame(loop); return; }
  const raw = clock.getDelta();
  update(Math.min(0.05, raw), raw);
  updateMenuScene(raw);
  $('paused').classList.toggle('hidden', !(inGame && !IS_TOUCH && me.alive && !me.escaped && !ended && !sacFrozen() && !document.pointerLockElement && !overlayOpen() && !chatOpen()));
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
const menuW = makeWorker('#e63946'); setHat(menuW, progress.hat);
// ------------------------------------------------------------ Décor du menu : un ouvrier... qui n'en est pas un
const menuFig = new THREE.Group();
const menuWorker = menuW, menuMonster = makeMonster();
menuFig.add(menuWorker.g, menuMonster.g); menuMonster.g.visible = false;
menuFig.position.set(66.3, 0, 56.4); menuFig.rotation.y = -1.75;
scene.add(menuFig);
const menuLight = new THREE.PointLight(0xffb070, 14, 9, 1); menuLight.position.set(64.6, 3.0, 56.2); scene.add(menuLight);
let glitchAt = 4, glitchEnd = 0;
function updateMenuScene(dt) {
  if (updateIntro(dt)) return;
  menuFig.visible = !inGame;
  menuLight.visible = !inGame;
  if (inGame) return;
  const tm = clock.elapsedTime;
  camera.position.set(61.6 + Math.sin(tm * 0.08) * 0.5, 1.6 + Math.sin(tm * 0.5) * 0.03, 55.2 + Math.cos(tm * 0.11) * 0.3);
  camera.lookAt(66.5, 1.35, 54.6);
  // de temps en temps, l'ouvrier « bugue » et on voit le monstre une fraction de seconde
  if (tm > glitchAt) { glitchEnd = tm + 0.18 + Math.random() * 0.35; glitchAt = tm + 5 + Math.random() * 6; if (ac && music.mode === 'menu') noise(0.25, 0.08, 300, 'bandpass'); }
  const g = tm < glitchEnd;
  menuWorker.g.visible = !g; menuMonster.g.visible = g;
  menuLight.intensity = g ? 30 : 14 * (Math.random() < 0.03 ? 0.2 : 1);
  menuLight.color.set(g ? 0xff2020 : 0xffb070);
  const sw = Math.sin(tm * 1.3) * 0.05;
  menuWorker.arms[0].rotation.x = sw; menuWorker.arms[1].rotation.x = -sw;
}

// ------------------------------------------------------------ L'intro « Isaac Studio »
// 1. les haricots courent  2. la caméra recule : c'était une télé dans l'usine  3. le monstre surgit  4. le logo
const intro = { on: false, t: 0, step: 0, sc: null, cam: null, rt: null, g: null, beans: [], decor: [], run: [], mon: null, nextStep: 0 };
const INTRO_TV = { x: 51.2, y: 1.55, z: 54 };
function makeBeanMan(color) {
  const g = new THREE.Group(), mat = new THREE.MeshLambertMaterial({ color });
  const add = (geo, m, x, y, z, p = g) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); p.add(o); return o; };
  add(new THREE.CapsuleGeometry(0.42, 0.62, 6, 18), mat, 0, 1.0, 0);
  const face = add(new THREE.SphereGeometry(0.3, 18, 12), new THREE.MeshLambertMaterial({ color: 0xffffff }), 0, 1.3, 0.24); face.scale.set(1, 0.72, 0.75);
  for (const s of [-1, 1]) add(new THREE.CapsuleGeometry(0.035, 0.1, 4, 8), new THREE.MeshBasicMaterial({ color: 0x1d1646 }), s * 0.11, 1.32, 0.455);
  const L = [];
  for (const s of [-1, 1]) for (const leg of [0, 1]) {
    const p = new THREE.Group(); p.position.set(s * (leg ? 0.19 : 0.42), leg ? 0.5 : 1.08, 0); g.add(p);
    add(new THREE.CapsuleGeometry(leg ? 0.12 : 0.09, leg ? 0.24 : 0.3, 4, 10), mat, 0, leg ? -0.22 : -0.2, 0, p); L.push({ p, s, leg });
  }
  return { g, L };
}
function buildIntro() {
  // --- le petit monde des haricots, filmé pour la télé
  const S = new THREE.Scene(); S.background = new THREE.Color(0x8adbff); S.fog = new THREE.Fog(0x8adbff, 18, 46);
  S.add(new THREE.HemisphereLight(0xffffff, 0xffa6d0, 2.6)); const sun = new THREE.DirectionalLight(0xfff2cc, 2.2); sun.position.set(4, 9, 7); S.add(sun);
  const stripe = canvasTex(128, (g, s) => { g.fillStyle = '#ff4f9a'; g.fillRect(0, 0, s, s); g.fillStyle = '#ff75b1'; g.fillRect(0, 0, s, s / 2); }, 1, 26);
  const track = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.5, 64), new THREE.MeshLambertMaterial({ map: stripe })); track.position.set(0, -0.25, -18); S.add(track);
  for (const s of [-1, 1]) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 64, 12), new THREE.MeshLambertMaterial({ color: 0xffd02e })); b.rotation.x = Math.PI / 2; b.position.set(s * 4.25, 0.1, -18); S.add(b); }
  const cols = [0xffc93a, 0x1fc8b6, 0x7a5cff, 0xff5a5a, 0x5ad15a, 0xff8a3c, 0x4aa8ff, 0xffffff, 0xff7ac0];
  intro.beans = cols.map((c, i) => { const b = makeBeanMan(c); b.x = i === 0 ? 0 : ((i * 37) % 7 - 3) * 1.05; b.z = i === 0 ? 0.6 : -1 - i * 0.75; b.ph = i * 1.7; S.add(b.g); return b; });
  intro.decor = [];
  for (let k = 0; k < 4; k++) { // arches et barres qui tournent
    const g = new THREE.Group(), m = new THREE.MeshLambertMaterial({ color: k % 2 ? 0x1fc8b6 : 0x7a5cff });
    const arch = new THREE.Mesh(new THREE.TorusGeometry(4.4, 0.38, 12, 30, Math.PI), m); g.add(arch);
    const bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 2.6, 6, 12), new THREE.MeshLambertMaterial({ color: 0xffd02e })); bar.position.set(k % 2 ? 2.6 : -2.6, 2.6, 0); g.add(bar);
    g.position.z = -6 - k * 11; g.bar = bar; S.add(g); intro.decor.push(g);
  }
  for (let k = 0; k < 9; k++) { const c = new THREE.Mesh(new THREE.SphereGeometry(1 + (k % 3) * 0.5, 14, 10), new THREE.MeshLambertMaterial({ color: 0xffffff })); c.scale.y = 0.6; c.position.set((k % 2 ? 1 : -1) * (7 + (k * 13) % 6), 2 + (k * 7) % 5, -6 - k * 3.6); S.add(c); }
  intro.sc = S; intro.stripe = stripe; intro.cam = new THREE.PerspectiveCamera(46, 16 / 9, 0.1, 80);
  intro.rt = new THREE.WebGLRenderTarget(IS_TOUCH ? 960 : 1280, IS_TOUCH ? 540 : 720, { samples: IS_TOUCH ? 0 : 4 });
  // --- la vieille télé dans l'usine
  const T = new THREE.Group(); T.position.set(INTRO_TV.x, 0, INTRO_TV.z); T.rotation.y = Math.PI / 2; scene.add(T); intro.g = T;
  part(G.box, mats.crate, 0, 0.45, -0.35, 1.5, 0.9, 1.0, T);
  part(G.box, mats.wood, 0, INTRO_TV.y, -0.36, 1.98, 1.24, 0.7, T);
  part(G.box, mats.rubber, 0, INTRO_TV.y, -0.012, 1.72, 1.02, 0.02, T);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), new THREE.MeshBasicMaterial({ map: intro.rt.texture, toneMapped: false, fog: false })); scr.position.set(0, INTRO_TV.y, 0.005); T.add(scr);
  for (const s of [-1, 1]) { const a = part(G.cyl, mats.metal, s * 0.28, INTRO_TV.y + 0.95, -0.36, 0.014, 0.75, 0.014, T); a.rotation.z = -s * 0.5; }
  const glow = new THREE.PointLight(0x9ad8ff, 10, 9, 1); glow.position.set(0, INTRO_TV.y, 0.9); T.add(glow); intro.glow = glow;
  intro.run = [['#ffd60a', 'party', -1.25, 0], ['#4895ef', 'helmet', 1.45, 0.45], ['#52b788', 'bunny', -0.35, 0.95]].map(([c, h, z, d]) => { const w = makeWorker(c); setHat(w, h); w.g.visible = false; scene.add(w.g); return { w, z, d }; });
  intro.mon = makeMonster(); intro.mon.g.visible = false; scene.add(intro.mon.g);
  intro.red = new THREE.PointLight(0xff2020, 0, 9, 1); scene.add(intro.red);
}
function startIntro() {
  buildIntro(); intro.on = true; intro.t = 0; intro.step = 0;
  if (ac) master.gain.setValueAtTime(settings.master / 100 * 3.2, ac.currentTime); // l'intro est plus forte
  $('intro').className = 'film'; camera.fov = 50; camera.updateProjectionMatrix();
}
function endIntro() {
  if (!intro.on) return;
  intro.on = false;
  $('intro').classList.add('out'); setTimeout(() => $('intro').remove(), 700);
  document.body.classList.remove('introing');
  scene.remove(intro.g, intro.mon.g, intro.red, ...intro.run.map((r) => r.w.g)); intro.rt.dispose();
  camera.fov = settings.fov; camera.updateProjectionMatrix(); applyAudioSettings(); music.setMode('menu');
}
const INTRO_TUNE = [0, 4, 7, 12, 7, 4, 9, 12, 5, 9, 12, 16];
function updateIntro(dt) {
  if (!intro.on) return false;
  intro.t += dt;
  const T = intro.t, ease = (a, b) => { const k = Math.max(0, Math.min(1, (T - a) / (b - a))); return k * k * (3 - 2 * k); };
  menuFig.visible = false; menuLight.visible = false;
  if (T < 9.2) {
    // les haricots
    intro.stripe.offset.y = (T * 2.9) % 1;
    for (const b of intro.beans) {
      const p = T * 13 + b.ph, sw = Math.sin(p);
      b.g.position.set(b.x + Math.sin(T * 1.3 + b.ph) * 0.35, Math.abs(Math.cos(p)) * 0.17, b.z + Math.sin(T * 0.9 + b.ph * 2) * 0.5);
      b.g.rotation.set(0.14, 0, sw * 0.09);
      for (const l of b.L) { l.p.rotation.x = (l.leg ? 1.05 : -0.95) * sw * l.s; l.p.rotation.z = l.leg ? 0 : l.s * 0.45; }
    }
    // l'arrière-plan défile (elles arrivent de devant nous et partent derrière les haricots)
    for (const g of intro.decor) { g.position.z -= dt * 7.2; if (g.position.z < -40) g.position.z += 44; g.bar.rotation.z += dt * 3; }
    const c = intro.cam; c.position.set(Math.sin(T * 0.7) * 1.5, 1.9 + Math.sin(T * 0.5) * 0.25, 5.6 - ease(0, 2.6) * 0.9); c.lookAt(0, 1.05, -2);
    // la caméra recule hors de la télé
    const tan = Math.tan(THREE.MathUtils.degToRad(25)), full = Math.min(0.45 / tan, 0.8 / (tan * camera.aspect)) * 0.97, back = ease(2.7, 5.2);
    const x = INTRO_TV.x + full + back * 7.6, shake = ease(6.2, 7.6) * 0.05;
    camera.position.set(x + (Math.random() - 0.5) * shake, INTRO_TV.y + back * 0.25 + (Math.random() - 0.5) * shake, INTRO_TV.z + Math.sin(back * 1.6) * 0.9);
    camera.lookAt(INTRO_TV.x, INTRO_TV.y - back * 0.05, INTRO_TV.z);
    intro.glow.intensity = 10 * (Math.random() < 0.05 ? 0.4 : 1);
    // les ouvriers s'enfuient vers nous
    for (const r of intro.run) {
      const k = (T - 4.5 - r.d) / 1.9, w = r.w; w.g.visible = k > 0 && k < 1;
      if (!w.g.visible) continue;
      w.g.position.set(INTRO_TV.x - 4 + k * 13, 0, INTRO_TV.z + r.z * (1 + k * 0.5)); w.g.rotation.y = Math.PI / 2;
      const s = Math.sin(T * 15 + r.z); w.legs[0].rotation.x = s; w.legs[1].rotation.x = -s; w.arms[0].rotation.x = -2.6 + s * 0.3; w.arms[1].rotation.x = -2.6 - s * 0.3;
    }
    // le monstre sort du noir... puis saute sur la caméra
    const m = intro.mon; m.g.visible = T > 5.9;
    if (m.g.visible) {
      const walk = ease(5.9, 7.4), leap = ease(7.45, 7.85), mx = INTRO_TV.x - 4 + walk * 6.6 + leap * (x - INTRO_TV.x - 3.6), s = Math.sin(T * 9);
      m.g.position.set(mx, -leap * 0.95, INTRO_TV.z + 1.6 * (1 - leap) + (camera.position.z - INTRO_TV.z) * leap); m.g.rotation.y = Math.PI / 2;
      m.legs[0].rotation.x = s * 0.6; m.legs[1].rotation.x = -s * 0.6; m.arms[0].rotation.x = -0.5 - leap * 1.4 + s * 0.2; m.arms[1].rotation.x = -0.5 - leap * 1.4 - s * 0.2;
      intro.red.position.set(mx + 1.3, 2.4, m.g.position.z); intro.red.intensity = 7;
    }
    // sons (si le navigateur les autorise)
    if (T < 4.6 && T > intro.nextStep) { const n = Math.round(intro.nextStep / 0.17); if (ac) { tone(523 * Math.pow(2, INTRO_TUNE[n % 12] / 12), 0.16, 'triangle', 0.13 * (1 - back * 0.7)); if (n % 2 === 0) noise(0.04, 0.05, 3000, 'highpass'); } intro.nextStep += 0.17; }
    if (T > 4.5 && intro.step < 1) { intro.step = 1; sfx.power(false); }
    if (T > 5.9 && intro.step < 2) { intro.step = 2; sfx.reveal(); }
    if (T > 7.45 && intro.step < 3) { intro.step = 3; sfx.scream(0.5); }
    if (T > 8.05 && intro.step < 4) { intro.step = 4; $('intro').classList.add('black'); }
    if (T > 8.6 && intro.step < 5) { intro.step = 5; $('intro').classList.add('studio'); if (ac) [523, 659, 784, 1046].forEach((f, k) => tone(f, 0.5, 'triangle', 0.14, null, 0.25 + k * 0.11)); }
    if (T < 8.1) { renderer.setRenderTarget(intro.rt); renderer.render(intro.sc, intro.cam); renderer.setRenderTarget(null); }
  }
  if (T > 10.2 && intro.step < 6) { intro.step = 6; $('intro').classList.add('scare'); if (ac) { tone(90, 0.7, 'sawtooth', 0.2, 45); noise(0.4, 0.2, 700, 'bandpass'); } }
  if (T > 12.2) endIntro();
  return true;
}
// Les navigateurs interdisent le son avant un premier clic : on demande donc un clic pour lancer l'intro
(function bootIntro() {
  let st = 'attente';
  const go = () => {
    if (st === 'attente') { st = 'film'; music.setMode('off'); initAudio(); startIntro(); setTimeout(() => { if (st === 'film') st = 'passable'; }, 400); }
    else if (st === 'passable') endIntro();
  };
  $('intro').addEventListener('pointerup', go);
  window.addEventListener('keydown', (e) => { if (!document.body.classList.contains('introing')) return; e.stopImmediatePropagation(); if (!e.repeat) go(); }, true);
})();

// ------------------------------------------------------------ Appliquer les paramètres
function applySettings(k = 'all') {
  const all = k === 'all';
  if ((all || k === 'fov') && !intro.on) { camera.fov = settings.fov; camera.updateProjectionMatrix(); }
  if (all || k === 'quality') {
    const q = settings.quality, dpr = window.devicePixelRatio || 1;
    renderer.setPixelRatio(q === 'low' ? Math.min(dpr, 1) * 0.7 : q === 'med' ? Math.min(dpr, 1) : Math.min(dpr, 1.5));
    renderer.setSize(window.innerWidth, window.innerHeight);
    const sh = q === 'high';
    if (renderer.shadowMap.enabled !== sh) {
      renderer.shadowMap.enabled = sh; flashlight.castShadow = sh;
      scene.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.needsUpdate = true; }); });
    }
    if (dust.points) dust.points.visible = q !== 'low';
  }
  if (all || k === 'grain') $('fx-grain').style.display = settings.grain ? '' : 'none';
  if (all || ['master', 'music', 'sfx'].includes(k)) applyAudioSettings();
  if (all || k === 'lang') applyLang();
}
applySettings('all');
loop();

// ------------------------------------------------------------ Commandes tactiles (téléphone / tablette)
const joy = { active: false, id: null, cx: 0, cy: 0, x: 0, y: 0 };
let lookTouch = null;
(function setupTouch() {
  const zone = $('t-joy'), knob = $('t-knob');
  if (!zone || !knob) return;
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
      const k = 0.006 * settings.sens;
      me.yaw -= (t.clientX - lookTouch.x) * k;
      me.pitch = Math.max(-1.3, Math.min(1.3, me.pitch - (t.clientY - lookTouch.y) * k * (settings.invert ? -1 : 1)));
      lookTouch.x = t.clientX; lookTouch.y = t.clientY;
    }
  }, { passive: false });
  canvas.addEventListener('touchend', () => { lookTouch = null; });

  // Boutons : on « appuie » sur la touche du clavier correspondante
  const hold = (id, code, onPress) => {
    const b = $(id);
    if (!b) return;
    b.addEventListener('touchstart', (e) => {
      e.preventDefault(); e.stopPropagation(); initAudio();
      if (code) keys[code] = true;
      b.classList.add('down');
      if (id === 't-act' && inGame && !me.alive) { hauntKey(); return; }
      if (onPress && inGame && (id === 't-chat' || id === 't-map' || (me.alive && !me.escaped))) onPress();
    }, { passive: false });
    const up = (e) => { e.preventDefault(); if (code) keys[code] = false; b.classList.remove('down'); };
    b.addEventListener('touchend', up); b.addEventListener('touchcancel', up);
  };
  hold('t-act', 'KeyE', () => interact());
  hold('t-run', 'ShiftLeft');
  hold('t-form', 'KeyT');
  hold('t-catch', null, () => tryCatchKey());
  hold('t-sab', null, () => trySabotage());
  hold('t-flash', null, () => useFlashKey());
  hold('t-sac', null, () => proposeSac());
  hold('t-map', null, () => toggleMap());
  hold('t-chat', null, () => { if (!ended) openChat(); });
})();

// pour les tests
window.__usine = { me, get gs() { return gs; }, scene, camera, renderer, pobjs, clueObjs, startSacScene, updateSacScene, makeMonster, setHat, setRedEyes, intro, updateIntro };
showScreen('screen-home');
window.__usineLoaded = true;
