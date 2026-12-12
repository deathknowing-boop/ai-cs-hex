// CS 模式 3v3 模拟核心：确定性、无头，Node 和浏览器共用（真人对战也跑这一份）。
// 子弹是 3D 射线，按部位结算（头 ×4、腿 ×0.75），跑打不准、急停、连发后坐力、被打减速。
// 两队同一 tick 下指令，伤害在 tick 末统一结算（会互换）。
import { RULES, WEAPONS, CHARS, HITBOX, KNIFE, NADE, MOVE, ECON, BOMB } from './config.mjs';
const BSTATE = { carried: 0, dropped: 1, planted: 2, defused: 3, exploded: 4 };
import * as M from './map.mjs';
import { AUGS, pickRounds, modsOf, dealOffer, botPick, augKeys, botReroll, REROLLS } from './hex.mjs';
import { STYLE } from './config.mjs';
const NOMODS = modsOf([]);

export function makeRng(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return r;
}
const gauss = (rng) => { const a = Math.max(1e-9, rng()), b = rng(); return Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b); };
export function hashSeed(...parts) {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    h ^= 0x9e; h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const dirOf = (yaw, pitch) => [Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch)];

// 射线打竖圆柱（y0..y1），返回 t 或 -1（d 是单位向量）
function rayCyl(ox, oy, oz, dx, dy, dz, cx, cz, r, y0, y1, tmax) {
  const fx = ox - cx, fz = oz - cz;
  const a = dx * dx + dz * dz, b = 2 * (fx * dx + fz * dz), c = fx * fx + fz * fz - r * r;
  if (a < 1e-12) return -1;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
    if (t < 0 || t > tmax) continue;
    const y = oy + dy * t;
    if (y >= y0 && y <= y1) return t;
  }
  return -1;
}
function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r, tmax) {
  const fx = ox - cx, fy = oy - cy, fz = oz - cz;
  const b = fx * dx + fy * dy + fz * dz, c = fx * fx + fy * fy + fz * fz - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t >= 0 && t <= tmax ? t : -1;
}
// 射线打一个人：返回 { t, part } 或 null
// 一个人此刻的身体高度：蹲下矮 0.48 米，跳起来整体抬高 y
export function bodyOf(u) {
  // 海克斯的缩小术 / 泰坦巨人：整个人按 scale 缩放（碰撞体、眼睛高度一起变）
  const c = u.crouch || 0, y = u.y || 0, D = MOVE.crouchDrop, s = u.m?.scale || 1;
  return { head: (HITBOX.head.y - D * c) * s + y, b0: (HITBOX.body.y0 - 0.3 * c) * s + y, b1: (HITBOX.body.y1 - (D - 0.04) * c) * s + y, l0: y, eye: (RULES.eye - D * c) * s + y };
}
export function rayUnit(o, d, u, tmax) {
  let best = null;
  const h = HITBOX, B = bodyOf(u), s = u.m?.scale || 1;
  const th = raySphere(o[0], o[1], o[2], d[0], d[1], d[2], u.x, B.head, u.z, h.head.r * s, tmax);
  if (th >= 0) best = { t: th, part: 'head' };
  const tb = rayCyl(o[0], o[1], o[2], d[0], d[1], d[2], u.x, u.z, h.body.r * s, B.b0, B.b1, best ? best.t : tmax);
  if (tb >= 0 && (!best || tb < best.t)) best = { t: tb, part: 'body' };
  const tl = rayCyl(o[0], o[1], o[2], d[0], d[1], d[2], u.x, u.z, h.legs.r * s, B.l0, B.b0, best ? best.t : tmax);
  if (tl >= 0 && (!best || tl < best.t)) best = { t: tl, part: 'legs' };
  return best;
}

export class Sim {
  constructor({ seed = 1, teams, config = {}, humans = [] }) {
    this.seed = seed;
    this.R = { ...RULES, ...config };
    M.useMap(this.R.map || 'tokyo');   // 换图（tokyo / dust）
    this.N = Math.max(1, Math.min(5, teams[0].lineup.length));   // 每队人数：3v3（默认）或 5v5；单位 id = 队号 × N + 序号
    this.teams = teams.map((t, i) => ({ name: t.name, lineup: t.lineup.slice(0, this.N), id: i }));
    for (const t of this.teams) for (const c of t.lineup) if (!CHARS[c]) throw new Error('未知角色 ' + c);
    this.humans = new Set(humans);   // 真人控制的单位 id：视角直接给，不受转身速度和反应延迟限制
    this.score = [0, 0];
    this.round = 0;
    this.t = 0;
    this.rounds = [];
    this.stats = {};
    this.over = false;
    this.lastEv = [];
    // 经典竞技（爆破）：自带经济；回合 95 秒、先赢 5 回合、第 5 回合换边
    this.bomb = !!this.R.bomb;
    if (this.bomb) { this.R.econ = true; if (config.winRounds == null) this.R.winRounds = BOMB.win; if (config.roundTime == null) this.R.roundTime = BOMB.roundTime; if (config.half == null) this.R.half = BOMB.half; }
    this.econ = !!this.R.econ;
    if (this.econ) { this.money = Array(2 * this.N).fill(ECON.start); this.lossStreak = [0, 0]; }
    // 海克斯：每人身上的强化（整场保留）、生命链接攒下的血量上限、连斩层数
    this.hex = !!this.R.hex;
    if (this.hex) { if (config.winRounds == null) this.R.winRounds = 5; this.aug = Array.from({ length: 2 * this.N }, () => []); this.bonusHp = Array(2 * this.N).fill(0); this.stacks = Array(2 * this.N).fill(0); this.hexLv = this.R.hex4 ? 4 : this.R.hex3 ? 3 : this.R.hex2 ? 2 : 1; this.growS = Array(2 * this.N).fill(0); this.giantS = Array(2 * this.N).fill(0); this.hex2 = this.hexLv >= 2; this.rabbit = Array(2 * this.N).fill(0); this.marchD = Array(2 * this.N).fill(0); this.rerolls = Array(2 * this.N).fill(this.hexLv >= 3 ? REROLLS : 0); }
    this.startRound();
  }

  // —— 回合 ——
  startRound() {
    this.round++;
    this.rng = makeRng(hashSeed(this.seed, 'round', this.round));
    this.time = 0;
    this.sides = this.bomb ? (this.round <= this.R.half ? [0, 1] : [1, 0]) : this.round % 2 === 1 ? [0, 1] : [1, 0];
    // 爆破：下半场开局，钱清回 $800、枪收回，重新打手枪局
    if (this.bomb && this.round === this.R.half + 1) { this.money.fill(ECON.start); this.lossStreak = [0, 0]; }
    const hex = this.hex ? this.hexPhase() : null;
    const buy = this.econ ? this.buyPhase() : null;
    this.units = [];
    this.chicks = [];
    for (const team of this.teams) team.lineup.forEach((c, i) => {
      const sp = M.spawnFor(this.sides[team.id], i);
      const id = team.id * this.N + i, gun = buy ? buy.loadout[id].gun : CHARS[c].gun, w = WEAPONS[gun];
      const m = this.hex ? this.mods(id) : this.bomb ? { ...NOMODS, ...(STYLE[c]?.m || {}) } : NOMODS;   // 经典爆破：选手风格
      this.units.push({
        id, team: team.id, char: c, gun, x: sp.x, z: sp.z, vx: 0, vz: 0,
        yaw: this.sides[team.id] === 0 ? 0 : Math.PI, pitch: 0, hp: m.hp, maxHp: m.hp, alive: true, m,
        ammo: Math.round(w.mag * m.mag), reloadT: 0, fireCd: 0, spray: 0, sinceShot: 9, still: 1, tagT: 0, sinceHit: 9,
        errE: 0, errA: 0, walking: false, stepT: 0, path: null, goal: null, pathAge: 0, firedNow: false,
        y: 0, vy: 0, air: false, crouch: 0, nades: (buy ? buy.loadout[id].nades : NADE.count) + m.nades, knifeCd: 0, holdT: 0, hold: null, spin: 0,
        kit: !!buy?.loadout[id].kit, act: null,
      });
      // 爆破小鸡：出生点旁边排一排，开局 2 秒后出发
      for (let k = 0; k < m.chicken; k++) this.chicks.push({ id: this.chicks.length, owner: id, team: team.id, x: sp.x + (this.sides[team.id] === 0 ? 1.2 : -1.2), z: sp.z + (k - 1) * 0.7, go: 2 + k * 0.7, alive: true, path: null, age: 0, goal: null, pathAge: 0, vx: 0, vz: 0 });
      this.stats[id] ??= { id, team: team.id, char: c, gun: CHARS[c].gun, kills: 0, deaths: 0, dmg: 0, hs_kills: 0, shots: 0, hits: 0, heads: 0, first_kills: 0, trades: 0 };
    });
    this.wells = []; this.fires = []; this.ping = [{}, {}];   // 海克斯第二批：重力井、凤凰火圈、声呐标记（team → {敌人 id: 到期时间}）
    this.nades = [];     // 飞行中 / 落地待爆的手雷
    this.spot = {};      // `${team}:${enemyId}` → 连续被看见的时间
    this.sound = [];     // 本 tick 的脚步、枪声
    this.firstBlood = false;
    if (this.bomb) this.bombInit();
    this.cur = { round: this.round, sides: this.sides.slice(), frames: [], events: [], result: null, ...(buy ? { buy } : {}), ...(hex ? { hex: { ...hex, aug: this.aug.map(a => a.slice()), maxHp: this.units.map(u => u.maxHp), scale: this.units.map(u => u.m.scale), knifeOnly: this.units.map(u => u.m.knifeOnly) } } : {}) };
    this.rounds.push(this.cur);
    this.tickEv = [];
    this.ev({ e: 'round_start', round: this.round, sides: this.sides });
    if (this.bomb) { this.cur.bomb = { carrier: this.bombS.carrier, t: this.tTeam }; this.ev({ e: 'bomb_spawn', id: this.bombS.carrier }); }
    this.updateVision();
    this.frame();
  }
  ev(e) { e.t = r2(e.t ?? this.time); this.cur.events.push(e); this.tickEv.push(e); }

  // —— 视野：120° 视野 + 3D 视线；全队共享（相当于雷达）——
  canSee(a, e) {
    const dx = e.x - a.x, dz = e.z - a.z, d = Math.hypot(dx, dz);
    if (d > 90) return false;
    if (a.m.wall && this.time < (this.hexLv >= 3 ? 18 : 12) && d < 60) return true;   // 海克斯·透视眼
    if (e.m.invis && d > (this.hexLv >= 3 ? 4 : 5) && e.sinceShot > (this.hexLv >= 3 ? 0.8 : 1.2)) return false;   // 海克斯·隐身
    if (d > 2.5 && Math.abs(angDiff(Math.atan2(dz, dx), a.yaw)) > Math.PI / 3) return false;
    const ey = bodyOf(a).eye, B = bodyOf(e);
    for (const y of [B.head, (B.b0 + B.b1) / 2, (B.l0 + B.b0) / 2]) if (M.clearLine(a.x, ey, a.z, e.x, y, e.z)) return true;
    return false;
  }
  updateVision() {
    const dt = this.R.tick;
    this.vis = [new Set(), new Set()];
    for (const e of this.units) {
      if (!e.alive) continue;
      for (let team = 0; team < 2; team++) {
        if (team === e.team) continue;
        const key = team + ':' + e.id;
        const seen = this.units.some(a => a.team === team && a.alive && this.canSee(a, e)) || (this.ping?.[team][e.id] > this.time);   // 声呐标记
        if (seen) { this.spot[key] = (this.spot[key] ?? -dt) + dt; this.vis[team].add(e.id); }
        else delete this.spot[key];
      }
    }
  }
  // bot 观测里能看到的敌人（过了反应时间）
  spotted(team, e) { const s = this.spot[team + ':' + e.id]; return s != null && s >= this.R.spotDelay - 1e-6; }

  // —— 观测 ——
  startInfo(team) {
    const T = this.teams[team], O = this.teams[1 - team];
    return {
      type: 'start', team, name: T.name, enemy_name: O.name,
      my_units: T.lineup.map((c, i) => ({ id: team * this.N + i, char: c, gun: CHARS[c].gun })),
      enemy_units: O.lineup.map((c, i) => ({ id: (1 - team) * this.N + i, char: c, gun: CHARS[c].gun })),
      map: M.mapInfo(), rules: this.R, weapons: WEAPONS, hitbox: HITBOX,
      chars: Object.fromEntries(Object.entries(CHARS).map(([k, v]) => [k, { name: v.name, gun: v.gun }])),
      ...(this.bomb ? { mode: 'bomb', bomb_rules: BOMB } : {}),
    };
  }
  observe(team) {
    const W = WEAPONS;
    const me = this.units.filter(u => u.team === team).map(u => ({
      id: u.id, char: u.char, gun: u.gun, x: r2(u.x), z: r2(u.z), vx: r2(u.vx), vz: r2(u.vz), speed: r2(Math.hypot(u.vx, u.vz)),
      yaw: r3(u.yaw), pitch: r3(u.pitch), hp: Math.ceil(u.hp), max_hp: Math.ceil(u.maxHp), knife_only: u.m.knifeOnly, augs: this.hex ? this.aug[u.id].slice() : [], alive: u.alive, ammo: u.ammo, mag: this.magOf(u),
      reloading: r2(Math.max(0, u.reloadT)), fire_cd: r2(Math.max(0, u.fireCd)), spray: u.spray, since_shot: r2(Math.min(9, u.sinceShot)),
      aim_err: r3(u.errE), steady: WEAPONS[u.gun].settle ? r2(clamp(u.still / WEAPONS[u.gun].settle, 0, 1)) : 1, walking: u.walking, tagged: u.tagT > 0,
      y: r2(u.y), air: u.air, crouch: r2(u.crouch), eye: r2(bodyOf(u).eye), nades: u.nades, hold: u.holdT > 0 ? u.hold : null, knife_cd: r2(Math.max(0, u.knifeCd)), spin: r2(u.spin),
    }));
    const enemies = this.units.filter(u => u.team !== team && u.alive && this.spotted(team, u)).map(u => ({
      id: u.id, char: u.char, gun: u.gun, x: r2(u.x), z: r2(u.z), vx: r2(u.vx), vz: r2(u.vz), yaw: r3(u.yaw),
      reloading: u.reloadT > 0, seen_for: r2(this.spot[team + ':' + u.id]), crouch: r2(u.crouch), y: r2(u.y), hold: u.holdT > 0 ? u.hold : null,
    }));
    const heard = this.sound.filter(s => s.team !== team).map(s => ({ kind: s.kind, x: Math.round(s.x), z: Math.round(s.z) }));
    return {
      type: 'tick', t: this.t, round: this.round, time: r2(this.time), time_left: r2(this.R.roundTime - this.time), new_round: this.time === 0,
      score: [this.score[team], this.score[1 - team]], side: this.sides[team] === 0 ? 'west' : 'east',
      me, enemies, enemies_alive: this.units.filter(u => u.team !== team && u.alive).length, heard,
      events: this.lastEv.filter(e => this.evFor(team, e)),
      ...(this.bomb ? { mode: 'bomb', role: team === this.tTeam ? 'T' : 'CT', half: this.round <= this.R.half ? 1 : 2, bomb: this.bombObs(team), kits: me.filter(u => this.units[u.id].kit).map(u => u.id) } : {}),
    };
  }
  // 包的信息：T 全知道；CT 只知道已下的包在哪个点、看得见的掉地包、被看见的带包人
  bombObs(team) {
    const b = this.bombS, T = team === this.tTeam;
    const o = { state: b.state, planted: b.state === 'planted' };
    if (b.state === 'planted') Object.assign(o, { site: b.site, x: r2(b.x), z: r2(b.z), left: r2(b.at - this.time), defuser: b.defuser, def_progress: b.defuser != null ? r2(b.defT / b.defNeed) : 0 });
    else if (T) Object.assign(o, { x: r2(b.x), z: r2(b.z), carrier: b.state === 'carried' ? b.carrier : null, plant_progress: r2(b.plantT / BOMB.plant) });
    else if (b.state === 'dropped' && this.units.some(u => u.alive && u.team === team && Math.hypot(u.x - b.x, u.z - b.z) < 30 && M.clearLine(u.x, 1.5, u.z, b.x, 0.2, b.z))) Object.assign(o, { x: r2(b.x), z: r2(b.z), seen: true });
    else if (b.state === 'carried' && this.spotted(team, this.units[b.carrier])) Object.assign(o, { carrier: b.carrier, x: r2(b.x), z: r2(b.z), seen: true });
    if (b.state === 'dropped' && !T && o.seen == null) o.state = 'unknown';
    if (b.state === 'carried' && !T && o.seen == null) o.state = 'unknown';
    return o;
  }
  evFor(team, e) {
    if (['kill', 'round_start', 'round_end'].includes(e.e)) return true;
    if (this.bomb) {
      if (e.e === 'call') return e.team === team;
      if (['bomb_spawn', 'bomb_drop', 'bomb_pick'].includes(e.e)) return team === this.tTeam;
      if (/^(plant|defuse|bomb_explode)/.test(e.e)) return true;
    }
    const tOf = (id) => id == null || id < 0 ? -1 : Math.floor(id / this.N);
    return tOf(e.by) === team || tOf(e.to) === team || tOf(e.id) === team;
  }

  // —— 一个 tick ——
  step(actions) {
    if (this.over) return;
    const R = this.R, dt = R.tick;
    this.lastEv = this.tickEv; this.tickEv = [];
    this.sound = [];
    this.pending = [];
    const act = {};
    for (let team = 0; team < 2; team++) {
      const a = actions[team];
      const list = a && Array.isArray(a.units) ? a.units : [];
      for (const x of list) {
        if (!x || typeof x !== 'object') continue;
        const u = this.units.find(v => v.id === x.id);
        if (u && u.team === team && u.alive && !act[u.id]) act[u.id] = x;
      }
      // 指挥口令（战术板 / 局内调整），只记录、不影响判定
      if (this.bomb && a && a.call && typeof a.call === 'object') {
        const c = a.call, str = (v, n) => typeof v === 'string' ? v.slice(0, n) : undefined;
        this.ev({ e: 'call', team, plan: str(c.plan, 24), text: str(c.text, 90), kind: str(c.kind, 12), src: str(c.src, 12), ...(c.think ? { think: str(c.think, 90) } : {}), ...(Array.isArray(c.arrows) ? { arrows: c.arrows.slice(0, 8) } : {}) });
      }
    }
    const alive = this.units.filter(u => u.alive);
    for (const u of alive) this.aim(u, act[u.id] || {});
    for (const u of alive) this.move(u, act[u.id] || {});
    this.separate();
    for (const u of alive) this.fire(u, act[u.id] || {});
    if (this.hex) this.hexTick();
    if (this.bomb) this.bombTick(act);
    this.explode();
    this.applyDamage();
    for (const u of this.units) {
      u.fireCd -= dt; u.tagT -= dt; u.sinceShot += dt; u.knifeCd -= dt; u.sinceHit += dt;
      if (u.holdT > 0) { u.holdT -= dt; if (u.holdT <= 0) { u.hold = null; u.fireCd = Math.max(u.fireCd, 0.15); } }
      if (u.reloadT > 0) { u.reloadT -= dt; if (u.reloadT <= 0 && u.alive) { u.ammo = this.magOf(u); u.reloadT = 0; this.ev({ e: 'reloaded', id: u.id }); } }
      u.errE *= Math.exp(-dt / R.flickTau);
      // bot 的手抖：看不见的随机游走（观测里不给），被打中时抖得更厉害；真人没有这一项
      if (!this.humans.has(u.id)) {
        const sg = R.wobble * (WEAPONS[u.gun].steady ?? 1) * (u.tagT > 0 ? 1.8 : 1), k = Math.sqrt(2 * dt / R.wobbleTau);
        u.wobY = (u.wobY || 0) * (1 - dt / R.wobbleTau) + sg * k * gauss(this.rng);
        u.wobP = (u.wobP || 0) * (1 - dt / R.wobbleTau) + sg * k * gauss(this.rng);
      }
    }
    this.time = r2(this.time + dt);
    this.t++;
    this.updateVision();
    this.frame();
    this.checkRoundEnd();
  }

  aim(u, a) {
    const R = this.R, dt = R.tick;
    if (this.humans.has(u.id) && Array.isArray(a.view)) {
      const [y, p] = a.view;
      if (isFinite(y) && isFinite(p)) { u.yaw = Math.atan2(Math.sin(y), Math.cos(y)); u.pitch = clamp(p, -1.4, 1.4); }
      return;
    }
    let pt = null;
    if (a.aim_at != null) {
      const e = this.units.find(v => v.id === a.aim_at);
      if (e && e.alive && e.team !== u.team && this.spotted(u.team, e)) {
        const B = bodyOf(e);
        const part = a.part === 'body' ? (B.b0 + B.b1) / 2 + 0.05 : a.part === 'legs' ? (B.l0 + B.b0) / 2 : B.head;
        pt = [e.x, part, e.z];
      }
    }
    if (!pt && Array.isArray(a.aim) && a.aim.length >= 2) {
      const [x, y, z] = a.aim.length === 3 ? a.aim : [a.aim[0], R.eye, a.aim[1]];
      if (isFinite(x) && isFinite(y) && isFinite(z)) pt = [x, y, z];
    }
    if (!pt) return;
    const dx = pt[0] - u.x, dy = pt[1] - bodyOf(u).eye, dz = pt[2] - u.z;
    const wy = Math.atan2(dz, dx), wp = Math.atan2(dy, Math.hypot(dx, dz));
    const ey = angDiff(wy, u.yaw), ep = wp - u.pitch;
    const need = Math.hypot(ey, ep), maxT = R.turnRate * dt;
    const k = need > maxT ? maxT / need : 1;
    u.yaw = Math.atan2(Math.sin(u.yaw + ey * k), Math.cos(u.yaw + ey * k));
    u.pitch = clamp(u.pitch + ep * k, -1.4, 1.4);
    const turned = need * k;
    // 狙：甩枪会让镜里晃，要重新稳一下（大转身 = 没稳住）
    if (WEAPONS[u.gun].settle && turned > 0.03) u.still = Math.min(u.still, WEAPONS[u.gun].settle * (1 - Math.min(1, turned / 0.35)));
    if (turned > 0.01) {
      // 转得越多，落点越飘（方向随机），之后按 flickTau 衰减
      const add = R.flickErr * turned;
      const ang = this.rng() * Math.PI * 2;
      const ex = u.errE * Math.cos(u.errA) + add * Math.cos(ang), ez = u.errE * Math.sin(u.errA) + add * Math.sin(ang);
      u.errE = Math.min(0.25, Math.hypot(ex, ez)); u.errA = Math.atan2(ez, ex);
    }
  }

  move(u, a) {
    const R = this.R, dt = R.tick, w = WEAPONS[u.gun];
    let dir = null;
    if (Array.isArray(a.goto) && a.goto.length === 2 && isFinite(a.goto[0]) && isFinite(a.goto[1])) {
      this.repath(u, [+a.goto[0], +a.goto[1]]);
      while (u.path && u.path.length && Math.hypot(u.path[0][0] - u.x, u.path[0][1] - u.z) < 0.12) u.path.shift();
      if (u.path && u.path.length) dir = [u.path[0][0] - u.x, u.path[0][1] - u.z];
    } else { u.path = null; u.goal = null; }
    if (!dir && Array.isArray(a.move) && a.move.length === 2 && isFinite(a.move[0]) && isFinite(a.move[1])) dir = [+a.move[0], +a.move[1]];
    u.walking = !!a.walk;
    // 蹲：0.2 秒蹲下 / 站起；空中不能蹲
    const wantC = a.crouch && !u.air ? 1 : 0;
    u.crouch = clamp(u.crouch + clamp(wantC - u.crouch, -dt / MOVE.crouchTime, dt / MOVE.crouchTime), 0, 1);
    // 跳：只能在地上、没蹲着的时候起跳
    if (a.jump && !u.air && u.crouch < 0.3) { u.air = true; u.vy = MOVE.jumpV; this.ev({ e: 'jump', id: u.id }); }
    let max = w.speed * u.m.spd * (this.hex ? this.hexSpd(u) : 1) * (u.m.last && u.hp < u.maxHp * 0.35 ? 1.3 : 1) * (u.walking ? R.walkMult : 1) * (u.tagT > 0 ? R.tagMult : 1) * (1 - (1 - MOVE.crouchMult) * u.crouch) * (w.spinUp && u.spin > 0 ? w.spinMove : 1) * (u.holdT > 0 && u.hold === 'knife' ? KNIFE.runMult : 1);
    let tx = 0, tz = 0;
    if (dir) {
      const l = Math.hypot(dir[0], dir[1]);
      if (l > 1e-6) {
        // goto 快到终点时减速，免得冲过头
        if (u.path && u.path.length === 1) max = Math.min(max, Math.max(0.6, Math.hypot(u.path[0][0] - u.x, u.path[0][1] - u.z) / dt * 0.7));
        tx = dir[0] / l * max; tz = dir[1] / l * max;
      }
    }
    // 加速 / 摩擦：松开方向键约 0.13 秒停稳（急停），反向键更快
    const dvx = tx - u.vx, dvz = tz - u.vz, dv = Math.hypot(dvx, dvz);
    const lim = (tx || tz ? R.accel : R.friction) * dt * (tx * u.vx + tz * u.vz < 0 ? 1.6 : 1) * (u.air ? 0.08 : 1);   // 空中基本改不了方向
    if (dv <= lim) { u.vx = tx; u.vz = tz; } else { u.vx += dvx / dv * lim; u.vz += dvz / dv * lim; }
    const x0 = u.x, z0 = u.z;
    u.x += u.vx * dt; u.z += u.vz * dt;
    M.pushOut(u, R.radius);
    // 撞墙后速度按实际位移修正
    u.vx = (u.x - x0) / dt; u.vz = (u.z - z0) / dt;
    if (u.air) {
      u.y += u.vy * dt; u.vy -= MOVE.gravity * dt;
      if (u.y <= 0) { u.y = 0; u.vy = 0; u.air = false; u.vx *= 0.7; u.vz *= 0.7; this.ev({ e: 'land', id: u.id }); this.sound.push({ kind: 'step', team: u.team, id: u.id, x: u.x, z: u.z }); }
    }
    const sp = Math.hypot(u.vx, u.vz);
    if (sp < 0.25) u.still += dt; else u.still = 0;
    if (u.m.march) { const k0 = Math.floor(this.marchD[u.id] / 30); this.marchD[u.id] += sp * dt; if (Math.floor(this.marchD[u.id] / 30) > k0 && k0 < 12) this.ev({ e: 'hex', k: 'march', id: u.id, n: k0 + 1 }); }
    // 跑动有脚步声（静步没有）
    if (sp > w.speed * 0.62 && !u.air) {
      u.stepT -= dt;
      if (u.stepT <= 0) { u.stepT = 0.36; this.sound.push({ kind: 'step', team: u.team, id: u.id, x: u.x, z: u.z }); }
    } else u.stepT = Math.min(u.stepT, 0.1);
  }
  repath(u, goal) {
    u.pathAge++;
    if (!u.goal || Math.hypot(goal[0] - u.goal[0], goal[1] - u.goal[1]) > 0.3 || !u.path || !u.path.length || u.pathAge > 20) {
      u.goal = goal; u.pathAge = 0;
      u.path = M.findPath(u.x, u.z, goal[0], goal[1]);
    }
  }
  separate() {
    const r = this.R.radius * 2;
    const al = this.units.filter(u => u.alive);
    for (let i = 0; i < al.length; i++) for (let j = i + 1; j < al.length; j++) {
      const a = al[i], b = al[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
      if (d < r && d > 1e-6) { const p = (r - d) / 2; a.x -= dx / d * p; a.z -= dz / d * p; b.x += dx / d * p; b.z += dz / d * p; M.pushOut(a, this.R.radius); M.pushOut(b, this.R.radius); }
    }
  }

  // 当前这一发的散布（弧度）
  spreadOf(u) {
    const w = WEAPONS[u.gun];
    const sp = Math.hypot(u.vx, u.vz);
    const mv = clamp((sp - 0.6) / (w.speed - 0.6), 0, 1);
    let s = w.spread + w.moveSpread * mv + (w.sprayInacc || 0) * u.spray;
    if (w.settle) s += (w.noscope || w.moveSpread * 0.5) * clamp(1 - u.still / w.settle, 0, 1);
    s *= 1 - (1 - MOVE.crouchSpread) * u.crouch;
    if (u.air) s += MOVE.airSpread;
    if (u.blindT > this.time) s = s * 3 + 0.08;   // 闪光连锁：被闪了，枪乱飘
    return s * u.m.spread;
  }
  magOf(u) { return Math.round(WEAPONS[u.gun].mag * u.m.mag); }
  // 海克斯的伤害倍数：连斩层数、背水一战
  // 海克斯：按当前卡和整场叠的层数算属性
  mods(id) { return modsOf(this.aug[id], this.bonusHp[id], !!this.R.bigSize, this.hexLv, this.hexLv >= 4 ? { grow: this.growS[id], giant: this.giantS[id] } : null); }
  // 第四版：层数变了，当场重算属性（血量上限涨多少就补多少血，体型马上变）
  restack(u) {
    const old = u.m; u.m = this.mods(u.id);
    const dh = u.m.hp - old.hp; u.maxHp += dh; if (u.alive) u.hp = Math.max(1, Math.min(u.maxHp, u.hp + Math.max(0, dh)));
  }
  addStack(u, k, n) {
    const S = k === 'grow' ? this.growS : this.giantS, cap = k === 'grow' ? 80 : 6, before = S[u.id];
    S[u.id] = Math.min(cap, before + n); if (S[u.id] === before) return;
    this.restack(u);
    if (k === 'giant' || Math.floor(S[u.id] / 10) > Math.floor(before / 10) || n > 1) this.ev({ e: 'hex', k, id: u.id, n: S[u.id], sc: r3(u.m.scale), hp: Math.ceil(u.maxHp) });
  }
  dmgMul(u) { return (1 + (this.hexLv >= 3 ? 0.1 : 0.08) * (this.stacks?.[u.id] || 0)) * (u.m.last && u.hp < u.maxHp * 0.35 ? 1.5 : 1) * (u.m.dmg || 1); }
  // 海克斯第二批的移速：肾上腺素、狡兔层数、八门遁甲爆种 / 虚弱
  hexSpd(u) { return (u.m.adren && u.hp < 50 ? 1.35 : 1) * (1 + 0.06 * (this.rabbit?.[u.id] || 0)) * (u.m.march ? 1 + Math.min(0.6, 0.05 * Math.floor(this.marchD[u.id] / 30)) : 1) * (u.octoT > 0 ? 1.5 : u.weakT > 0 ? 0.7 : 1); }

  fire(u, a) {
    u.firedNow = false;
    const w = WEAPONS[u.gun], R = this.R, dt = R.tick;
    // 回归基本功：手里只有刀，按开火也是捅
    if (u.m.knifeOnly) {
      if ((a.knife != null && a.knife !== false || a.fire) && u.knifeCd <= 0) { this.slash(u); return; }
      u.hold = 'knife'; u.holdT = Math.max(u.holdT, 0.2); return;
    }
    if (a.reload && u.reloadT <= 0 && u.ammo < this.magOf(u) && u.holdT <= 0) { u.reloadT = w.reload * u.m.reload; u.spray = 0; this.ev({ e: 'reload', id: u.id }); }
    // 匕首：可以连砍；手雷：要先把枪收起来
    if (a.knife != null && a.knife !== false && u.knifeCd <= 0 && (u.holdT <= 0 || u.hold === 'knife')) { this.slash(u); return; }
    if (Array.isArray(a.throw) && a.throw.length === 2 && isFinite(a.throw[0]) && isFinite(a.throw[1]) && u.nades > 0 && u.holdT <= 0 && u.reloadT <= 0) { this.throwNade(u, +a.throw[0], +a.throw[1]); return; }
    // 切刀跑：拿着匕首跑得快 15%（CS 的老习惯），想开枪时要 0.15 秒切回来
    if (a.knife_out && !a.fire && (u.holdT <= 0 || u.hold === 'knife') && u.reloadT <= 0) { u.hold = 'knife'; u.holdT = Math.max(u.holdT, 0.2); }
    if (u.holdT > 0) { u.spin = Math.max(0, u.spin - dt * 0.6); return; }
    // 加特林：按住扳机先转 0.45 秒，转满才出子弹；松手慢慢停
    if (w.spinUp) {
      const want = a.fire && u.reloadT <= 0 && u.ammo > 0;
      u.spin = want ? Math.min(w.spinUp, u.spin + dt) : Math.max(0, u.spin - dt * 0.6);
      if (u.spin < w.spinUp - 1e-6) return;
    }
    if (!a.fire || u.fireCd > 1e-6 || u.reloadT > 0) return;
    if (u.ammo <= 0) { u.reloadT = w.reload * u.m.reload; this.ev({ e: 'reload', id: u.id }); return; }
    if (u.sinceShot > (w.recoilReset || 0)) u.spray = 0;
    const rec = w.recoil[Math.min(u.spray, w.recoil.length - 1)];
    const spread = this.spreadOf(u);
    const eye = [u.x, bodyOf(u).eye, u.z];
    const rays = [];
    const hitsBy = {};
    // 魔法子弹：每第 2 发朝看得见的最近敌人胸口飞（不吃散布和后坐）
    let magic = null;
    if (u.m.magic && (u.shotN = (u.shotN || 0) + 1) % 2 === 0) {
      let best = 1e9;
      for (const e of this.units) {
        if (!e.alive || e.team === u.team || !this.vis[u.team].has(e.id)) continue;
        const B = bodyOf(e), cy = (B.b0 + B.b1) / 2, dd = Math.hypot(e.x - u.x, e.z - u.z);
        if (dd < best && dd < 60 && M.clearLine(eye[0], eye[1], eye[2], e.x, cy, e.z)) { best = dd; magic = [e.x - eye[0], cy - eye[1], e.z - eye[2]]; }
      }
      if (magic) { const l = Math.hypot(...magic); magic = magic.map(v => v / l); }
    }
    for (let p = 0; p < w.pellets; p++) {
      // 均匀圆盘内取一个偏移
      const rr = spread * Math.sqrt(this.rng()), th = this.rng() * Math.PI * 2;
      const oy = rec[0] + Math.cos(th) * rr + u.errE * Math.cos(u.errA) + (u.wobY || 0);
      const op = rec[1] + Math.sin(th) * rr + u.errE * Math.sin(u.errA) + (u.wobP || 0) * 0.7;
      const d = magic && p === 0 ? magic : dirOf(u.yaw + oy, u.pitch + op);
      const range = 120;
      const wh = M.rayWorld(eye[0], eye[1], eye[2], d[0], d[1], d[2], range);
      let tEnd = wh ? wh.t : range, hit = null;
      for (const e of this.units) {
        if (!e.alive || e.team === u.team) continue;
        const h = rayUnit(eye, d, e, tEnd);
        if (h && (!hit || h.t < hit.t)) hit = { ...h, id: e.id };
      }
      if (hit) tEnd = hit.t;
      const end = [eye[0] + d[0] * tEnd, eye[1] + d[1] * tEnd, eye[2] + d[2] * tEnd];
      rays.push([r2(end[0]), r2(end[1]), r2(end[2]), hit ? hit.id : -1, hit ? hit.part[0] : (wh && wh.box === 'ground' ? 'g' : 'w')]);
      if (hit) {
        const every = w.falloffEvery || R.falloffEvery;
        const mult = hit.part === 'head' ? u.m.head : HITBOX[hit.part].mult;
        const dmg = (w.dmg * mult * Math.pow(w.falloff, tEnd / every) + (hit.part === 'legs' ? u.m.foot : 0)) * this.dmgMul(u);
        (hitsBy[hit.id] ??= []).push({ dmg, part: hit.part });
      }
    }
    const st = this.stats[u.id];
    st.shots++;
    for (const [id, list] of Object.entries(hitsBy)) {
      st.hits++;
      const head = list.some(h => h.part === 'head');
      if (head) st.heads++;
      const dmg = list.reduce((s, h) => s + h.dmg, 0);
      this.pending.push({ by: u.id, to: +id, dmg, part: head ? 'head' : list[0].part });
    }
    u.ammo--; u.fireCd = w.interval / u.m.rof / (u.octoT > 0 ? 1.6 : 1); u.spray++; u.sinceShot = 0; u.firedNow = true;
    this.ev({ e: 'shot', by: u.id, gun: u.gun, o: [r2(eye[0]), r2(eye[1]), r2(eye[2])], rays, ...(magic ? { magic: 1 } : {}) });
    this.sound.push({ kind: 'shot', team: u.team, id: u.id, x: u.x, z: u.z });
    if (u.ammo <= 0) { u.reloadT = w.reload * u.m.reload; this.ev({ e: 'reload', id: u.id }); }
  }

  // 匕首：面前 1.7 米、左右各 0.9 弧度内最近的敌人；从背后捅（对方背对自己）一刀 180
  slash(u) {
    u.knifeCd = KNIFE.cd; u.holdT = KNIFE.hold; u.hold = 'knife';
    let hit = null, bd = 1e9;
    for (const e of this.units) {
      if (!e.alive || e.team === u.team) continue;
      const dx = e.x - u.x, dz = e.z - u.z, d = Math.hypot(dx, dz);
      if (d > KNIFE.range || Math.abs(e.y - u.y) > 1) continue;
      if (Math.abs(angDiff(Math.atan2(dz, dx), u.yaw)) > KNIFE.arc && d > 0.5) continue;
      if (d < bd) { bd = d; hit = e; }
    }
    let back = false;
    if (hit) {
      back = Math.abs(angDiff(hit.yaw, Math.atan2(hit.z - u.z, hit.x - u.x))) < 1.1;
      this.pending.push({ by: u.id, to: hit.id, dmg: (back ? KNIFE.back : KNIFE.dmg) * u.m.knifeMul * this.dmgMul(u), part: 'body', gun: 'knife', back });
      this.stats[u.id].hits++;
    }
    this.ev({ e: 'slash', by: u.id, to: hit ? hit.id : -1, back });
  }
  // 手雷：抛物线扔向 (tx, tz)，最远 22 米；路上撞到墙就在墙前落下；出手 1.6 秒后爆
  throwNade(u, tx, tz) {
    u.nades--; u.holdT = NADE.hold; u.hold = 'nade'; u.spin = 0;
    const g = MOVE.gravity, y0 = bodyOf(u).eye - 0.05;
    let dx = tx - u.x, dz = tz - u.z, d = Math.hypot(dx, dz);
    if (d < 0.5) { dx = Math.cos(u.yaw); dz = Math.sin(u.yaw); d = 1; tx = u.x + dx; tz = u.z + dz; }
    const L = Math.min(NADE.range, d), fx = dx / d, fz = dz / d;
    const tf = 0.25 + L / NADE.speed, vh = L / tf, vy = (0.12 - y0 + 0.5 * g * tf * tf) / tf;
    const v = [fx * vh, vy, fz * vh];
    let land = [u.x + fx * L, u.z + fz * L], tl = tf, wall = false;
    const N = 18;
    for (let k = 0; k < N; k++) {
      const s0 = tf * k / N, s1 = tf * (k + 1) / N;
      const p0 = [u.x + v[0] * s0, y0 + v[1] * s0 - 0.5 * g * s0 * s0, u.z + v[2] * s0];
      const p1 = [u.x + v[0] * s1, y0 + v[1] * s1 - 0.5 * g * s1 * s1, u.z + v[2] * s1];
      const sd = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const h = M.rayWorld(p0[0], p0[1], p0[2], sd[0], sd[1], sd[2], 1);
      if (h && h.box !== 'ground') {
        wall = true; tl = s0 + (s1 - s0) * h.t;
        land = [p0[0] + sd[0] * h.t - fx * 0.35, p0[2] + sd[2] * h.t - fz * 0.35];
        break;
      }
    }
    const fix = { x: land[0], z: land[1] }; M.pushOut(fix, 0.12);
    const tb = NADE.fuse;
    this.nades.push({ by: u.id, x: fix.x, z: fix.z, at: this.time + tb });
    this.ev({ e: 'nade', by: u.id, o: [r2(u.x), r2(y0), r2(u.z)], v: v.map(r2), tl: r2(tl), wall, land: [r2(fix.x), r2(fix.z)], tb });
    this.sound.push({ kind: 'nade', team: u.team, id: u.id, x: u.x, z: u.z });
  }
  explode() {
    for (const n of this.nades) {
      if (n.done || this.time + this.R.tick < n.at - 1e-6) continue;
      n.done = true;
      // kind：普通手雷 / child 子母雷的小雷 / chick 爆破小鸡 / self 同归于尽
      const rad = n.radius ?? NADE.radius, by = this.units[n.by];
      const base = n.dmg ?? NADE.dmg * (by?.m.nadeDmg || 1);
      this.ev({ e: 'boom', by: n.by, x: r2(n.x), z: r2(n.z), ...(n.kind ? { kind: n.kind, s: r2(rad / NADE.radius) } : {}) });
      this.sound.push({ kind: 'shot', team: Math.floor(n.by / this.N), id: n.by, x: n.x, z: n.z });
      for (const e of this.units) {
        if (!e.alive || e.team === Math.floor(n.by / this.N)) continue;
        const d = Math.hypot(e.x - n.x, e.z - n.z);
        if (d > rad) continue;
        const B = bodyOf(e);
        if (!M.clearLine(n.x, 0.4, n.z, e.x, (B.b0 + B.b1) / 2, e.z) && !M.clearLine(n.x, 0.4, n.z, e.x, B.head, e.z)) continue;
        this.pending.push({ by: n.by, to: e.id, dmg: base * Math.pow(1 - d / rad, n.kind ? 0.6 : 1.3), part: 'body', gun: n.kind === 'chick' ? 'chick' : n.kind === 'self' ? 'boom' : 'he' });
      }
      // 重力井：普通手雷炸开后 1.2 秒内，把 8 米内的敌人往中心吸
      if (!n.kind && by?.m.gravity) { this.wells.push({ x: n.x, z: n.z, team: by.team, until: this.time + 1.2 }); this.ev({ e: 'hex', k: 'well', id: n.by, x: r2(n.x), z: r2(n.z) }); }
      // 子母雷：主雷炸开后往四周弹出 3 颗小雷，0.5 秒后再炸
      if (!n.kind && by?.m.cluster) for (let k = 0; k < 3; k++) {
        const a = k * 2.094 + this.rng() * 0.8, r = 2.6 + this.rng() * 1.2, p = { x: n.x + Math.cos(a) * r, z: n.z + Math.sin(a) * r };
        M.pushOut(p, 0.12);
        this.nades.push({ by: n.by, x: p.x, z: p.z, at: this.time + 0.5 + k * 0.08, kind: 'child', dmg: 60, radius: 3.8 });
        this.ev({ e: 'bomblet', by: n.by, o: [r2(n.x), r2(n.z)], land: [r2(p.x), r2(p.z)], tb: r2(0.5 + k * 0.08) });
      }
    }
  }

  applyDamage() {
    const killed = new Set();
    for (const p of this.pending) {
      const v = this.units[p.to];
      if (!v || !v.alive && !killed.has(v.id)) continue;
      const before = v.hp;
      if (before <= 0) continue;
      if (v.m.leap && v.air) continue;   // 腾空：人在空中不受伤害
      if (v.m.buddha && p.part !== 'head') p.dmg *= this.hexLv >= 4 ? 0.2 : 0.15;
      if (v.m.armor) p.dmg *= 1 - v.m.armor;   // 钢铁壁垒   // 不动明王
      if (v.weakT > 0) p.dmg *= 1.4;   // 八门遁甲的虚弱期
      if (this.hexLv >= 3 && this.ping[1 - v.team]?.[v.id] > this.time && p.gun !== 'bomb') p.dmg *= 1.2;   // 声呐标记：挨打 +20%
      const d = Math.min(before, p.dmg);
      v.hp -= p.dmg;
      v.tagT = this.R.tagTime; v.sinceHit = 0;
      const world = p.gun === 'bomb';   // C4 爆炸：不算任何人的伤害和击杀
      if (!world) this.stats[p.by].dmg += d;
      const att = this.units[p.by];
      if (att.m.leech && att.alive && att.team !== v.team) att.hp = Math.min(att.maxHp, att.hp + d * att.m.leech);   // 吸血鬼
      this.ev({ e: 'damage', by: p.by, to: p.to, dmg: Math.round(p.dmg), part: p.part, hp: Math.max(0, Math.ceil(v.hp)), ...(p.gun ? { gun: p.gun } : {}), ...(p.back ? { back: true } : {}) });
      if (this.hexLv >= 4 && att.team !== v.team && !world) {
        (v.hitBy ??= new Set()).add(att.id);
        if (att.m.grow && att.alive && !p.gun) this.addStack(att, 'grow', 1);   // 暴食成长：子弹每命中 +1 层
      }
      if (this.hexLv >= 3 && att.team !== v.team) {
        // 腾空：挨打自动起跳
        if (v.m.leap && v.hp > 0 && !v.air && this.time >= (v.leapCd || 0)) { v.leapCd = this.time + 1.6; v.air = true; v.vy = MOVE.jumpV * 1.4; v.crouch = 0; this.ev({ e: 'hex', k: 'leap', id: v.id }); }
        // 闪光连锁：子弹打中就闪，再传给 7 米内另一个敌人
        if (att.m.flashchain && !p.gun && this.time >= (att.flashCd || 0)) {
          att.flashCd = this.time + 3;
          const chain = [v.id];
          v.blindT = this.time + 1.5;
          const nx = this.units.filter(o => o.alive && o.team === v.team && o.id !== v.id && Math.hypot(o.x - v.x, o.z - v.z) < 7 && M.clearLine(v.x, 1.2, v.z, o.x, 1.2, o.z)).sort((a, b) => Math.hypot(a.x - v.x, a.z - v.z) - Math.hypot(b.x - v.x, b.z - v.z))[0];
          if (nx) { nx.blindT = this.time + 1.5; chain.push(nx.id); }
          this.ev({ e: 'hex', k: 'flash', id: att.id, ids: chain });
        }
      }
      if (v.hp <= 0 && !killed.has(v.id)) {
        killed.add(v.id);
        const by = this.units[p.by];
        if (!world) this.stats[p.by].kills++;
        if (p.part === 'head') this.stats[p.by].hs_kills++;
        this.stats[v.id].deaths++;
        if (!this.firstBlood && !world) { this.firstBlood = true; this.stats[p.by].first_kills++; }
        if (this.econ && by.team !== v.team && !world) this.money[p.by] = Math.min(ECON.max, this.money[p.by] + (ECON.kill[p.gun || by.gun] ?? 300));
        this.ev({ e: 'kill', by: p.by, id: v.id, head: p.part === 'head', gun: p.gun || by.gun, dist: r2(Math.hypot(by.x - v.x, by.z - v.z)), ...(p.back ? { back: true } : {}) });
        if (!world && this.bomb && v.id === this.bombS.carrier && this.bombS.state === 'carried') this.bombS.killer = p.by;
        if (by.m.streak && by.team !== v.team && this.stacks[p.by] < 8) { this.stacks[p.by]++; this.ev({ e: 'hex', k: 'streak', id: p.by, n: this.stacks[p.by] }); }
        if (this.hexLv >= 4 && !world && by.team !== v.team) {
          if (by.m.grow && by.alive) this.addStack(by, 'grow', 6);
          // 巨像觉醒：击杀或助攻（这回合打过他）都算
          for (const a of new Set([p.by, ...(v.hitBy || [])])) { const o = this.units[a]; if (o?.alive && o.team !== v.team && o.m.giant) this.addStack(o, 'giant', 1); }
        }
        if (!world && by.team !== v.team && by.alive) {
          if (by.m.rabbit) { this.rabbit[p.by]++; this.ev({ e: 'hex', k: 'rabbit', id: p.by, n: this.rabbit[p.by] }); }
          if (by.m.recycle) { by.maxHp += 35; by.hp = Math.min(by.maxHp, by.hp + 35); this.bonusHp[p.by] += 35; this.ev({ e: 'hex', k: 'recycle', id: p.by }); }
          // 咒灵操术：吸收对方一张自己没有的（会改体型、改武器的不吸）
          if (by.m.jjk && (by.jjkN || 0) < 2) {
            const own = this.aug[p.by], pool = this.aug[v.id].filter(a => !own.includes(a) && !['all', 'copy', 'twineng', 'jjk', 'titan', 'shrink', 'tankeng', 'basics'].includes(a));
            if (pool.length) {
              const a = pool[Math.floor(this.rng() * pool.length)], old = by.m;
              own.push(a); by.jjkN = (by.jjkN || 0) + 1;
              by.m = this.mods(p.by);
              const dh = by.m.hp - old.hp; by.maxHp += dh; by.hp = Math.max(1, Math.min(by.maxHp, by.hp + Math.max(0, dh))); by.nades += Math.max(0, by.m.nades - old.nades);
              this.ev({ e: 'hex', k: 'jjk', id: p.by, from: v.id, a });
            }
          }
        }
      }
    }
    for (const id of killed) {
      const v = this.units[id]; v.alive = false; v.hp = 0; v.vx = v.vz = 0; v.holdT = 0; v.hold = null; v.spin = 0;
      if (v.m.boom) { this.nades.push({ by: v.id, x: v.x, z: v.z, at: this.time + 0.3, kind: 'self', dmg: this.hexLv >= 3 ? 300 : 180, radius: this.hexLv >= 3 ? 7.5 : 6 }); this.ev({ e: 'hex', k: 'boom', id: v.id }); }
      if (v.m.phoenix && !v.reborn) { v.reborn = true; v.reviveAt = this.time + 2; v.phoenixNow = true; this.ev({ e: 'hex', k: 'phoenix_wait', id: v.id, at: r2(v.reviveAt) }); }
      else if (v.m.revive && !v.revived) { v.revived = true; v.reviveAt = this.time + 3; this.ev({ e: 'hex', k: 'revive_wait', id: v.id, at: r2(v.reviveAt) }); }
    }
  }

  frame() {
    // 每个人：x z yaw pitch hp 速度 标志位 弹药 离地高度 下蹲程度
    // 标志位：1 换弹 2 静步 4 开枪 8 被打减速 16 拿着匕首 32 拿着手雷 64 在空中 128 加特林在转
    const u = {};
    for (const v of this.units) {
      u[v.id] = v.alive
        ? [r2(v.x), r2(v.z), r3(v.yaw), r3(v.pitch), Math.ceil(v.hp), r2(Math.hypot(v.vx, v.vz)), (v.reloadT > 0 ? 1 : 0) | (v.walking ? 2 : 0) | (v.firedNow ? 4 : 0) | (v.tagT > 0 ? 8 : 0) | (v.holdT > 0 && v.hold === 'knife' ? 16 : 0) | (v.holdT > 0 && v.hold === 'nade' ? 32 : 0) | (v.air ? 64 : 0) | (v.spin > 0 ? 128 : 0) | (v.act === 'plant' ? 256 : 0) | (v.act === 'defuse' ? 512 : 0) | (v.m.invis && v.sinceShot > (this.hexLv >= 3 ? 0.8 : 1.2) ? 1024 : 0) | (v.octoT > 0 ? 2048 : 0) | (v.weakT > 0 ? 4096 : 0) | (v.blindT > this.time ? 8192 : 0) | (v.m.leap && v.air ? 16384 : 0), v.ammo, r2(v.y), r2(v.crouch)]
        : [r2(v.x), r2(v.z), r3(v.yaw), 0, 0, 0, 0, 0, 0, r2(v.crouch)];
      if (this.hex) u[v.id][10] = Math.ceil(v.maxHp);   // 海克斯：血量上限会涨
      if (this.hexLv >= 4) u[v.id][11] = r3(v.m.scale);   // 第四版：体型回合中途也会变
    }
    const f = { t: r2(this.time), u, vis: [[...this.vis[0]], [...this.vis[1]]] };
    if (this.bomb) { const b = this.bombS; f.bomb = [BSTATE[b.state], r2(b.x), r2(b.z), b.state === 'carried' ? b.carrier : -1, r2(b.state === 'planted' ? (b.defT > 0 ? b.defT / b.defNeed : 0) : b.plantT / BOMB.plant), b.state === 'planted' ? r2(b.at - this.time) : -1]; }
    if (this.chicks?.length) f.ck = this.chicks.filter(c => c.alive).map(c => [c.id, r2(c.x), r2(c.z), c.team, r3(Math.atan2(c.vz, c.vx))]);
    this.cur.frames.push(f);
  }

  checkRoundEnd() {
    // 复活甲还在读秒的人也算活着（不然队友全倒、他还没起来，回合就提前结束了）
    const aliveBy = [0, 1].map(t => this.units.filter(u => u.team === t && (u.alive || u.reviveAt > this.time)).length);
    let winner = null, why = null;
    if (this.bomb) {
      // 爆破：炸了 = T 赢；拆了 = CT 赢；CT 全灭 = T 赢；T 全灭且没下包 = CT 赢；没下包时间到 = CT 赢；下了包 T 全灭也要等 CT 拆
      const T = this.tTeam, C = 1 - T, st = this.bombS.state;
      if (st === 'exploded') { winner = T; why = 'bomb'; }
      else if (st === 'defused') { winner = C; why = 'defuse'; }
      else if (aliveBy[C] === 0) { winner = T; why = 'elim'; }
      else if (aliveBy[T] === 0 && st !== 'planted') { winner = C; why = 'elim'; }
      else if (st !== 'planted' && this.time >= this.R.roundTime - 1e-6) { winner = C; why = 'time'; }
    }
    else if (aliveBy[0] === 0 && aliveBy[1] === 0) { winner = -1; why = 'trade'; }
    else if (aliveBy[0] === 0) { winner = 1; why = 'elim'; }
    else if (aliveBy[1] === 0) { winner = 0; why = 'elim'; }
    else if (this.time >= this.R.roundTime - 1e-6) {
      why = 'time';
      if (aliveBy[0] !== aliveBy[1]) winner = aliveBy[0] > aliveBy[1] ? 0 : 1;
      else {
        const hp = [0, 1].map(t => this.units.filter(u => u.team === t).reduce((s, u) => s + Math.max(0, u.hp), 0));
        winner = hp[0] === hp[1] ? -1 : hp[0] > hp[1] ? 0 : 1;
      }
    }
    if (winner === null) return;
    if (winner >= 0) this.score[winner]++;
    this.cur.result = { winner, why, alive: aliveBy, score: this.score.slice(), time: this.time, ...(this.bomb ? { bomb: { state: this.bombS.state, site: this.bombS.site, planter: this.bombS.planter ?? null, defuser: this.bombS.state === 'defused' ? this.bombS.defuser : null, plantAt: this.bombS.plantAt ?? null } } : {}) };
    if (this.econ) {
      for (const t of [0, 1]) {
        let gain;
        if (winner === t) { gain = why === 'bomb' ? BOMB.reward.tBomb : why === 'defuse' ? BOMB.reward.ctDefuse : ECON.win; this.lossStreak[t] = 0; }
        else { if (winner === 1 - t) this.lossStreak[t]++; gain = Math.min(ECON.lossMax, ECON.lossBase + ECON.lossStep * Math.max(0, this.lossStreak[t] - 1)) + (this.bomb && t === this.tTeam && this.bombS.planted ? BOMB.reward.plant : 0); }
        for (let i = 0; i < this.N; i++) this.money[t * this.N + i] = Math.min(ECON.max, this.money[t * this.N + i] + gain);
      }
      this.cur.result.money = this.money.slice();
    }
    this.ev({ e: 'round_end', winner, why, score: this.score.slice() });
    if (this.score[0] >= this.R.winRounds || this.score[1] >= this.R.winRounds || this.round >= this.R.winRounds * 2 + 3) { this.over = true; return; }
    this.startRound();
  }

  // —— 爆破：C4 状态机 ——
  // bombS：{ state: carried|dropped|planted|defused|exploded, carrier, x, z, site, plantT, planter, at, defT, defNeed, defuser }
  bombInit() {
    this.tTeam = this.sides[0] === 0 ? 0 : 1;   // 西边出生的是 T
    const ids = this.units.filter(u => u.team === this.tTeam).map(u => u.id);
    let c = this.R.carrier?.(this.round, ids.slice());
    if (!ids.includes(c)) { const pool = ids.filter(id => this.units[id].gun !== 'sniper'); c = (pool.length ? pool : ids)[Math.floor(this.rng() * (pool.length || ids.length))]; }
    const u = this.units[c];
    this.bombS = { state: 'carried', carrier: c, x: u.x, z: u.z, site: null, plantT: 0, planter: null, at: 0, defT: 0, defNeed: BOMB.defuse, defuser: null, planted: false };
  }
  siteAt(x, z) {
    const S = M.TAC.bomb?.sites || {};
    for (const k in S) if (Math.hypot(x - S[k].x, z - S[k].z) <= S[k].r) return k;
    return null;
  }
  bombTick(act) {
    const b = this.bombS, dt = this.R.tick;
    for (const u of this.units) u.act = null;
    if (b.state === 'carried') {
      const u = this.units[b.carrier];
      if (!u.alive) {
        b.state = 'dropped'; b.carrier = -1; b.plantT = 0;
        this.ev({ e: 'bomb_drop', id: u.id, x: r2(b.x), z: r2(b.z), ...(b.killer != null ? { by: b.killer } : {}) });
      } else {
        b.x = u.x; b.z = u.z;
        const a = act[u.id] || {}, site = this.siteAt(u.x, u.z);
        if (a.plant && site && !u.air && Math.hypot(u.vx, u.vz) < 0.6) {
          if (b.plantT === 0) this.ev({ e: 'plant_start', id: u.id, site });
          b.plantT += dt; u.act = 'plant';
          if (b.plantT >= BOMB.plant - 1e-6) {
            Object.assign(b, { state: 'planted', site, planter: u.id, at: r2(this.time + BOMB.timer), plantAt: r2(this.time), planted: true, carrier: -1 });
            this.ev({ e: 'plant', id: u.id, site, x: r2(b.x), z: r2(b.z), at: b.at });
            this.sound.push({ kind: 'shot', team: u.team, id: u.id, x: u.x, z: u.z });
          }
        } else if (b.plantT > 0) { this.ev({ e: 'plant_abort', id: u.id, p: r2(b.plantT / BOMB.plant) }); b.plantT = 0; }
      }
      return;
    }
    if (b.state === 'dropped') {
      const t = this.units.filter(u => u.alive && u.team === this.tTeam && Math.hypot(u.x - b.x, u.z - b.z) <= BOMB.pickR).sort((p, q) => Math.hypot(p.x - b.x, p.z - b.z) - Math.hypot(q.x - b.x, q.z - b.z))[0];
      if (t) { b.state = 'carried'; b.carrier = t.id; b.killer = null; this.ev({ e: 'bomb_pick', id: t.id }); }
      return;
    }
    if (b.state !== 'planted') return;
    // 拆包：站在包旁边不动；中途动了 / 被打死就前功尽弃
    const cur = b.defuser != null ? this.units[b.defuser] : null;
    const ok = (u) => u && u.alive && u.team !== this.tTeam && (act[u.id] || {}).defuse && !u.air && Math.hypot(u.vx, u.vz) < 0.6 && Math.hypot(u.x - b.x, u.z - b.z) <= BOMB.useR;
    if (cur && !ok(cur)) { this.ev({ e: 'defuse_abort', id: cur.id, p: r2(b.defT / b.defNeed) }); b.defuser = null; b.defT = 0; }
    if (b.defuser == null) {
      const n = this.units.find(u => ok(u));
      if (n) { b.defuser = n.id; b.defT = 0; b.defNeed = n.kit ? BOMB.kitDefuse : BOMB.defuse; this.ev({ e: 'defuse_start', id: n.id, kit: !!n.kit, left: r2(b.at - this.time) }); }
    }
    if (b.defuser != null) {
      const u = this.units[b.defuser]; u.act = 'defuse'; b.defT += dt;
      if (b.defT >= b.defNeed - 1e-6) { b.state = 'defused'; this.ev({ e: 'defuse', id: u.id, kit: !!u.kit, left: r2(b.at - this.time - dt) }); return; }
    }
    if (this.time + dt >= b.at - 1e-6) {
      b.state = 'exploded';
      this.ev({ e: 'bomb_explode', x: r2(b.x), z: r2(b.z) });
      for (const e of this.units) {
        if (!e.alive) continue;
        const d = Math.hypot(e.x - b.x, e.z - b.z);
        if (d < BOMB.radius) this.pending.push({ by: b.planter, to: e.id, dmg: BOMB.dmg * Math.pow(1 - d / BOMB.radius, 1.4), part: 'body', gun: 'bomb' });
      }
    }
  }

  // —— 海克斯：选卡阶段（第 1/2/4/6/8 回合开始前）——
  // 结果记在 round.hex：{ offers: {id: [a,b,c]}, picks: {id: key}, gained: {id: [额外拿到的]} }
  hexPhase() {
    if (!pickRounds(this.hexLv).includes(this.round)) return { offers: null, picks: null, gained: null };
    const offers = {}, picks = {}, gained = {}, rerolled = {};
    const lineup = this.teams.flatMap(t => t.lineup);
    for (let id = 0; id < 2 * this.N; id++) {
      const gun = CHARS[lineup[id]].gun;
      let n = 0;
      offers[id] = dealOffer(this.seed, this.round, id, this.aug[id], this.hexLv);
      // 外部（真实 AI / 真人）可以通过 config.hexPick(id, offer, owned, round, 剩余刷新) 自己选；返回 'reroll' 是刷新；返回不在 offer 里的就按规则 bot 选
      let p = this.R.hexPick?.(id, offers[id], this.aug[id].slice(), this.round, this.rerolls[id]);
      while (true) {
        const ext = p === 'reroll' || offers[id].includes(p);
        const want = p === 'reroll' || (!ext && botReroll(this.seed, this.round, id, gun, offers[id], this.rerolls[id], this.hexLv, this.aug[id]));
        if (!want || this.rerolls[id] <= 0) break;
        this.rerolls[id]--; n++;
        (rerolled[id] ??= []).push(offers[id]);
        offers[id] = dealOffer(this.seed, this.round, id, this.aug[id], this.hexLv, n);
        p = this.R.hexPick?.(id, offers[id], this.aug[id].slice(), this.round, this.rerolls[id]);
      }
      if (!offers[id].includes(p)) p = botPick(this.seed, this.round, id, gun, offers[id], this.aug[id]);
      picks[id] = p;
    }
    const rng = makeRng(hashSeed(this.seed, 'hexextra', this.round));
    for (let id = 0; id < 2 * this.N; id++) {
      const own = this.aug[id], p = picks[id];
      own.push(p);
      const extra = [];
      const grab = (pool) => { pool = pool.filter(a => !own.includes(a)); if (pool.length) { const a = pool[Math.floor(rng() * pool.length)]; own.push(a); extra.push(a); } };
      if (p === 'all') { const golds = augKeys(this.hexLv).filter(a => AUGS[a].tier === 2); grab(golds); grab(golds); }
      if (p === 'twineng') for (const a of ['tankeng', 'shrink']) if (!own.includes(a)) { own.push(a); extra.push(a); }
      if (p === 'copy') {
        const enemy = [...Array(this.N).keys()].map(k => (1 - Math.floor(id / this.N)) * this.N + k).flatMap(e => this.aug[e]).filter(a => a !== 'copy' && a !== 'all');
        if (enemy.length) { grab(enemy); if (this.hexLv >= 3) grab(enemy); } else grab(augKeys(this.hexLv).filter(a => AUGS[a].tier === 2));
      }
      if (extra.length) gained[id] = extra;
    }
    return { offers, picks, gained, ...(this.hexLv >= 3 ? { rerolled, rerollsLeft: this.rerolls.slice() } : {}) };
  }
  // 每 tick：再生、生命链接、复活甲、爆破小鸡
  hexTick() {
    const dt = this.R.tick;
    for (const u of this.units) {
      if (u.alive && u.m.regen && u.sinceHit > 3 && u.hp < u.maxHp) u.hp = Math.min(u.maxHp, u.hp + u.m.regen * dt);
      if (!u.alive && u.reviveAt && this.time + dt >= u.reviveAt) {
        u.reviveAt = 0; u.alive = true; u.hp = 60; u.tagT = 0; u.reloadT = 0; u.ammo = this.magOf(u); u.y = 0; u.air = false;
        if (u.phoenixNow) {   // 凤凰核心：满血起身，脚下烧 3 秒
          u.phoenixNow = false; u.hp = u.maxHp; u.octoT = 0; u.weakT = 0;
          const V3 = this.hexLv >= 3; this.fires.push({ x: u.x, z: u.z, by: u.id, team: u.team, until: this.time + (V3 ? 4 : 3), next: this.time + 0.5 });
          for (const e of this.units) if (e.alive && e.team !== u.team && Math.hypot(e.x - u.x, e.z - u.z) < (V3 ? 12 : 9) && M.clearLine(u.x, 1, u.z, e.x, 1, e.z)) this.pending.push({ by: u.id, to: e.id, dmg: V3 ? 80 : 45, part: 'body', gun: 'fire' });   // 起身一圈火浪
          this.ev({ e: 'hex', k: 'phoenix', id: u.id });
        } else this.ev({ e: 'hex', k: 'revive', id: u.id });
      }
      if (!this.hex2) continue;
      // 八门遁甲：本队第一次看见 30 米内的敌人就爆种
      if (u.octoT > 0 && (u.octoT -= dt) <= 0) { u.maxHp -= u.octoHp; u.hp = Math.min(u.hp, u.maxHp); u.weakT = this.hexLv >= 3 ? 3 : 5; this.ev({ e: 'hex', k: 'octo_end', id: u.id }); }
      else if (u.weakT > 0) u.weakT -= dt;
      if (u.alive && u.m.octo && !u.octoUsed && [...this.vis[u.team]].some(i => Math.hypot(this.units[i].x - u.x, this.units[i].z - u.z) < 30)) {
        u.octoUsed = true; const V3 = this.hexLv >= 3; u.octoT = u.m.octoDur || (V3 ? 8 : 6); u.octoHp = u.m.octoHp || (V3 ? 200 : 100); u.maxHp += u.octoHp; u.hp += u.octoHp; this.ev({ e: 'hex', k: 'octo', id: u.id });
      }
    }
    if (this.hex2) {
      const t0 = this.time, t1 = this.time + dt;
      for (const u of this.units) {
        if (!u.alive) continue;
        // 军火补给：每 10 秒一颗雷，最多攒 3 颗
        if (u.m.nadegen && Math.floor(t1 / 10) > Math.floor(t0 / 10) && u.nades < 3) { u.nades++; this.ev({ e: 'hex', k: 'nadegen', id: u.id }); }
        // 声呐脉冲：每 6 秒标出最近的活着的敌人 1.5 秒
        const SP = this.hexLv >= 3 ? 4 : 6;
        if (u.m.sonar && Math.floor(t1 / SP) > Math.floor(t0 / SP)) {
          const e = this.units.filter(o => o.alive && o.team !== u.team).sort((a, b) => Math.hypot(a.x - u.x, a.z - u.z) - Math.hypot(b.x - u.x, b.z - u.z))[0];
          if (e) { this.ping[u.team][e.id] = t1 + (this.hexLv >= 3 ? 2 : 1.5); this.ev({ e: 'hex', k: 'sonar', id: u.id, to: e.id, d: r2(Math.hypot(e.x - u.x, e.z - u.z)) }); }
        }
      }
      // 重力井：每秒往中心拉 5 米（不穿墙）
      for (const w of this.wells) {
        if (t1 > w.until) continue;
        for (const e of this.units) {
          if (!e.alive || e.team === w.team) continue;
          const dx = w.x - e.x, dz = w.z - e.z, d = Math.hypot(dx, dz);
          if (d > 8 || d < 0.4) continue;
          const pull = this.hexLv >= 3 ? 7.5 : 5; e.x += dx / d * pull * dt; e.z += dz / d * pull * dt; M.pushOut(e, 0.3);
        }
      }
      // 凤凰火圈：5 米内的敌人每 0.5 秒烧 15
      for (const f of this.fires) {
        if (t1 > f.until || t1 < f.next) continue;
        f.next += 0.5;
        for (const e of this.units) if (e.alive && e.team !== f.team && Math.hypot(e.x - f.x, e.z - f.z) < 5) this.pending.push({ by: f.by, to: e.id, dmg: this.hexLv >= 3 ? 25 : 15, part: 'body', gun: 'fire' });
      }
    }
    // 生命链接：每满 10 秒，自己和最近的活着的队友 +30 上限（并回 30 血），攒下的上限整场保留
    const t0 = this.time, t1 = this.time + dt;
    if (Math.floor(t1 / 10) > Math.floor(t0 / 10)) for (const u of this.units) {
      if (!u.alive || !u.m.link) continue;
      const mate = this.units.filter(o => o !== u && o.alive && o.team === u.team).sort((a, b) => Math.hypot(a.x - u.x, a.z - u.z) - Math.hypot(b.x - u.x, b.z - u.z))[0];
      const lk = this.hexLv >= 3 ? 8 : 30; for (const o of [u, mate]) if (o) { o.maxHp += lk; o.hp += lk; this.bonusHp[o.id] += lk; }
      this.ev({ e: 'hex', k: 'link', id: u.id, to: mate ? mate.id : -1 });
    }
    // 爆破小鸡：三只分头各盯一个活着的敌人跑（4.2 米/秒），贴到 1.3 米内就炸（38 伤害、半径 2.6 米）；出发 22 秒后自己炸掉
    // （第一版 5 米/秒、55 伤害、都追最近的人：几乎每回合 11 秒就团灭一个人，太强）
    for (const c of this.chicks) {
      if (!c.alive) continue;
      c.age += dt;
      if (c.age < c.go) continue;
      const foes = this.units.filter(e => e.alive && e.team !== c.team);
      const tgt = foes.sort((a, b) => a.id - b.id)[c.id % Math.max(1, foes.length)];
      if (!tgt || c.age > c.go + 22 || Math.hypot(tgt.x - c.x, tgt.z - c.z) < 1.3) {
        c.alive = false;
        this.nades.push({ by: c.owner, x: c.x, z: c.z, at: this.time, kind: 'chick', dmg: this.hexLv >= 3 ? 28 : 38, radius: 2.6 });
        continue;
      }
      c.pathAge++;
      if (!c.path || !c.path.length || c.pathAge > 10) { c.pathAge = 0; c.path = M.findPath(c.x, c.z, tgt.x, tgt.z); }
      while (c.path.length && Math.hypot(c.path[0][0] - c.x, c.path[0][1] - c.z) < 0.15) c.path.shift();
      if (!c.path.length) continue;
      const dx = c.path[0][0] - c.x, dz = c.path[0][1] - c.z, l = Math.hypot(dx, dz) || 1;
      const x0 = c.x, z0 = c.z;
      c.x += dx / l * 4.2 * dt; c.z += dz / l * 4.2 * dt;
      M.pushOut(c, 0.15);
      c.vx = (c.x - x0) / dt; c.vz = (c.z - z0) / dt;
    }
  }

  // —— 经济：每回合开始前的购买阶段 ——
  // 全队一起定：手枪局 / 全起（全员买得起招牌枪，有钱的给队友发枪）/ 强起（买得起什么买什么）/ 经济局（存钱）
  // 活下来的人保留上回合的枪和没扔的雷；结果记在 round.buy：{ modes, loadout: {id: {gun, nades, money0, spent, kept, from}}, drops }
  buyPhase() {
    const P = ECON.price, prev = {}, first = this.round === 1 || (this.bomb && this.round === this.R.half + 1);
    for (const u of this.units || []) prev[u.id] = u;
    const loadout = {}, drops = [], modes = [];
    const cheap = (want) => want === 'shotgun' ? 'shotgun' : want === 'minigun' ? 'minigun' : 'smg';
    for (const T of this.teams) {
      const ids = [...Array(this.N).keys()].map(i => T.id * this.N + i);
      const want = (id) => this.bomb ? BOMB.gun(CHARS[T.lineup[id - T.id * this.N]].gun) : CHARS[T.lineup[id - T.id * this.N]].gun;
      for (const id of ids) {
        const p = prev[id], kept = !first && p?.alive;
        loadout[id] = { gun: kept ? p.gun : 'pistol', nades: kept ? p.nades : 0, money0: this.money[id], spent: 0, kept: !!kept && p.gun !== 'pistol' };
        if (this.bomb && kept && p.kit && this.sides[T.id] === 1) loadout[id].kit = true;
      }
      const L = (id) => loadout[id];
      const pay = (id, gun, payer = id) => { this.money[payer] -= P[gun]; L(payer).spent += P[gun]; L(id).gun = gun; if (payer !== id) { L(id).from = payer; drops.push({ from: payer, to: id, gun }); } };
      const needs = (id) => L(id).gun === 'pistol' || (L(id).gun !== want(id) && P[L(id).gun] < P[want(id)] && !L(id).kept);
      let mode;
      if (first) mode = 'pistol';
      else {
        const need = ids.reduce((s, id) => s + (needs(id) ? Math.min(P[want(id)], P.ar) : 0) + ECON.nade, 0);
        const total = ids.reduce((s, id) => s + this.money[id], 0);
        const mustWin = this.score[1 - T.id] >= this.R.winRounds - 1;
        mode = total >= need ? 'full' : (mustWin || total / this.N >= ECON.ecoBelow) ? 'force' : 'eco';
      }
      modes[T.id] = mode;
      if (mode === 'pistol') {
        for (const id of ids) {
          if (want(id) === 'deagle' && this.money[id] >= P.deagle) pay(id, 'deagle');
          else if (this.money[id] >= ECON.nade) { this.money[id] -= ECON.nade; L(id).spent += ECON.nade; L(id).nades = 1; }
        }
        continue;
      }
      if (mode !== 'eco') {
        // 先给自己买：招牌枪买得起就买；狙击手买不起大狙退一步买 AK；强起再退到冲锋枪 / 沙鹰
        for (const id of ids) {
          if (L(id).kept && L(id).gun !== want(id) && P[want(id)] > P[L(id).gun] && this.money[id] >= P[want(id)] + ECON.nade) { pay(id, want(id)); L(id).kept = false; L(id).upgraded = true; continue; }
          if (!needs(id)) continue;
          const m = this.money[id], order = mode === 'full' ? [want(id), 'ar'] : [want(id), 'ar', cheap(want(id)), 'deagle'];
          const g = order.find(g => P[g] <= m && P[g] > P[L(id).gun === 'pistol' ? 'pistol' : L(id).gun]);
          if (g) pay(id, g);
        }
        // 发枪：还拿着手枪的人，由队里最有钱的人掏钱买（全起：AK 或招牌枪；强起：冲锋枪）
        for (const id of ids) {
          if (L(id).gun !== 'pistol') continue;
          const rich = ids.filter(o => o !== id).sort((a, b) => this.money[b] - this.money[a])[0];
          const opts = mode === 'full' ? [want(id), 'ar'] : [cheap(want(id)), 'deagle'];
          const g = opts.find(g => P[g] <= this.money[rich] - (mode === 'full' ? ECON.nade : 0));
          if (g) pay(id, g, rich);
        }
        for (const id of ids) {
          if (L(id).gun !== 'pistol') continue;
          const g = [cheap(want(id)), 'deagle'].find(g => P[g] <= this.money[id]);
          if (g) pay(id, g);
        }
      } else {
        // 经济局：只有招牌枪是沙鹰的、钱多出一截的，掏一把沙鹰
        for (const id of ids) if (L(id).gun === 'pistol' && want(id) === 'deagle' && this.money[id] >= P.deagle + 1800) pay(id, 'deagle');
      }
      for (const id of ids) if (L(id).nades < 1 && mode !== 'eco' && this.money[id] >= ECON.nade) { this.money[id] -= ECON.nade; L(id).spent += ECON.nade; L(id).nades = 1; }
      // 爆破：CT 有钱就买拆弹钳（拆包 10 秒 → 5 秒）
      if (this.bomb && this.sides[T.id] === 1 && mode !== 'eco') for (const id of ids) if (!L(id).kit && this.money[id] >= BOMB.kit) { this.money[id] -= BOMB.kit; L(id).spent += BOMB.kit; L(id).kit = true; }
    }
    return { modes, loadout, drops, money: this.money.slice() };
  }

  replay() {
    return {
      version: 'cs1', seed: this.seed, map: M.mapInfo(), rules: this.R, weapons: WEAPONS, hitbox: HITBOX,
      teams: this.teams.map(t => ({ name: t.name, lineup: t.lineup })),
      rounds: this.rounds, score: this.score, stats: Object.values(this.stats),
      winner: this.score[0] === this.score[1] ? -1 : this.score[0] > this.score[1] ? 0 : 1,
    };
  }
}
