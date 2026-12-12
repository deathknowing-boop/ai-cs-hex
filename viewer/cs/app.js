// CS 模式画面：同一份引擎（cs/engine）在浏览器里跑。
//   观战  cs.html?seed=7&A=feiyu,doubao,grok&B=gpt,claude,kimi   整场先算完，画面是时间 T 的纯函数（可逐帧录屏）
//   真人  cs.html?mode=play&me=feiyu                              你控制 A 队 1 号，其余 5 人是 AI，20 tick 实时
//   录屏  …&record=1&name=xx&fps=30&from=秒&to=秒&w=1920&h=1080    逐帧 POST 到 tools/serve.py
//   读回放 …&r=../out/cs_demo.json
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Sim } from '../../cs/engine/sim.mjs';
import { create as tacticBot } from '../../cs/bots/tactic.mjs';
import { PLAN_NAME } from '../../cs/bots/bomb_brain.mjs';
import * as MAP from '../../cs/engine/map.mjs';
import { CHARS, WEAPONS, RULES, STYLE } from '../../cs/engine/config.mjs';
import { AUGS, TIER_CN, pickRounds, dealOffer, descOf, CAT, REROLLS, ROMAN, lvOfAug } from '../../cs/engine/hex.mjs';
import { buildWorld, loadModels } from './world.js';
import { buildDust } from './world_dust.js';
import { makeGun, makeKnife, makeNade, gunKind, KIND_CN, GUN_MATS } from './guns.js';

const Q = new URLSearchParams(location.search);
const PLAY = Q.get('mode') === 'play';
const REC = Q.has('record');
const FPS = +(Q.get('fps') || 30);
const RW = +(Q.get('w') || 1280), RH = +(Q.get('h') || 720);
if (REC) document.body.classList.add('rec');
if (PLAY) document.body.classList.add('play');
const TEAM_COL = ['#5ee6c8', '#ffa64d'];
const TEAM_HEX = [0x5ee6c8, 0xffa64d];
const GUN_CN = { pistol: '手枪', ar: '步枪', sniper: '狙击', shotgun: '霰弹', smg: '冲锋枪', deagle: '沙鹰', minigun: '加特林' };
const MAP_Q = new URLSearchParams(location.search).get('map') || 'tokyo';   // 地图：tokyo 新东京（夜）/ dust 沙城（白天）
const HEX_ON = new URLSearchParams(location.search).get('hex') === '1';   // 海克斯大乱斗（自带经济）
const DMG_NUM = new URLSearchParams(location.search).has('dmg') ? new URLSearchParams(location.search).get('dmg') === '1' : HEX_ON;   // 伤害数字
const BOMB_Q = Q.get('bomb') === '1';   // 经典竞技（爆破）：包、包点、下包 / 拆包、战术板
const ECON_ON = new URLSearchParams(location.search).get('econ') === '1' || HEX_ON || BOMB_Q;
const INTRO = ECON_ON ? 4.5 : 2.0, OUTRO = 3.2, FINAL = 6.0;
// 真实 AI 选卡的原话（&says=局目录/says.json：{回合: {id: {say, fb}}}），在选卡板和变身花字下面显示，标「局内原话」
const SAYS = Q.get('says') ? await (await fetch(Q.get('says'))).json().catch(() => null) : null;
const sayOf = (r, id) => SAYS?.[r.round]?.[id] || null;
const HEX_IN = SAYS ? 9.0 : 6.4;   // 选卡回合：开场先放 6.4 秒海克斯选卡（有原话时 9 秒，留阅读时间），再接买枪
const TAC_IN = +(Q.get('tacin') || 7.5);   // 爆破：每回合开场先放战术板（两队的战术和分工）
const introOf = (r) => INTRO + (r?.hex?.offers ? HEX_IN : 0) + (BOMB_ON ? TAC_IN : 0);
const tick = RULES.tick;
const msg = document.getElementById('msg');
const say = (s) => { msg.textContent = s; msg.style.display = s ? '' : 'none'; };

// ---------- 对局数据 ----------
const FIVE = Q.get('n') === '5';   // ?n=5：5v5（默认阵容见下）
const A = (Q.get('A') || (FIVE ? 'feiyu,doubao,qwen,glm,grok' : 'feiyu,doubao,grok')).split(','), B = (Q.get('B') || (FIVE ? 'gpt,claude,gemini,kimi,minimax' : 'gpt,claude,kimi')).split(',');
const nameA = Q.get('nameA') || teamName(A), nameB = Q.get('nameB') || teamName(B);
function teamName(l) { return l.map(c => CHARS[c]?.name || c).join(' · '); }
let sim = null, bots = null, human = null, makeSim = null, pickWait = null; const hexChoice = {}, hexRe = {};   // hexRe[回合] = 这回合真人刷新了几次
const HEX_LV = +(new URLSearchParams(location.search).get('hexv') || 4);   // 真人模式的卡池版本（3 = 全部卡 + 刷新；4 = 卡能升级 + 越打越大）
const reLeft = () => (HEX_LV >= 3 ? REROLLS : 0) - Object.values(hexRe).reduce((a, b) => a + b, 0);
let match;   // { teams, rounds, score, stats, over }
if (PLAY) {
  const me = Q.get('me') || 'feiyu';
  const mine = [me, ...A.filter(c => c !== me)].slice(0, Math.min(5, A.length));
  const seed = +(Q.get('seed') || Date.now() % 100000);
  // 海克斯：你自己选卡。第 1 回合的卡在开局菜单前选（选完按同一种子重建对局）；之后每个选卡回合，回合结束时先停住，选完再开下一回合
  makeSim = () => {
    const calls = {};   // 引擎每发一次牌问一次：前 hexRe[round] 次回答「刷新」，之后回答选中的卡
    sim = new Sim({ seed, teams: [{ name: '你的队', lineup: mine }, { name: nameB, lineup: B }], humans: [0], config: { econ: ECON_ON, hex: HEX_ON, hex2: HEX_ON && HEX_LV >= 2, hex3: HEX_ON && HEX_LV >= 3, hex4: HEX_ON && HEX_LV >= 4, bomb: BOMB_Q, map: MAP_Q, bigSize: FIVE, hexPick: (id, offer, owned, round) => { if (id !== 0 || hexChoice[round] == null) return undefined; const c = calls[round] = (calls[round] || 0) + 1; return c <= (hexRe[round] || 0) ? 'reroll' : hexChoice[round]; } } });
    bots = [tacticBot(sim.startInfo(0), { style: 'mixed' }), tacticBot(sim.startInfo(1), { style: Q.get('style') || 'mixed' })];
    if (HEX_ON) {
      const orig = sim.startRound.bind(sim);
      sim.startRound = () => { const R = sim.round + 1; if (pickRounds(HEX_LV).includes(R) && hexChoice[R] == null) { pickWait = { round: R, seed, owned: sim.aug[0].slice(), offer: dealOffer(seed, R, 0, sim.aug[0], HEX_LV), resume: orig }; return; } orig(); };
    }
  };
  makeSim();
  if (HEX_ON) pickWait = { round: 1, seed, owned: [], offer: dealOffer(seed, 1, 0, [], HEX_LV), first: true };
  match = { teams: sim.teams.map(t => ({ name: t.name, lineup: t.lineup })), get rounds() { return sim.rounds; }, get score() { return sim.score; }, get stats() { return Object.values(sim.stats); }, get over() { return sim.over; } };
  human = { id: 0, yaw: 0, pitch: 0, keys: {}, fire: false, scope: false, reloadReq: false, locked: false };
} else if (Q.get('r')) {
  match = await (await fetch(Q.get('r'))).json();
  MAP.useMap(match.map?.name || 'tokyo');
} else {
  const s = new Sim({ seed: +(Q.get('seed') || 7), teams: [{ name: nameA, lineup: A }, { name: nameB, lineup: B }], config: { econ: ECON_ON, hex: HEX_ON, hex2: HEX_ON && HEX_LV >= 2, hex3: HEX_ON && HEX_LV >= 3, hex4: HEX_ON && HEX_LV >= 4, bomb: BOMB_Q, map: MAP_Q, bigSize: FIVE } });
  const b = [tacticBot(s.startInfo(0), { style: Q.get('sa') || 'mixed' }), tacticBot(s.startInfo(1), { style: Q.get('sb') || 'mixed' })];
  let guard = 0;
  while (!s.over && guard++ < 100000) s.step([0, 1].map(t => b[t](s.observe(t))));
  match = s.replay();
}
for (const t of match.teams) if (!t.name || t.name.length <= 2) t.name = teamName(t.lineup);   // 批跑存的队名只有 A / B
const lineup = match.teams.flatMap(t => t.lineup);
const charOf = (id) => CHARS[lineup[id]];
const NT = match.teams[0].lineup.length;   // 每队人数（3 或 5）
const teamOf = (id) => id < NT ? 0 : 1;
const BOMB_ON = BOMB_Q || !!match.rules?.bomb;
let CUR_SIDES = [0, 1];   // 本回合每队在哪边（0 = 西边出生 = T）
const sideOf = (id) => BOMB_ON ? CUR_SIDES[teamOf(id)] : teamOf(id);
const tTeamOf = (r) => (r?.sides?.[0] ?? 0) === 0 ? 0 : 1;
const gunCN = (id, g) => KIND_CN[gunKind(g ?? units[id]?.gun ?? charOf(id).gun, sideOf(id))];   // 真实枪名：T 方 AK、CT 方 M4

// ---------- 渲染器 ----------
const glCanvas = document.getElementById('gl');
const hud = document.getElementById('hud');
const ctx = hud.getContext('2d');
const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: REC, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setPixelRatio(REC ? 1 : Math.min(1.5, devicePixelRatio));
const scene = new THREE.Scene();
const DAY = MAP.MAP_NAME === 'dust';   // 沙城：白天、明亮
const SKY = DAY ? 0x9cc8ea : 0x0b0f1c;
if (DAY) {
  const c = document.createElement('canvas'); c.width = 4; c.height = 256; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#4f93d6'); gr.addColorStop(0.55, '#9cc8ea'); gr.addColorStop(1, '#efe2c8'); g.fillStyle = gr; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; scene.background = t;
  scene.fog = new THREE.Fog(0xe8dcc4, 55, 150);
} else { scene.background = new THREE.Color(SKY); scene.fog = new THREE.FogExp2(SKY, 0.011); }
scene.add(DAY ? new THREE.HemisphereLight(0xdcecff, 0xc9a777, 1.5) : new THREE.HemisphereLight(0x8ea4d8, 0x2a2230, 1.4));
const moon = DAY ? new THREE.DirectionalLight(0xfff0d8, 3.2) : new THREE.DirectionalLight(0xb8c4ff, 1.5);
moon.position.set(DAY ? -22 : -14, DAY ? 38 : 30, DAY ? 16 : 10); moon.target.position.set(0, 0, 0);
moon.castShadow = true;
moon.shadow.mapSize.set(2048, 2048);
Object.assign(moon.shadow.camera, { left: -40, right: 40, top: 30, bottom: -30, near: 1, far: 80 });
moon.shadow.bias = -0.0004; moon.shadow.normalBias = 0.03;
scene.add(moon, moon.target);
const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.08, 220);
// 跟着镜头走的一盏弱补光：夜景里人物不至于一团黑
const fill = new THREE.PointLight(0xc8d4ff, DAY ? 1.5 : 6, 9, 1.4); scene.add(fill);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(RW, RH), DAY ? 0.12 : 0.45, 0.5, DAY ? 0.95 : 0.88);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = REC ? RW : innerWidth, h = REC ? RH : innerHeight;
  renderer.setSize(w, h, false); composer.setSize(w, h);
  glCanvas.style.width = hud.style.width = REC ? RW + 'px' : '100%';
  glCanvas.style.height = hud.style.height = REC ? RH + 'px' : '100%';
  const dpr = REC ? 1 : Math.min(2, devicePixelRatio);
  hud.width = w * dpr; hud.height = h * dpr;
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
resize(); addEventListener('resize', resize);

// ---------- 加载 ----------
say('加载场景…');
const loader = new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
const MD = await loadModels(loader, undefined, p => say(`加载场景 ${Math.round(p * 100)}%`));
const map = MAP.mapInfo();
if (DAY) buildDust(scene, map, { quality: 1 }); else buildWorld(scene, map, MD, { quality: 1 });
document.title = `AI ${NT}v${NT} · ${map.title}`;
say('加载角色…');
const gltfs = {};
// skin=2：换「Tripo 使用方法」对话做的新模型（新东京 mod 同款：更二次元、Mixamo 65 骨）。
// 新模型自带 idle / walk / run（部分）/ cry；射击、跑从动作库 nt2_anim.glb 借（同一套 Mixamo 骨架，按静止姿势差修正旋转）。
const SKIN2 = Q.get('skin') === '2' || (PLAY && Q.get('skin') !== '1');   // 真人试玩默认用新模型（?skin=1 回旧模型）
// 12-12：补上 anime-char-lab 12-11 用同一套 Tripo 做法出的 6 位成年猫娘（Kimi、GLM、千问、豆包、GPT、Grok）；MiniMax 还没有，照旧用 tp_dfy
const NEW_MODEL = { feiyu: { f: 'nt2_feiyu', matte: 0.35 }, claude: { f: 'nt2_claude' }, gemini: { f: 'nt2_gemini' },
  kimi: { f: 'nt2_kimi' }, glm: { f: 'nt2_glm' }, qwen: { f: 'nt2_qwen' }, doubao: { f: 'nt2_doubao' }, gpt: { f: 'nt2_gpt' }, grok: { f: 'nt2_grok' } };
const isNew = c => SKIN2 && !!NEW_MODEL[c];
const GLOW = +(Q.get('glow') ?? 0.3), HEAD_LEVEL = +(Q.get('headlevel') ?? 0.85), HEAD_ALL = Q.has('headlevel');   // 带 headlevel 参数时旧模型也摆正头（公平对比）
await Promise.all([...new Set(lineup)].map(async c => { gltfs[c] = await loader.loadAsync(isNew(c) ? `./models/${NEW_MODEL[c].f}.glb` : `./models/tp_dfy_${c}_m.glb`); }));
if (lineup.some(isNew)) {
  // 动作库：新东京 mod 的 CS 动作（shoot / run）；倒地借旧模型的 fall（新模型只有站着哭的 cry）
  const [lib, old] = await Promise.all([loader.loadAsync('./models/nt2_anim.glb'), loader.loadAsync('./models/tp_dfy_feiyu_m.glb')]);
  const restOf = sc => { const r = {}; sc.traverse(n => { if (/^mixamorig/.test(n.name)) r[n.name] = n.quaternion.clone(); }); return r; };
  const RESTS = new Map([[lib, restOf(lib.scene)], [old, restOf(old.scene)]]);
  const hipY = sc => { let y = 1; sc.traverse(n => { if (/^mixamorigHips$/.test(n.name)) y = n.position.y; }); return y; };
  let tgt = null;
  const retarget = (src, clip, rest, name) => {
    const libRest = RESTS.get(src);
    const tracks = [];
    for (const t of clip.tracks) {
      const [bone, prop] = t.name.split('.');
      if (prop === 'position' && /Hips$/.test(bone) && src === old) {   // 倒地要带髋部下沉：按两边髋高比例缩放
        const nt = t.clone(), k = hipY(tgt) / hipY(old.scene); for (let i = 0; i < nt.values.length; i++) nt.values[i] *= k; tracks.push(nt); continue;
      }
      if (prop !== 'quaternion' || !rest[bone] || !libRest[bone]) continue;
      const nt = t.clone(), fix = rest[bone].clone().multiply(libRest[bone].clone().invert()), q = new THREE.Quaternion(), v = nt.values;
      for (let i = 0; i < v.length; i += 4) { q.set(v[i], v[i + 1], v[i + 2], v[i + 3]).premultiply(fix); v[i] = q.x; v[i + 1] = q.y; v[i + 2] = q.z; v[i + 3] = q.w; }
      tracks.push(nt);
    }
    // 髋部位置用目标模型自己 idle 第一帧（只借旋转）
    return new THREE.AnimationClip(name, clip.duration, tracks);
  };
  for (const c of new Set(lineup.filter(isNew))) {
    const g = gltfs[c]; tgt = g.scene; const rest = restOf(g.scene), own = n => g.animations.find(a => a.name === n);
    const lc = n => lib.animations.find(a => a.name === n);
    const ren = (clip, n) => { const k = clip.clone(); k.name = n; return k; };
    g.animations = [ren(own('idle'), 'idle'), ren(own('walk'), 'walk'), own('run') ? ren(own('run'), 'run') : retarget(lib, lc('run'), rest, 'run'), retarget(lib, lc('shoot'), rest, 'shoot'), retarget(old, old.animations.find(a => a.name === 'fall'), rest, 'fall')];
    // Tripo PBR 在冷光下皮肤发灰：去金属、加粗糙、底色贴图微自发光；头发去塑料反光（同新东京 mod 的 glow / matte）
    g.scene.traverse(n => { if (n.isMesh) for (const m of [].concat(n.material)) {
      if (!m || !('emissive' in m)) continue;
      m.metalness = 0; m.roughness = Math.max(m.roughness ?? 1, 0.75);
      if (m.map && GLOW > 0) { m.emissiveMap = m.map; m.emissive.setRGB(1, 1, 1); m.emissiveIntensity = GLOW; }
      if (NEW_MODEL[c].matte) { m.roughnessMap = null; m.metalnessMap = null; m.roughness = 1; m.envMapIntensity = NEW_MODEL[c].matte; }
      m.needsUpdate = true;
    } });
  }
}

// ---------- 角色 ----------
const GUN_MODEL = { ar: 'gun-plasma', sniper: 'gun-rail', shotgun: 'gun-shock', smg: 'gun-arc' };
const GUN_LEN = { ar: 0.85, sniper: 1.15, shotgun: 0.8, smg: 0.62, deagle: 0.3 };
const GUN_Y = +(new URLSearchParams(location.search).get('guny') ?? 0.035);
// 枪口火焰贴图：一头尖的火舌
const flameTex = (() => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 128; const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 110, 2, 32, 90, 90); g.addColorStop(0, 'rgba(255,250,220,1)'); g.addColorStop(0.25, 'rgba(255,200,90,.95)'); g.addColorStop(0.6, 'rgba(255,120,30,.5)'); g.addColorStop(1, 'rgba(255,80,0,0)');
  x.fillStyle = g; x.beginPath(); x.moveTo(32, 0); x.quadraticCurveTo(58, 80, 40, 128); x.lineTo(24, 128); x.quadraticCurveTo(6, 80, 32, 0); x.fill();
  return new THREE.CanvasTexture(c);
})();
const flameMat = new THREE.MeshBasicMaterial({ map: flameTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
const flameGeo = (() => { const g = new THREE.PlaneGeometry(0.16, 0.42); g.translate(0, 0.2, 0); g.rotateX(Math.PI / 2); return g; })();
const ANIMS = ['idle', 'walk', 'run', 'shoot', 'fall'];
let RUN_RATE = +(new URLSearchParams(location.search).get('runrate') ?? 1.75);
let AIM_T = +(new URLSearchParams(location.search).get('aimt') ?? 0.35);
function fitGun(src, len) {
  const o = src.clone(true); o.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(o), sz = bb.getSize(new THREE.Vector3());
  const s = len / Math.max(sz.x, sz.z); o.scale.multiplyScalar(s); o.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(o), c = b2.getCenter(new THREE.Vector3());
  o.position.sub(c);
  // 枪管朝 +z
  const g = new THREE.Group(); g.add(o);
  if (sz.x > sz.z) g.rotation.y = Math.PI / 2;
  return g;
}
const units = lineup.map((c, id) => {
  const team = teamOf(id);
  const root = new THREE.Group(); scene.add(root);
  const model = cloneSkinned(gltfs[c].scene);
  model.traverse(n => { if (n.isMesh) { n.castShadow = true; n.frustumCulled = false; } });
  model.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(model), sz = bb.getSize(new THREE.Vector3());
  const s = 1.74 / Math.max(sz.y, 1e-3);
  model.scale.multiplyScalar(s); model.position.y -= bb.min.y * s;
  const body = new THREE.Group(); body.add(model); root.add(body);
  const mixer = new THREE.AnimationMixer(model);
  const actions = {};
  // 下身走跑 + 上身固定持枪（射击动作的上身轨道），手和枪对得上，不会穿模
  const UPPER = /(Spine|Neck|Head|Shoulder|Arm|Hand)/;
  const src = n => gltfs[c].animations.find(a => a.name === n) || gltfs[c].animations.find(a => a.name === 'idle');
  for (const n of ANIMS) {
    let clip = src(n);
    if (n === 'idle' || n === 'walk' || n === 'run') { clip = clip.clone(); clip.name = n + '_low'; clip.tracks = clip.tracks.filter(k => !UPPER.test(k.name)).map(k => {
      // 去掉根运动：髋部水平位置钉在第一帧（不然跑起来人会离开脚下的圈）
      if (!/Hips\.position$/.test(k.name)) return k;
      k = k.clone(); const v = k.values;
      const h0 = src('idle').tracks.find(q => /Hips\.position$/.test(q.name))?.values || v;
      for (let i = 0; i < v.length; i += 3) { v[i] = h0[0]; v[i + 2] = h0[2]; }
      return k;
    }); }
    const a = mixer.clipAction(clip); a.play(); a.setEffectiveWeight(0); actions[n] = a;
    if (n === 'fall') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
  }
  { const up = src('shoot').clone(); up.name = 'aim_up'; up.tracks = up.tracks.filter(k => UPPER.test(k.name)); const a = mixer.clipAction(up); a.play(); a.setEffectiveWeight(0); actions.aim = a; }
  let hand = null; model.traverse(n => { if (!hand && /RightHand$/.test(n.name)) hand = n; });
  let spine = null; model.traverse(n => { if (!spine && /Spine1$/.test(n.name)) spine = n; });
  let headBone = null; model.traverse(n => { if (!headBone && /Head$/.test(n.name)) headBone = n; });
  const gun = charOf(id).gun;
  const pivot = new THREE.Group(); pivot.position.set(-0.2, 1.28, 0.05); body.add(pivot);
  const gunObj = makeGun(gunKind(gun, team)); gunObj.position.set(0, GUN_Y, 0.02); pivot.add(gunObj);
  const muzzle = gunObj.getObjectByName('muzzle'), eject = gunObj.getObjectByName('eject');
  const barrels = gunObj.getObjectByName('barrels');
  const knifeObj = makeKnife(); knifeObj.scale.setScalar(1.3); knifeObj.visible = false; pivot.add(knifeObj);
  const nadeObj = makeNade(); nadeObj.visible = false; nadeObj.position.set(0, 0.02, 0.03); pivot.add(nadeObj);
  const bone = (re) => { let b = null; model.traverse(n => { if (!b && re.test(n.name)) b = n; }); return b; };
  const legs = { lu: bone(/LeftUpLeg$/), ll: bone(/LeftLeg$/), ru: bone(/RightUpLeg$/), rl: bone(/RightLeg$/), lf: bone(/LeftFoot$/), rf: bone(/RightFoot$/), hips: bone(/Hips$/), sp0: bone(/Spine$/), rarm: bone(/RightArm$/), rfa: bone(/RightForeArm$/), rh: bone(/RightHand$/), larm: bone(/LeftArm$/), lfa: bone(/LeftForeArm$/), lh: bone(/LeftHand$/), htop: bone(/HeadTop_End$/) };
  // 枪口火焰：两片交叉的长条火光，挂在枪口上
  const flame = new THREE.Group(); flame.visible = false; muzzle.add(flame);
  for (const rz of [0, Math.PI / 2]) { const m = new THREE.Mesh(flameGeo, flameMat); m.rotation.z = rz; flame.add(m); }
  // 脚下一圈队伍色（很淡，只为分清敌我）
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.42, 32), new THREE.MeshBasicMaterial({ color: TEAM_HEX[team], transparent: true, opacity: 0.55, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; root.add(ring);
  if (legs.lu && legs.ll && legs.lf) { model.updateMatrixWorld(true); const w = o => o.getWorldPosition(new THREE.Vector3()); legs.thigh = w(legs.lu).distanceTo(w(legs.ll)); legs.shin = w(legs.ll).distanceTo(w(legs.lf)); legs.ankle = Math.min(w(legs.lf).y, w(legs.rf).y); }
  legs.rest = [legs.lu, legs.ll, legs.ru, legs.rl, legs.lf, legs.rf].filter(Boolean).map(b => [b, b.quaternion.clone()]);
  const U0 = { id, c, team, isNew: isNew(c), gun, kind: gunKind(gun, team), root, body, model, mixer, actions, spine, hand, pivot, muzzle, eject, flame, gunObj, headBone, ring, barrels, knifeObj, nadeObj, legs, guns: { [gunKind(gun, team)]: gunObj } };
  captureStand(U0); return U0;
});
// 换枪（经济模式：每回合按购买结果）
function equip(U, gun) {
  const kind = gunKind(gun, BOMB_ON ? CUR_SIDES[U.team] : U.team);
  if (U.gun === gun && U.kind === kind) return;
  let g = U.guns[kind];
  if (!g) { g = makeGun(kind); g.position.set(0, GUN_Y, 0.02); U.pivot.add(g); U.guns[kind] = g; }
  U.gunObj.visible = false;
  U.gun = gun; U.kind = kind; U.gunObj = g; g.visible = true;
  U.muzzle = g.getObjectByName('muzzle'); U.eject = g.getObjectByName('eject'); U.barrels = g.getObjectByName('barrels');
  U.muzzle.add(U.flame);
}
function applyLoadout(r) {
  if (BOMB_ON && r?.sides) CUR_SIDES = r.sides;
  for (const U of units) equip(U, PLAY ? sim.units[U.id].gun : r?.buy ? r.buy.loadout[U.id].gun : charOf(U.id).gun);
}

// ---------- 时间线 ----------
// 每回合：开场（停在第 0 帧）→ 对局 → 收尾（停在最后一帧）；最后总结
// 名场面击杀放慢：击杀前 0.7 秒到后 0.5 秒按 SLOW 倍速播
const SLOWMO = !PLAY && Q.get('slowmo') !== '0', SLOW = +(Q.get('slow') || 0.3);
// 12-12：deadhold= 死后镜头停留的 tick 数（默认 24 = 1.2 秒）；slowby= 只慢放这几个人的击杀（逗号分隔的席位号），给精选回放用
const DEADHOLD = +(Q.get('deadhold') || 24), SLOWBY = Q.get('slowby') ? Q.get('slowby').split(',').map(Number) : null;
function slowWindows(r) {
  if (!SLOWMO) return [];
  const last = (r.frames.length - 1) * tick;
  const kills = r.events.filter(e => e.e === 'kill');
  const W = [];
  kills.forEach((k, idx) => {
    const multi = kills.some(o => o !== k && o.by === k.by && o.t < k.t && k.t - o.t < 3.5);
    const final = idx === kills.length - 1 && last - k.t < 1.5;
    // 连杀：同一人本回合第 2 杀起是爆头、或第 3 杀起，都放慢（决胜局一人带走三个，三杀都要有特写）
    const nth = kills.filter(o => o.by === k.by && o.t <= k.t).length, streak = (nth >= 2 && k.head) || nth >= 3;
    const nice = k.gun === 'knife' || k.gun === 'he' || (k.gun === 'minigun' && k.dist < 12) || (k.head && k.dist > 16) || ((k.gun === 'deagle' || k.gun === 'pistol') && k.head) || (k.gun === 'sniper' && k.dist > 18) || (k.gun === 'shotgun' && k.dist < 6) || multi || streak || final;
    if (SLOWBY) { if (!SLOWBY.includes(k.by)) return; } else if (!nice) return;
    const t0 = Math.max(0, k.t - 0.7), t1 = Math.min(last, k.t + 0.5);
    const p = W[W.length - 1];
    if (p && t0 <= p.t1) { p.t1 = Math.max(p.t1, t1); p.kills.push(k); } else W.push({ t0, t1, kills: [k] });
  });
  return W;
}
function warpPieces(r, W) {
  const last = (r.frames.length - 1) * tick, P = []; let v = 0, t = 0;
  for (const w of W) {
    if (w.t0 > t) { P.push({ v0: v, t0: t, t1: w.t0, rate: 1 }); v += w.t0 - t; }
    P.push({ v0: v, t0: w.t0, t1: w.t1, rate: SLOW, win: w }); v += (w.t1 - w.t0) / SLOW; t = w.t1;
  }
  if (last > t) { P.push({ v0: v, t0: t, t1: last, rate: 1 }); v += last - t; }
  return { P, dur: v };
}
function warpT(seg, v) {   // 片内时间 → 回合时间
  const P = seg.pieces; let p = P[0];
  for (const q of P) if (v >= q.v0) p = q;
  return { t: Math.min(p.t1, p.t0 + (v - p.v0) * p.rate), piece: p };
}
function unwarpT(seg, t) {   // 回合时间 → 片内时间
  for (const p of seg.pieces) if (t <= p.t1 + 1e-9) return p.v0 + (t - p.t0) / p.rate;
  return seg.dur;
}
function buildSegs() {
  const segs = []; let T0 = 0;
  match.rounds.forEach((r, i) => {
    r.slow = slowWindows(r);
    const { P, dur: play } = warpPieces(r, r.slow);
    const ID = introOf(r);
    segs.push({ ri: i, kind: 'intro', t0: T0, dur: ID }); T0 += ID;
    segs.push({ ri: i, kind: 'play', t0: T0, dur: play, pieces: P }); T0 += play;
    segs.push({ ri: i, kind: 'outro', t0: T0, dur: OUTRO }); T0 += OUTRO;
  });
  segs.push({ ri: match.rounds.length - 1, kind: 'final', t0: T0, dur: FINAL }); T0 += FINAL;
  return { segs, total: T0 };
}
let TL = PLAY ? null : buildSegs();
function locate(T) {
  const { segs, total } = TL;
  T = Math.max(0, Math.min(total - 1e-6, T));
  const s = segs.find(s => T >= s.t0 && T < s.t0 + s.dur) || segs[segs.length - 1];
  const r = match.rounds[s.ri];
  const last = (r.frames.length - 1) * tick;
  let t = s.kind === 'intro' ? 0 : last, win = null;
  if (s.kind === 'play') { const w = warpT(s, T - s.t0); t = w.t; win = w.piece.win || null; }
  const osp = r.result?.why === 'bomb' ? 0.8 : 0.3;
  if (s.kind === 'outro') t = last + (T - s.t0) * osp;   // 收尾：人停在最后一帧，倒地、血、爆炸烟还在慢放
  if (s.kind === 'final') t = last + OUTRO * osp;   // 终局画面：接着收尾的时间（最后倒下的人已经躺平，不会又站回去）
  return { seg: s, r, t, segT: T - s.t0, win };
}

// 每回合的预计算（观战时一次算完；真人模式按帧增量补）
function prep(r) {
  if (BOMB_ON) c4Prep(r);
  r.events.sort((a, b) => a.t - b.t);
  r.anim ??= lineup.map(() => ({ st: [], start: [], lastFire: -99 }));
  r.cam ??= { focus: [], start: [], q: [], qv: 1, cur: -1, since: 0, holdUntil: 0 };
  const F = r.frames;
  for (let u = 0; u < lineup.length; u++) {
    const A = r.anim[u];
    for (let i = A.st.length; i < F.length; i++) {
      const p = F[i].u[u];
      const alive = p[4] > 0;
      if (p[6] & 4) A.lastFire = i;
      const sp = p[5];
      const seesEnemy = F[i].vis[teamOf(u)].length > 0;
      const s = !alive ? 'fall' : sp > 3.0 ? 'run' : sp > 0.6 ? (seesEnemy || i - A.lastFire < 10 ? 'walk' : 'walk') : (i - A.lastFire < 14 || seesEnemy ? 'shoot' : 'idle');
      A.st.push(s);
      A.start.push(i > 0 && A.st[i - 1] === s ? A.start[i - 1] : i);
    }
  }
  directorStep(r);
}

function unitEv(r) {
  if (r._uev && r._uev.n === r.events.length) return r._uev.u;
  const u = lineup.map(() => ({ shots: [], slash: [], thr: [] }));
  for (const e of r.events) {
    if (e.e === 'shot') { const L = u[e.by].shots, last = L[L.length - 1], reset = (WEAPONS[e.gun || units[e.by].gun]?.recoilReset || 0.3) + tick * 1.5; L.push({ t: e.t, idx: last && e.t - last.t < reset ? last.idx + 1 : 0 }); }
    else if (e.e === 'slash') u[e.by].slash.push(e);
    else if (e.e === 'nade') u[e.by].thr.push(e);
  }
  r._uev = { n: r.events.length, u };
  return u;
}
const lastBefore = (L, t) => { for (let i = L.length - 1; i >= 0; i--) if (L[i].t <= t) return L[i]; return null; };
const nearEv = (L, t, a, b) => { for (const e of L) if (t >= e.t - a && t < e.t + b) return e; return null; };
// 开火后坐：[枪往后缩 米, 枪口上跳 弧度]；连发上跳按武器的后坐表放大画出来
const KICK = { glock: [0.03, 0.32], usp: [0.03, 0.26], ak47: [0.07, 0.12], m4a1: [0.05, 0.08], awp: [0.12, 0.3], deagle: [0.06, 0.55], shotgun: [0.1, 0.32], mp5: [0.035, 0.05], minigun: [0.025, 0.02] };
const SPRAY_VIS = +(Q.get('sprayvis') ?? 2.6);
const CR_VIS = +(Q.get('crvis') ?? 0.6), FALL_T0 = +(Q.get('fallt0') ?? 1.75);
const CR_TH = +(Q.get('crth') ?? 1.5), CR_KN = +(Q.get('crkn') ?? 2.6), LEG_SGN = +(Q.get('legsgn') ?? 1);

// ---------- 导播：选一个人跟拍（越肩），按帧顺序决定，结果写进 r.cam ----------
const HERO = Q.has('hero') ? +Q.get('hero') : -1;
function directorStep(r) {
  const C = r.cam, F = r.frames;
  // 事件按帧索引
  r.evAt ??= {};
  for (const e of r.events) { const i = Math.round(e.t / tick); (r.evAt[i] ??= []).includes(e) || r.evAt[i].push(e); }
  for (let i = C.focus.length; i < F.length; i++) {
    const f = F[i];
    const score = (u) => {
      const p = f.u[u]; if (!(p[4] > 0)) return -1e9;
      let s = 0;
      for (let j = Math.max(0, i - 8); j <= i; j++) for (const e of r.evAt[j] || []) {
        if (e.e === 'shot' && e.by === u) s += 3;
        if (e.e === 'damage' && (e.by === u || e.to === u)) s += 6;
      }
      const team = teamOf(u);
      // 离最近的敌人越近越有戏
      let dmin = 99;
      for (let v = 0; v < lineup.length; v++) if ((teamOf(v)) !== team && f.u[v][4] > 0) dmin = Math.min(dmin, Math.hypot(f.u[v][0] - p[0], f.u[v][1] - p[1]));
      s += Math.max(0, 22 - dmin) * 0.35;
      if (f.vis[team].length) s += 4;
      if (PLAY && u === 0) s += 1000;
      if (u === HERO) s += 30;   // 名场面片段：主角优先
      if (BOMB_ON && (p[6] & 768)) s += 24;   // 正在下包 / 拆包
      if (BOMB_ON && f.bomb && f.bomb[0] === 0 && f.bomb[3] === u) s += 1.5;   // 带包的人
      return s;
    };
    // 平静期（前后 2 秒没人开枪、也没人看见敌人）：镜头升高成跟拍无人机，每 5 秒换个人
    let busy = f.vis[0].length + f.vis[1].length > 0;
    for (let j = Math.max(0, i - 40); j <= i + (PLAY ? 0 : 30) && !busy; j++) for (const e of r.evAt[j] || []) if (e.e === 'shot') { busy = true; break; }
    C.qv += ((busy ? 0 : 1) - C.qv) * (busy ? 0.12 : 0.035);
    C.q.push(C.qv);
    let best = C.cur, bs = -1e9;
    for (let u = 0; u < lineup.length; u++) { const s = score(u) + (u === C.cur ? 6 : 0); if (s > bs) { bs = s; best = u; } }
    const curAlive = C.cur >= 0 && f.u[C.cur][4] > 0;
    // 当前的人刚死：先在原地多停 1.2 秒（看清谁打的），再切
    if (C.cur >= 0 && !curAlive && C.deadAt == null) C.deadAt = i;
    if (C.cur < 0) { C.cur = best; C.since = i; }
    else if (!curAlive) {
      if (i - C.deadAt > DEADHOLD) {
        // 优先切到杀他的人
        const k = (r.events.find(e => e.e === 'kill' && e.id === C.cur));
        C.cur = k && f.u[k.by][4] > 0 ? k.by : best; C.since = i; C.deadAt = null;
      }
    } else if (best !== C.cur && i - C.since > 50) { C.cur = best; C.since = i; }
    else if (!busy && !(PLAY) && i - C.since > 110) {
      // 平静太久：换一个离敌人最近的其他人
      let alt = -1, ad = 1e9;
      for (let u = 0; u < lineup.length; u++) {
        if (u === C.cur || !(f.u[u][4] > 0)) continue;
        const tu = teamOf(u); let d = 99;
        for (let v = 0; v < lineup.length; v++) if ((teamOf(v)) !== tu && f.u[v][4] > 0) d = Math.min(d, Math.hypot(f.u[v][0] - f.u[u][0], f.u[v][1] - f.u[u][1]));
        if (u === C.prevFocus) d += 15;
        if (d < ad) { ad = d; alt = u; }
      }
      if (alt >= 0) { C.prevFocus = C.cur; C.cur = alt; C.since = i; }
    }
    C.focus.push(C.cur);
    C.start.push(i > 0 && C.focus[i - 1] === C.cur ? C.start[i - 1] : i);
  }
}
if (!PLAY) match.rounds.forEach(prep);

// ---------- 插值 ----------
const lerp = (a, b, k) => a + (b - a) * k;
const angLerp = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
function unitAt(r, id, t) {
  const fi = Math.min(r.frames.length - 1, Math.max(0, t / tick));
  const i0 = Math.floor(fi), i1 = Math.min(r.frames.length - 1, i0 + 1), k = fi - i0;
  const a = r.frames[i0].u[id], b = r.frames[i1].u[id];
  const alive = a[4] > 0;
  return { x: lerp(a[0], b[0], k), z: lerp(a[1], b[1], k), yaw: angLerp(a[2], b[2], k), pitch: alive ? lerp(a[3], b[3], k) : a[3], hp: a[4], speed: a[5], flags: a[6], ammo: a[7], y: lerp(a[8] || 0, b[8] || 0, k), crouch: lerp(a[9] || 0, b[9] || 0, k), maxHp: a[10] || 100, sc: a[11] != null ? lerp(a[11], b[11] ?? a[11], k) : null, alive, i0 };
}

// ---------- 打击特效（CS 风格）----------
// 全是「时间 t 的纯函数」：录像逐帧渲染、拖进度条、倒放都一致
// 枪口火舌 + 闪光 + 硝烟；弹道；打墙：弹孔贴花 + 火星 + 碎屑 + 尘烟；打人：顺着弹道喷血 + 血雾 + 墙/地上的血迹；爆头：更大一团 + 火星；弹壳抛出落地
const fx = new THREE.Group(); scene.add(fx);
// 爆破小鸡（程序拼的：白身子、红冠、黄嘴、两条腿，脖子上一圈队伍颜色）
const chickPool = [];
function makeChick(team) {
  const g = new THREE.Group(), M = c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), M(0xf4f0e6)); body.scale.set(0.9, 0.85, 1.2); body.position.y = 0.32; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 9), M(0xf8f5ee)); head.position.set(0, 0.55, 0.17); g.add(head);
  const comb = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.08, 0.12), M(0xd8282a)); comb.position.set(0, 0.68, 0.17); g.add(comb);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.1, 6), M(0xf0a020)); beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.54, 0.31); g.add(beak);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.16, 6), M(0xe8e2d4)); tail.rotation.x = -2.2; tail.position.set(0, 0.42, -0.22); g.add(tail);
  for (const sx of [-0.07, 0.07]) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.16, 5), M(0xf0a020)); l.position.set(sx, 0.08, 0); g.add(l); }
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.022, 6, 14), new THREE.MeshStandardMaterial({ color: TEAM_HEX[team], emissive: TEAM_HEX[team], emissiveIntensity: 0.8 }));
  collar.rotation.x = Math.PI / 2 - 0.5; collar.position.set(0, 0.46, 0.12); g.add(collar);
  g.scale.setScalar(1.2); scene.add(g); return g;
}
function poseChicks(r, t) {
  const fi = Math.min(r.frames.length - 1, Math.max(0, t / tick)), i0 = Math.floor(fi), k = fi - i0;
  const A = r.frames[i0].ck || [], B = r.frames[Math.min(r.frames.length - 1, i0 + 1)].ck || [];
  let n = 0;
  for (const c of A) {
    const d = B.find(b => b[0] === c[0]) || c, team = c[3];
    let g = chickPool.find((m, i) => i >= n && m.userData.team === team);
    if (!g) { g = makeChick(team); g.userData.team = team; chickPool.push(g); }
    const i = chickPool.indexOf(g); [chickPool[n], chickPool[i]] = [chickPool[i], chickPool[n]]; n++;
    const x = lerp(c[1], d[1], k), z = lerp(c[2], d[2], k), moving = Math.hypot(d[1] - c[1], d[2] - c[2]) > 0.01;
    g.position.set(x, moving ? Math.abs(Math.sin(t * 16 + c[0])) * 0.1 : 0, z);
    g.rotation.y = Math.PI / 2 - c[4]; g.rotation.z = moving ? Math.sin(t * 16 + c[0]) * 0.12 : 0;
    g.visible = true;
  }
  for (let i = n; i < chickPool.length; i++) chickPool[i].visible = false;
}
const tracerMat = new THREE.LineBasicMaterial({ color: 0xffe2b0, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false });
const tracerPool = [];
function tracer(i) {
  while (tracerPool.length <= i) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(6, 3)); const l = new THREE.Line(g, tracerMat.clone()); l.frustumCulled = false; fx.add(l); tracerPool.push(l); }
  return tracerPool[i];
}
function spriteTex(inner, outer, mid) {
  const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, inner); if (mid) g.addColorStop(0.45, mid); g.addColorStop(1, outer);
  x.fillStyle = g; x.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); return t;
}
const flashTex = spriteTex('rgba(255,245,215,1)', 'rgba(255,150,40,0)', 'rgba(255,200,110,.6)');
const dustTex = spriteTex('rgba(200,192,180,.8)', 'rgba(120,115,110,0)');
const smokeTex = spriteTex('rgba(185,185,190,.55)', 'rgba(140,140,150,0)', 'rgba(170,170,178,.35)');
const bloodTex = (() => {   // 不规则的血雾：一堆半透明小团
  const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d');
  for (let k = 0; k < 40; k++) { const a = k * 2.399, d = Math.sqrt(k / 40) * 24, rr = 3 + (k * 7 % 6); const g = x.createRadialGradient(32 + Math.cos(a) * d, 32 + Math.sin(a) * d, 0, 32 + Math.cos(a) * d, 32 + Math.sin(a) * d, rr);
    g.addColorStop(0, `rgba(${70 + k % 4 * 8},2,4,${0.55 - d / 60})`); g.addColorStop(1, 'rgba(50,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); }
  return new THREE.CanvasTexture(c);
})();
const spritePool = [];
function sprite(i, tex) {
  while (spritePool.length <= i) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false })); fx.add(s); spritePool.push(s); }
  const s = spritePool[i]; if (s.material.map !== tex) { s.material.map = tex; s.material.blending = tex === flashTex || tex === fireTex ? THREE.AdditiveBlending : THREE.NormalBlending; s.material.needsUpdate = true; }
  s.material.rotation = 0; s.material.color.setRGB(1, 1, 1);
  return s;
}
const flashLights = [0, 1, 2].map(() => { const l = new THREE.PointLight(0xffb060, 0, 8, 2); scene.add(l); return l; });

// 可重复的随机数：同一发子弹、同一颗粒子每帧都一样
const hrand = (a, b = 0, c = 0) => { let h = (a * 374761393 + b * 668265263 + c * 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

// 粒子：一个 Points 画「颗粒」（血滴、碎屑），一组 LineSegments 画火星拖尾
const PCAP = 4000;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(PCAP * 3), 3));
pGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(PCAP * 4), 4));
pGeo.setAttribute('size', new THREE.Float32BufferAttribute(new Float32Array(PCAP), 1));
const pMat = new THREE.ShaderMaterial({
  uniforms: { uScale: { value: 600 } }, transparent: true, depthWrite: false,
  vertexShader: `attribute float size; attribute vec4 color; varying vec4 vC; uniform float uScale;
    void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = max(1.5, size * uScale / -mv.z); gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `varying vec4 vC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = dot(d,d)*4.0; if (r > 1.0) discard; gl_FragColor = vec4(vC.rgb, vC.a * (1.0 - r*r)); }`,
});
const pts = new THREE.Points(pGeo, pMat); pts.frustumCulled = false; fx.add(pts);
const SCAP = 1500;
const sGeo = new THREE.BufferGeometry();
sGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(SCAP * 6), 3));
sGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(SCAP * 6), 3));
const sparks = new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
sparks.frustumCulled = false; fx.add(sparks);

// 贴花：弹孔、血迹（实例化平面，按时间显示到当前这一刻）
function decalTex(draw) { const c = document.createElement('canvas'); c.width = c.height = 64; draw(c.getContext('2d')); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
const holeTex = decalTex(x => {
  let g = x.createRadialGradient(32, 32, 0, 32, 32, 30); g.addColorStop(0, 'rgba(60,55,50,.55)'); g.addColorStop(0.5, 'rgba(110,105,98,.25)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  x.fillStyle = 'rgba(8,8,8,1)'; x.beginPath(); for (let k = 0; k < 9; k++) { const a = k / 9 * Math.PI * 2, rr = 7 + (k % 3) * 2; x.lineTo(32 + Math.cos(a) * rr, 32 + Math.sin(a) * rr); } x.fill();
  x.strokeStyle = 'rgba(20,18,16,.7)'; x.lineWidth = 1.5; for (let k = 0; k < 5; k++) { const a = k * 1.3; x.beginPath(); x.moveTo(32 + Math.cos(a) * 8, 32 + Math.sin(a) * 8); x.lineTo(32 + Math.cos(a) * 20, 32 + Math.sin(a) * 20); x.stroke(); }
});
const bloodDecalTex = decalTex(x => {
  x.fillStyle = 'rgba(105,4,6,.92)';
  x.beginPath(); x.arc(32, 32, 13, 0, Math.PI * 2); x.fill();
  for (let k = 0; k < 16; k++) { const a = k * 2.39, d = 10 + (k * 7 % 13), rr = 2 + (k * 5 % 5); x.beginPath(); x.arc(32 + Math.cos(a) * d, 32 + Math.sin(a) * d, rr, 0, Math.PI * 2); x.fill(); }
  for (let k = 0; k < 7; k++) { const a = k * 0.9 + 0.3; x.beginPath(); x.ellipse(32 + Math.cos(a) * 22, 32 + Math.sin(a) * 22, 4, 1.6, a, 0, Math.PI * 2); x.fill(); }
});
const DCAP = 2500;
function decalMesh(tex, color) {
  const m = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map: tex, color, transparent: true, depthWrite: false, roughness: 0.35, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), DCAP);
  m.count = 0; m.frustumCulled = false; m.renderOrder = 1; fx.add(m); return m;
}
const holes = decalMesh(holeTex, 0xffffff), bloods = decalMesh(bloodDecalTex, 0x9a9a9a);
const scorchTex = decalTex(x => {
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 31); g.addColorStop(0, 'rgba(10,8,6,.95)'); g.addColorStop(0.45, 'rgba(25,20,16,.7)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  x.strokeStyle = 'rgba(15,12,10,.6)'; x.lineWidth = 1.2; for (let k = 0; k < 14; k++) { const a = k * 0.45 + (k % 3) * 0.2; x.beginPath(); x.moveTo(32 + Math.cos(a) * 10, 32 + Math.sin(a) * 10); x.lineTo(32 + Math.cos(a) * (22 + k % 4 * 2), 32 + Math.sin(a) * (22 + k % 4 * 2)); x.stroke(); }
});
const scorches = decalMesh(scorchTex, 0xffffff);
const nadeFly = [0, 1, 2, 3, 4, 5].map(() => { const m = makeNade(); m.visible = false; m.scale.setScalar(1.3); fx.add(m); return m; });
const fireTex = spriteTex('rgba(255,250,220,1)', 'rgba(255,90,10,0)', 'rgba(255,160,40,.85)');
const boomLights = [0, 1].map(() => { const l = new THREE.PointLight(0xff9a40, 0, 16, 1.6); scene.add(l); return l; });
// 手雷位置（事件里的抛物线；撞墙就在落点掉下来，落地后滚一点停下）
function nadePos(e, t) {
  const s = t - e.t;
  if (s < e.tl) return [e.o[0] + e.v[0] * s, Math.max(0.05, e.o[1] + e.v[1] * s - 6.5 * s * s), e.o[2] + e.v[2] * s, s * 14];
  const b = s - e.tl, ex = e.o[0] + e.v[0] * e.tl, ey = Math.max(0.05, e.o[1] + e.v[1] * e.tl - 6.5 * e.tl * e.tl), ez = e.o[2] + e.v[2] * e.tl;
  if (e.wall && ey > 0.08) { const fall = Math.sqrt(2 * ey / 9.8); if (b < fall) { const k = b / fall; return [lerp(ex, e.land[0], k), Math.max(0.05, ey - 4.9 * b * b), lerp(ez, e.land[1], k), e.tl * 14 + b * 6]; } }
  // 落地弹一下、滚一段
  const k = Math.min(1, b / 0.45), bounce = b < 0.3 ? Math.max(0, 1.4 * b - 4.9 * b * b) * 0.6 : 0;
  const sx = e.wall ? e.land[0] : ex, sz = e.wall ? e.land[1] : ez;
  return [lerp(sx, e.land[0], k), 0.05 + bounce, lerp(sz, e.land[1], k), e.tl * 14 + Math.min(b, 0.45) * 8];
}
// 尸体下的血泊（每回合最多 6 摊）
const poolMat = new THREE.MeshStandardMaterial({ map: bloodDecalTex, color: 0xb0b0b0, transparent: true, depthWrite: false, roughness: 0.15, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
const pools = [0, 1, 2, 3, 4, 5].map(() => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), poolMat); m.rotation.x = -Math.PI / 2; m.visible = false; fx.add(m); return m; });
// 弹壳（黄铜 / 霰弹红壳）
const CCAP = 160;
const casings = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.04, 6), GUN_MATS.brass, CCAP); casings.count = 0; casings.frustumCulled = false; fx.add(casings);
const shellRed = new THREE.Color(0xb02020), shellBrass = new THREE.Color(0xffffff);

// 命中点所在表面的法线（地面、楼墙、箱子）
function surfaceNormal(hit, x, y, z) {
  if (hit.box === 'ground') return [0, 1, 0];
  const B = MAP.BOUNDS;
  if (hit.box === 'wall') { const c = [[Math.abs(x - B.x0), 1, 0], [Math.abs(x - B.x1), -1, 0], [Math.abs(z - B.z0), 0, 1], [Math.abs(z - B.z1), 0, -1]].sort((a, b) => a[0] - b[0])[0]; return [c[1], 0, c[2]]; }
  const b = hit.box, c = [[Math.abs(x - (b.x - b.w / 2)), -1, 0, 0], [Math.abs(x - (b.x + b.w / 2)), 1, 0, 0], [Math.abs(z - (b.z - b.d / 2)), 0, 0, -1], [Math.abs(z - (b.z + b.d / 2)), 0, 0, 1], [Math.abs(y - b.h), 0, 1, 0]].sort((a, b) => a[0] - b[0])[0];
  return [c[1], c[2], c[3]];
}
function castSurface(o, d, tmax) {
  const h = MAP.rayWorld(o[0], o[1], o[2], d[0], d[1], d[2], tmax);
  if (!h) return null;
  const p = [o[0] + d[0] * h.t, o[1] + d[1] * h.t, o[2] + d[2] * h.t];
  return { p, n: surfaceNormal(h, ...p) };
}
// 每回合：把每发子弹的落点整理成贴花清单（增量，真人模式边打边加）
function fxPrep(r) {
  const F = r.fx ??= { n: 0, holes: [], bloods: [], impacts: new Map(), kills: [], booms: [], nades: [], scorch: [], cuts: [] };
  const ev = r.events;
  for (; F.n < ev.length; F.n++) {
    const e = ev[F.n];
    if (e.e === 'kill') { const p = unitAt(r, e.id, Math.max(0, e.t - tick)); F.kills.push({ t: e.t, x: p.x - Math.cos(p.yaw) * 0.5, z: p.z - Math.sin(p.yaw) * 0.5, s: 1.5 + hrand(F.n) * 0.5, rot: hrand(F.n, 1) * 6.3 }); continue; }
    if (e.e === 'boom') { F.booms.push(e); F.scorch.push({ t: e.t, p: [e.x, 0, e.z], n: [0, 1, 0], s: 2.6 + hrand(F.n) * 0.6, rot: hrand(F.n, 1) * 6.3 }); continue; }
    if (e.e === 'nade') { F.nades.push(e); continue; }
    if (e.e === 'damage' && (e.gun === 'knife' || e.gun === 'he')) {
      const v = unitAt(r, e.to, e.t), sx = e.gun === 'he' ? null : unitAt(r, e.by, e.t);
      let dx, dz; if (sx) { dx = v.x - sx.x; dz = v.z - sx.z; } else { const b = r.events.find(q => q.e === 'boom' && q.by === e.by && Math.abs(q.t - e.t) < 0.06); dx = v.x - (b?.x ?? v.x - 1); dz = v.z - (b?.z ?? v.z); }
      const L = Math.hypot(dx, dz) || 1;
      F.cuts.push({ t: e.t, p: [v.x - dx / L * 0.15, e.gun === 'he' ? 0.9 : 1.25, v.z - dz / L * 0.15], d: [dx / L, 0, dz / L], big: e.back || e.dmg >= 60, he: e.gun === 'he' });
      if (F.bloods.length < DCAP) F.bloods.push({ t: e.t + 0.25, p: [v.x + dx / L * 0.6, 0, v.z + dz / L * 0.6], n: [0, 1, 0], s: 0.35 + hrand(F.n) * 0.2, rot: hrand(F.n, 2) * 6.3 });
      continue;
    }
    if (e.e !== 'shot') continue;
    const imp = [];
    e.rays.forEach((ray, k) => {
      const dx = ray[0] - e.o[0], dy = ray[1] - e.o[1], dz = ray[2] - e.o[2], L = Math.hypot(dx, dy, dz) || 1, d = [dx / L, dy / L, dz / L];
      if (ray[3] != null && ray[3] >= 0) {
        // 打中人：子弹继续往前 2.4 米，碰到墙 / 地就留一摊血
        const head = ray[4] === 'h', s = castSurface([ray[0] + d[0] * 0.25, ray[1] + d[1] * 0.25, ray[2] + d[2] * 0.25], d, 2.4);
        if (s && F.bloods.length < DCAP) F.bloods.push({ t: e.t + 0.05, p: s.p, n: s.n, s: (head ? 0.55 : 0.35) + hrand(F.n, k) * 0.3, rot: hrand(F.n, k, 2) * 6.3 });
        // 地上的血点
        const gx = ray[0] + d[0] * (0.4 + hrand(F.n, k, 3) * 0.6), gz = ray[2] + d[2] * (0.4 + hrand(F.n, k, 3) * 0.6);
        if (F.bloods.length < DCAP) F.bloods.push({ t: e.t + 0.25, p: [gx, 0, gz], n: [0, 1, 0], s: 0.18 + hrand(F.n, k, 4) * 0.18, rot: hrand(F.n, k, 5) * 6.3 });
        imp.push({ k, unit: ray[3], head, p: [ray[0], ray[1], ray[2]], d });
      } else {
        const s = castSurface(e.o, d, L + 0.3);
        if (!s) return;
        if (F.holes.length < DCAP) F.holes.push({ t: e.t, p: s.p, n: s.n, s: 0.07 + hrand(F.n, k) * 0.04 + (e.gun === 'sniper' || e.gun === 'deagle' ? 0.03 : 0), rot: hrand(F.n, k, 2) * 6.3 });
        imp.push({ k, unit: -1, p: s.p, n: s.n, d, ground: ray[4] === 'g' });
      }
    });
    F.impacts.set(e, imp);
  }
  return F;
}
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qz = new THREE.Quaternion(), _s3 = new THREE.Vector3(), _p3 = new THREE.Vector3(), _n3 = new THREE.Vector3(), _z3 = new THREE.Vector3(0, 0, 1);
function fillDecals(mesh, list, t, key) {
  // 只在回合 / 时间往回跳时重排；平时往后加
  let n = 0; while (n < list.length && list[n].t <= t) n++;
  if (mesh.userData.key !== key || n < mesh.count) { mesh.userData.key = key; mesh.userData.done = 0; }
  for (let i = mesh.userData.done; i < n; i++) {
    const d = list[i];
    _n3.set(...d.n); _q.setFromUnitVectors(_z3, _n3); _qz.setFromAxisAngle(_z3, d.rot); _q.multiply(_qz);
    _p3.set(d.p[0] + d.n[0] * 0.012, d.p[1] + d.n[1] * 0.012 + (d.n[1] > 0.5 ? 0.004 : 0), d.p[2] + d.n[2] * 0.012);
    mesh.setMatrixAt(i, _m4.compose(_p3, _q, _s3.setScalar(d.s)));
  }
  if (n > mesh.userData.done) mesh.instanceMatrix.needsUpdate = true;
  mesh.userData.done = n; mesh.count = n;
}
const eyeY = RULES.eye;
const FLAME = { pistol: 0.75, sniper: 1.7, shotgun: 1.5, deagle: 1.25, ar: 1, smg: 0.7, minigun: 0.85 };
function drawFx(r, t) {
  const F = fxPrep(r);
  let nt = 0, ns = 0, nl = 0, np = 0, nsp = 0, nc = 0;
  const P = pGeo.attributes.position.array, PC = pGeo.attributes.color.array, PS = pGeo.attributes.size.array;
  const SP = sGeo.attributes.position.array, SC = sGeo.attributes.color.array;
  const part = (x, y, z, rr, g, b, a, size) => { if (np >= PCAP) return; P.set([x, y, z], np * 3); PC.set([rr, g, b, a], np * 4); PS[np] = size; np++; };
  const streak = (x0, y0, z0, x1, y1, z1, rr, g, b) => { if (nsp >= SCAP) return; SP.set([x0, y0, z0, x1, y1, z1], nsp * 6); SC.set([rr, g, b, rr * 0.3, g * 0.2, 0], nsp * 6); nsp++; };
  for (const U of units) U.flame.visible = false;
  fillDecals(holes, F.holes, t, r); fillDecals(bloods, F.bloods, t, r); fillDecals(scorches, F.scorch, t, r);
  // 手雷：出手到爆炸
  let nn = 0;
  for (const e of F.nades) {
    if (t < e.t || t >= e.t + e.tb || nn >= nadeFly.length) continue;
    const [x, y, z, rot] = nadePos(e, t), m = nadeFly[nn++];
    m.position.set(x, y, z); m.rotation.set(rot, rot * 0.7, 0); m.visible = true;
    // 飞行中拖一点淡淡的轨迹
    if (t - e.t < e.tl) { const [x0, y0, z0] = nadePos(e, Math.max(e.t, t - 0.05)); streak(x0, y0, z0, x, y, z, 0.25, 0.25, 0.22); }
  }
  for (let i = nn; i < nadeFly.length; i++) nadeFly[i].visible = false;
  // 爆炸：白闪 → 火球 → 黑烟往上翻；碎片火星四散；地面焦痕
  let nb = 0;
  for (const b of F.booms) {
    const age = t - b.t; if (age < 0 || age > 3.2) continue;
    const bs = Math.round(b.t * 20) * 13 + b.by, bk = b.s ?? 1;
    if (age < 0.5 && nb < boomLights.length) { const L = boomLights[nb++]; L.position.set(b.x, 1.2, b.z); L.intensity = 32 * Math.pow(1 - age / 0.5, 2); }
    if (age < 0.12) { const s = sprite(ns++, flashTex); s.position.set(b.x, 0.9, b.z); s.scale.setScalar(5 * (0.6 + age / 0.12)); s.material.opacity = 1 - age / 0.12; s.material.rotation = 0; s.visible = true; }
    if (age < 0.7) for (let q = 0; q < 7; q++) {
      const k = age / 0.7, a = hrand(bs, q) * 6.3, rr = (0.3 + hrand(bs, q, 1) * 1.6) * Math.sqrt(k) * 1.4 * bk, s = sprite(ns++, fireTex);
      s.position.set(b.x + Math.cos(a) * rr, 0.5 + hrand(bs, q, 2) * 1.2 + k * 1.2, b.z + Math.sin(a) * rr);
      s.scale.setScalar((1.2 + k * 2.2 + hrand(bs, q, 3)) * bk); s.material.opacity = Math.pow(1 - k, 1.5) * 0.95; s.material.rotation = q + k * 2; s.visible = true;
    }
    if (age > 0.1) for (let q = 0; q < 9; q++) {
      const k = (age - 0.1) / 3.1, a = hrand(bs, q, 4) * 6.3, rr = (0.4 + hrand(bs, q, 5) * 2.2) * Math.pow(k, 0.4) * 1.3, s = sprite(ns++, smokeTex);
      s.position.set(b.x + Math.cos(a) * rr, 0.6 + hrand(bs, q, 6) * 0.8 + k * 3.2, b.z + Math.sin(a) * rr);
      s.scale.setScalar(1.6 + k * 4 + hrand(bs, q, 7) * 1.2); s.material.opacity = Math.min(1, (age - 0.1) / 0.25) * (1 - k) * 0.75; s.material.rotation = hrand(bs, q, 8) * 6 + k; s.visible = true;
      s.material.color.setRGB(0.35, 0.33, 0.32);
    }
    if (age < 0.9) for (let q = 0; q < 26; q++) {
      const life = 0.35 + hrand(bs, q, 9) * 0.55; if (age > life) continue;
      const a = hrand(bs, q, 10) * 6.3, v = 6 + hrand(bs, q, 11) * 10, vy = 2 + hrand(bs, q, 12) * 7, a0 = Math.max(0, age - 0.03);
      const P = aa => [b.x + Math.cos(a) * v * aa, Math.max(0.02, 0.3 + vy * aa - 4.9 * aa * aa), b.z + Math.sin(a) * v * aa], p1 = P(age), p0 = P(a0), k = 1 - age / life;
      streak(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 2 * k, 1.2 * k, 0.4 * k);
    }
    if (age < 1.2) for (let q = 0; q < 30; q++) {   // 土块、碎石
      const a = hrand(bs, q, 13) * 6.3, v = 2 + hrand(bs, q, 14) * 5, vy = 2 + hrand(bs, q, 15) * 5;
      const y = 0.2 + vy * age - 4.9 * age * age; if (y < 0.02) continue;
      part(b.x + Math.cos(a) * v * age, y, b.z + Math.sin(a) * v * age, 0.2, 0.18, 0.15, 1 - age / 1.2, 0.05 + hrand(bs, q, 16) * 0.04);
    }
  }
  for (let i = nb; i < boomLights.length; i++) boomLights[i].intensity = 0;
  // 刀伤 / 雷伤：血往外喷
  for (const c of F.cuts) {
    const age = t - c.t; if (age < 0 || age > 0.8) continue;
    const n = c.big ? 40 : 20, cs = Math.round(c.t * 20) * 17;
    for (let q = 0; q < n; q++) {
      const life = 0.45 + hrand(cs, q) * 0.35; if (age > life) continue;
      const f = 1.2 + hrand(cs, q, 1) * 2.4, vx = c.d[0] * f + (hrand(cs, q, 2) - 0.5) * 2, vy = 0.5 + hrand(cs, q, 3) * 1.8, vz = c.d[2] * f + (hrand(cs, q, 4) - 0.5) * 2;
      const y = c.p[1] + vy * age - 4.9 * age * age; if (y < 0.01) continue;
      part(c.p[0] + vx * age, y, c.p[2] + vz * age, 0.16, 0.006, 0.01, Math.min(1, (life - age) / 0.15), 0.03 + hrand(cs, q, 5) * 0.03);
    }
    if (age < 0.5) { const k = age / 0.5, s = sprite(ns++, bloodTex); s.position.set(c.p[0] + c.d[0] * k * 0.4, c.p[1], c.p[2] + c.d[2] * k * 0.4); s.scale.setScalar(0.3 + k * 0.5); s.material.opacity = (1 - k) * 0.8; s.visible = true; }
  }
  // 血泊：倒地 0.5 秒后慢慢摊开
  F.kills.forEach((k, i) => { if (i >= pools.length) return; const m = pools[i], a = t - k.t - 0.5; m.visible = a > 0; if (a > 0) { const s = k.s * Math.min(1, Math.sqrt(a / 2.5)); m.position.set(k.x, 0.006 + i * 0.0005, k.z); m.scale.setScalar(Math.max(0.01, s)); m.rotation.z = k.rot; } });
  for (let i = F.kills.length; i < pools.length; i++) pools[i].visible = false;

  for (const U of units) {
    const sl = U.state?.alive && nearEv(unitEv(r)[U.id].slash, t, 0.02, 0.1); if (!sl) continue;
    const y = U.state.yaw, x = U.state.x, z = U.state.z, a0 = (t - sl.t + 0.02) / 0.12;
    for (let q = 0; q < 6; q++) {
      const u0 = Math.max(0, a0 - 0.35) + q * 0.06, u1 = u0 + 0.06; if (u1 > a0) break;
      const ang = k => y + 1.1 - k * 2.2, R = 0.95, h = k => 1.35 - k * 0.25;
      const fade = 1 - (a0 - u1) / 0.4;
      streak(x + Math.cos(ang(u0)) * R, h(u0), z + Math.sin(ang(u0)) * R, x + Math.cos(ang(u1)) * R, h(u1), z + Math.sin(ang(u1)) * R, 1.4 * fade, 1.45 * fade, 1.5 * fade);
    }
  }
  if (HEX_ON) { const j1 = Math.floor(t / tick); for (let j = Math.max(0, j1 - 24); j <= j1; j++) for (const e of r.evAt?.[j] || []) {
    const age = t - e.t; if (e.e !== 'hex' || age < 0) continue;
    const u = units[e.id].state; if (!u) continue;
    if (e.k === 'revive' && age < 1.1) for (let q = 0; q < 6; q++) {   // 复活甲：一道金光往上冲
      const k = age / 1.1, s = sprite(ns++, flashTex); s.position.set(u.x, 0.2 + q * 0.45 + k * 1.2, u.z); s.scale.setScalar((1.4 - q * 0.12) * (1 - k * 0.5)); s.material.opacity = (1 - k) * 0.9; s.material.color.setRGB(1, 0.85, 0.35); s.visible = true;
    }
    if (e.k === 'link' && e.to >= 0 && age < 0.8) { const v = units[e.to].state, f = 1 - age / 0.8; for (let q = 0; q < 3; q++) streak(u.x, 1.1 + q * 0.12, u.z, v.x, 1.1 + q * 0.12, v.z, 0.3 * f, 1.6 * f, 0.6 * f); }
    if (e.k === 'well' && age < 1.4) {   // 重力井：紫色漩涡往里收，中心一团暗紫核心
      const k = age / 1.4, fade = Math.min(1, (1.4 - age) / 0.3);
      for (let q = 0; q < 28; q++) {
        const a = q * 0.449 + age * 9 * (q % 2 ? 1 : -1) * 0 + age * 8, R = (1 - ((q / 28 + age * 1.4) % 1)) * 8, s = sprite(ns++, flashTex);
        s.position.set(e.x + Math.cos(a + q) * R, 0.25 + (q % 4) * 0.3, e.z + Math.sin(a + q) * R); s.scale.setScalar(1.3 + R * 0.08); s.material.opacity = fade; s.material.color.setRGB(0.75, 0.3, 1.6); s.visible = true;
      }
      for (let q = 0; q < 3; q++) { const s = sprite(ns++, flashTex); s.position.set(e.x, 0.9 + q * 0.2, e.z); s.scale.setScalar(2.6 + Math.sin(age * 20 + q) * 0.4); s.material.opacity = fade; s.material.color.setRGB(0.6, 0.15, 1.4); s.visible = true; }
      for (let q = 0; q < 32; q++) { const a = q * 0.196 + age * 3, s = sprite(ns++, flashTex); s.position.set(e.x + Math.cos(a) * 8, 0.15, e.z + Math.sin(a) * 8); s.scale.setScalar(0.55); s.material.opacity = 0.8 * fade; s.material.color.setRGB(0.7, 0.35, 1.5); s.visible = true; }
    }
    if (e.k === 'sonar' && age < 1.0 && e.to >= 0) {   // 声呐：从自己身上射出一道青光，打在目标身上一圈
      const v = units[e.to].state, f = 1 - age; if (v) { streak(u.x, 1.4, u.z, v.x, 1.2, v.z, 0.2 * f, 1.4 * f, 1.6 * f); const L = Math.hypot(v.x - u.x, v.z - u.z), n = Math.min(40, Math.ceil(L / 0.8)), hd = Math.min(1, age / 0.35); for (let q = 0; q <= n * hd; q++) { const k = q / n, s = sprite(ns++, flashTex); s.position.set(u.x + (v.x - u.x) * k, 1.4 - 0.2 * k, u.z + (v.z - u.z) * k); s.scale.setScalar(0.35); s.material.opacity = f * 0.9; s.material.color.setRGB(0.3, 1.2, 1.4); s.visible = true; } for (let q = 0; q < 2; q++) { const k = (age * 1.6 + q * 0.5) % 1, s = sprite(ns++, flashTex); s.position.set(v.x, 1.1, v.z); s.scale.setScalar(0.6 + k * 3.2); s.material.opacity = (1 - k) * 0.7; s.material.color.setRGB(0.3, 1, 1); s.visible = true; } }
    }
    if ((e.k === 'rabbit' || e.k === 'recycle') && age < 0.7) { const k = age / 0.7; for (let q = 0; q < 5; q++) { const s = sprite(ns++, flashTex); s.position.set(u.x + Math.cos(q * 1.26) * 0.5, 0.3 + k * 2 + q * 0.1, u.z + Math.sin(q * 1.26) * 0.5); s.scale.setScalar(0.45); s.material.opacity = 1 - k; if (e.k === 'rabbit') s.material.color.setRGB(0.7, 1, 0.9); else s.material.color.setRGB(0.4, 1, 0.45); s.visible = true; } }
    if (e.k === 'octo' && age < 0.8) { const k = age / 0.8; for (let q = 0; q < 10; q++) { const s = sprite(ns++, fireTex); const a = q * 0.628; s.position.set(u.x + Math.cos(a) * (0.4 + k * 2.4), 0.5 + k * 0.6, u.z + Math.sin(a) * (0.4 + k * 2.4)); s.scale.setScalar(1.1 * (1 - k * 0.5)); s.material.opacity = 1 - k; s.material.color.setRGB(1, 0.35, 0.2); s.visible = true; } }
    if (e.k === 'flash' && age < 0.7 && e.ids) {   // 闪光连锁：中弹的人头上炸一团白光，白色电弧传到下一个
      const f = 1 - age / 0.7;
      e.ids.forEach((id, n) => { const v = units[id].state; if (!v) return; const sc = scNow(r, id); for (let q = 0; q < 3; q++) { const s = sprite(ns++, flashTex); s.position.set(v.x, 1.7 * sc + q * 0.1, v.z); s.scale.setScalar((1.8 - q * 0.4) * (0.6 + f * 0.6)); s.material.opacity = f * 0.75; s.material.color.setRGB(1.15, 1.15, 1.1); s.visible = true; }
        if (n > 0) { const w = units[e.ids[n - 1]].state; if (w) for (let q = 0; q < 6; q++) { const k0 = q / 6, k1 = (q + 1) / 6, j = (q % 2 ? 0.35 : -0.35) * f; streak(w.x + (v.x - w.x) * k0, 1.5 + j, w.z + (v.z - w.z) * k0, w.x + (v.x - w.x) * k1, 1.5 - j, w.z + (v.z - w.z) * k1, 1.6 * f, 1.6 * f, 1.8 * f); } } });
    }
    if (e.k === 'leap' && age < 0.6) { const k = age / 0.6; for (let q = 0; q < 14; q++) { const a = q * 0.449, s = sprite(ns++, flashTex); s.position.set(u.x + Math.cos(a) * (0.3 + k * 2.2), 0.12, u.z + Math.sin(a) * (0.3 + k * 2.2)); s.scale.setScalar(0.7 * (1 - k) + 0.2); s.material.opacity = (1 - k) * 0.9; s.material.color.setRGB(0.6, 1.1, 1.6); s.visible = true; } }
    if (e.k === 'jjk' && age < 1.0) {   // 咒灵操术：黑紫色的魂从死者身上飞进击杀者
      const v = units[e.from].state; if (v) { for (let q = 0; q < 10; q++) { const k = Math.min(1, Math.max(0, age * 1.4 - q * 0.05)), s = sprite(ns++, flashTex); s.position.set(v.x + (u.x - v.x) * k, 1.2 + Math.sin(k * Math.PI) * 1.6 + q * 0.04, v.z + (u.z - v.z) * k); s.scale.setScalar(0.9 - q * 0.05); s.material.opacity = (1 - age) * 0.95; s.material.color.setRGB(0.55, 0.1, 0.9); s.visible = true; } }
      if (age > 0.6) { const k = (age - 0.6) / 0.4; for (let q = 0; q < 8; q++) { const a = q * 0.785 + age * 6, s = sprite(ns++, flashTex); s.position.set(u.x + Math.cos(a) * 0.8, 0.4 + k * 1.6, u.z + Math.sin(a) * 0.8); s.scale.setScalar(0.6); s.material.opacity = 1 - k; s.material.color.setRGB(0.7, 0.2, 1.2); s.visible = true; } }
    }
    if ((e.k === 'grow' || e.k === 'giant') && age < 0.9) {   // 暴食成长 / 巨像觉醒：脚下一圈橙金光往外扩 + 光点往上冒（体型同时弹一下）
      const k = age / 0.9, big = e.k === 'giant', sc = e.sc || 1, n = big ? 18 : 10;
      for (let q = 0; q < n; q++) { const a = q * 6.283 / n + age * 2, R = (0.5 + k * (big ? 2.6 : 1.5)) * sc, s = sprite(ns++, flashTex); s.position.set(u.x + Math.cos(a) * R, 0.12, u.z + Math.sin(a) * R); s.scale.setScalar((big ? 0.8 : 0.5) * (1 - k * 0.5)); s.material.opacity = (1 - k) * 0.9; s.material.rotation = a; s.material.color.setRGB(1.5, big ? 1.1 : 0.75, 0.25); s.visible = true; }
      for (let q = 0; q < (big ? 8 : 4); q++) { const s = sprite(ns++, flashTex), a = q * 1.7; s.position.set(u.x + Math.cos(a) * 0.4 * sc, (0.3 + k * 2.2 + q * 0.12) * sc, u.z + Math.sin(a) * 0.4 * sc); s.scale.setScalar(0.35); s.material.opacity = 1 - k; s.material.color.setRGB(1.4, 0.9, 0.3); s.visible = true; }
    }
    if (e.k === 'streak' && age < 0.6) { const k = age / 0.6, s = sprite(ns++, flashTex); s.position.set(u.x, 2.3, u.z); s.scale.setScalar(0.6 + k); s.material.opacity = 1 - k; s.material.color.setRGB(1, 0.4, 0.3); s.visible = true; }
  } }
  if (HEX_ON) {
    // 凤凰核心：倒地时身上冒火、起身一圈火浪，脚下火圈烧 3 秒
    for (const e of (r._phx ??= r.events.filter(e => e.e === 'hex' && (e.k === 'phoenix' || e.k === 'phoenix_wait')))) {
      const age = t - e.t, U = units[e.id]; if (age < 0) continue;
      const x = U.root.position.x, z = U.root.position.z;
      if (e.k === 'phoenix_wait' && age < 2) for (let q = 0; q < 10; q++) { const k = ((age * 1.3 + q / 10) % 1), s = sprite(ns++, fireTex); s.position.set(x + (hrand(e.id, q) - 0.5) * 1.2, 0.2 + k * (1 + age) * 1.4, z + (hrand(e.id, q, 1) - 0.5) * 1.2); s.scale.setScalar((1.2 + age * 0.4) * (1 - k) + 0.3); s.material.opacity = (1 - k) * 0.9; s.visible = true; }
      if (e.k !== 'phoenix' || age > 3.2) continue;
      if (age < 0.7) { const k = age / 0.7; for (let q = 0; q < 20; q++) { const a = q * 0.314, s = sprite(ns++, fireTex); s.position.set(x + Math.cos(a) * k * 9, 0.6, z + Math.sin(a) * k * 9); s.scale.setScalar(1.8 * (1 - k) + 0.4); s.material.opacity = 1 - k; s.visible = true; } for (let q = 0; q < 6; q++) { const s = sprite(ns++, fireTex); s.position.set(x, 0.4 + q * 0.5 + k * 1.5, z); s.scale.setScalar(1.6 - q * 0.15); s.material.opacity = (1 - k) * 0.95; s.visible = true; } }
      const fade = Math.min(1, (3.2 - age) / 0.5);
      for (let q = 0; q < 16; q++) { const a = q * 0.3927 + age * 0.6, fl = 0.7 + 0.3 * Math.sin(age * 13 + q * 2), s = sprite(ns++, fireTex); s.position.set(x + Math.cos(a) * 5, 0.35 + fl * 0.3, z + Math.sin(a) * 5); s.scale.setScalar(0.9 * fl); s.material.opacity = 0.85 * fade; s.visible = true; }
    }
    // 八门遁甲：爆种时全身红金色火焰，虚弱时一圈灰蓝
    for (const U of units) {
      const p = U.state; if (!p?.alive) continue;
      if (p.flags & 8192) { const s = sprite(ns++, flashTex), sc = scNow(r, U.id); s.position.set(U.root.position.x, 1.75 * sc, U.root.position.z); s.scale.setScalar(1.1 + 0.3 * Math.sin(t * 30)); s.material.opacity = 0.75; s.material.color.setRGB(1.5, 1.5, 1.4); s.visible = true; }   // 被闪了：头上一团白光闪
      if (p.flags & 16384) { const sc = scNow(r, U.id); for (let q = 0; q < 6; q++) { const a = q * 1.047 + t * 5, s = sprite(ns++, flashTex); s.position.set(U.root.position.x + Math.cos(a) * 0.6 * sc, (p.y || 0) + (0.5 + q * 0.22) * sc, U.root.position.z + Math.sin(a) * 0.6 * sc); s.scale.setScalar(0.5 * sc); s.material.opacity = 0.7; s.material.color.setRGB(0.5, 1.2, 1.6); s.visible = true; } }   // 腾空无敌：青色护盾
      if (!(p.flags & 6144)) continue;
      const sc = scNow(r, U.id), x = U.root.position.x, z = U.root.position.z, burst = p.flags & 2048;
      for (let q = 0; q < (burst ? 8 : 4); q++) { const k = (t * (burst ? 2.2 : 0.8) + q / 8) % 1, a = q * 0.785 + t * 2, s = sprite(ns++, burst ? fireTex : flashTex); s.position.set(x + Math.cos(a) * 0.45 * sc, (0.2 + k * 1.9) * sc, z + Math.sin(a) * 0.45 * sc); s.scale.setScalar((burst ? 0.75 : 0.45) * (1 - k * 0.6) * sc); s.material.opacity = (1 - k) * (burst ? 0.9 : 0.45); if (burst) s.material.color.setRGB(1, 0.45, 0.25); else s.material.color.setRGB(0.45, 0.55, 0.8); s.visible = true; }
    }
  }
  const i1 = Math.floor(t / tick);
  for (let j = Math.max(0, i1 - 30); j <= i1 + 1; j++) for (const e of r.evAt?.[j] || []) {
    const age = t - e.t;
    if (age < 0 || e.e !== 'shot') continue;
    const u = units[e.by], seed = Math.round(e.t * 20) * 7 + e.by;
    const m = u.muzzle.getWorldPosition(new THREE.Vector3());
    // 枪口：火舌 + 闪光 + 灯
    if (age < 0.05) {
      const fs = FLAME[e.gun] || 1, k = 1 - age / 0.05;
      u.flame.visible = true; u.flame.scale.set(fs * (0.8 + hrand(seed) * 0.4), fs * (0.8 + hrand(seed, 1) * 0.4), fs * (0.7 + hrand(seed, 2) * 0.6) * (0.6 + k * 0.4)); u.flame.rotation.z = hrand(seed, 3) * 3;
      const s = sprite(ns++, flashTex); s.position.copy(m); s.scale.setScalar(0.17 * fs * (0.7 + k * 0.5)); s.material.opacity = 0.85; s.material.rotation = hrand(seed, 4) * 6; s.visible = true;
      if (nl < flashLights.length) { const L = flashLights[nl++]; L.position.copy(m); L.intensity = (e.gun === 'sniper' ? 5 : e.gun === 'shotgun' ? 4.5 : 2.8) * k; }
    }
    // 硝烟：从枪口飘起来
    if (age < 0.9) {
      const nsmk = e.gun === 'shotgun' || e.gun === 'sniper' ? 3 : e.gun === 'deagle' ? 2 : 1;
      for (let q = 0; q < nsmk; q++) {
        const k = age / 0.9, s = sprite(ns++, smokeTex);
        s.position.set(m.x + (hrand(seed, q, 5) - 0.5) * 0.15 * k, m.y + k * 0.35 + q * 0.04, m.z + (hrand(seed, q, 6) - 0.5) * 0.15 * k);
        s.scale.setScalar(0.12 + k * (0.5 + q * 0.15)); s.material.opacity = (1 - k) * (1 - k) * 0.4; s.material.rotation = q + k; s.visible = true;
      }
    }
    // 魔法子弹：一道紫色拐弯光
    if (e.magic && age < 0.45) {
      const ray = e.rays[0], f = 1 - age / 0.45, N = 8;
      const mx = (m.x + ray[0]) / 2, mz = (m.z + ray[2]) / 2, side = 1.2;
      const px = (q) => { const k = q / N, bx = m.x + (ray[0] - m.x) * k, bz = m.z + (ray[2] - m.z) * k, w = Math.sin(k * Math.PI) * side; const L = Math.hypot(ray[0] - m.x, ray[2] - m.z) || 1; return [bx - (ray[2] - m.z) / L * w, m.y + (ray[1] - m.y) * k + Math.sin(k * Math.PI) * 0.4, bz + (ray[0] - m.x) / L * w]; };
      for (let q = 0; q < N; q++) { const a = px(q), b = px(q + 1); streak(a[0], a[1], a[2], b[0], b[1], b[2], 1.3 * f, 0.4 * f, 1.8 * f); }
      const head = Math.min(1, age / 0.12) * 3 * N; for (let q = 0; q <= head && q <= 3 * N; q++) { const a = px(q / 3), s = sprite(ns++, flashTex); s.position.set(a[0], a[1], a[2]); s.scale.setScalar(0.32 + 0.25 * f); s.material.opacity = f * 0.95; s.material.color.setRGB(0.85, 0.35, 1.5); s.visible = true; }
      if (age < 0.2) { const s = sprite(ns++, flashTex); s.position.set(ray[0], ray[1], ray[2]); s.scale.setScalar(0.9); s.material.opacity = 1 - age / 0.2; s.material.color.setRGB(0.8, 0.4, 1); s.visible = true; }
    }
    // 弹道
    if (age < 0.07) {
      const k = 1 - age / 0.07;
      for (const ray of e.rays) {
        const l = tracer(nt++); const p = l.geometry.attributes.position;
        const dx = ray[0] - m.x, dy = ray[1] - m.y, dz = ray[2] - m.z, L = Math.hypot(dx, dy, dz) || 1;
        const s0 = Math.min(1, (1.5 + age * 300) / L), s1 = Math.min(1, s0 + 9 / L);
        p.setXYZ(0, m.x + dx * s0, m.y + dy * s0, m.z + dz * s0); p.setXYZ(1, m.x + dx * s1, m.y + dy * s1, m.z + dz * s1); p.needsUpdate = true;
        l.material.opacity = (e.gun === 'shotgun' ? 0.22 : 0.45) * k; l.visible = s0 < 1;
      }
    }
    // 弹壳：从抛壳口往右上方飞出，落地弹一下，躺 1 秒后消失（霰弹 / 狙在拉栓时才抛）
    const delay = e.gun === 'shotgun' ? 0.38 : e.gun === 'sniper' ? 0.62 : 0.02, ca = age - delay;
    if (ca > 0 && ca < 1.5 && nc < CCAP) {
      const sp = unitAt(r, e.by, e.t + delay), fx_ = Math.cos(sp.yaw), fz_ = Math.sin(sp.yaw), rx = -fz_, rz = fx_;
      const kind = u.kind, fwd = kind === 'deagle' ? 0.18 : 0.3;
      const x0 = sp.x + fx_ * fwd + rx * 0.12, y0 = 1.36, z0 = sp.z + fz_ * fwd + rz * 0.12;
      const vr = 1.5 + hrand(seed, 7) * 1.2, vu = 1.6 + hrand(seed, 8) * 0.9, vb = -0.4 + hrand(seed, 9) * 0.5;
      const vx = rx * vr + fx_ * vb, vz = rz * vr + fz_ * vb;
      const tl = (vu + Math.sqrt(vu * vu + 2 * 9.8 * (y0 - 0.02))) / 9.8;   // 落地时间
      let x, y, z, spin;
      if (ca < tl) { x = x0 + vx * ca; z = z0 + vz * ca; y = y0 + vu * ca - 4.9 * ca * ca; spin = ca * 28; }
      else { const b = ca - tl, vb2 = vu * 0.0 + 1.2, hb = Math.max(0, vb2 * b - 4.9 * b * b); const slide = Math.min(b, 0.35); x = x0 + vx * (tl + slide * 0.35); z = z0 + vz * (tl + slide * 0.35); y = 0.02 + hb; spin = tl * 28 + Math.min(b, 0.25) * 14; }
      _q.setFromEuler(new THREE.Euler(spin, sp.yaw + hrand(seed, 10) * 2, ca >= tl ? Math.PI / 2 : spin * 0.6));
      const big = e.gun === 'shotgun' ? 1.6 : e.gun === 'sniper' ? 1.5 : e.gun === 'deagle' ? 1.2 : e.gun === 'smg' ? 0.8 : 1;
      casings.setMatrixAt(nc, _m4.compose(_p3.set(x, y, z), _q, _s3.set(big, big * (e.gun === 'shotgun' ? 1.5 : 1), big)));
      casings.setColorAt(nc, e.gun === 'shotgun' ? shellRed : shellBrass); nc++;
    }
    // 命中：打墙 / 打地 / 打人
    const imps = F.impacts.get(e) || [];
    if (age < 0.9) for (const h of imps) {
      const hs = seed * 31 + h.k;
      if (h.unit < 0) {
        const [nx, ny, nz] = h.n;
        // 火星：沿表面法线弹出，拖尾
        if (age < 0.35) for (let q = 0; q < (h.ground ? 4 : 7); q++) {
          const life = 0.12 + hrand(hs, q) * 0.2; if (age > life) continue;
          const sp2 = 3 + hrand(hs, q, 1) * 5, rx_ = hrand(hs, q, 2) - 0.5, ry_ = hrand(hs, q, 3) - 0.3, rz_ = hrand(hs, q, 4) - 0.5;
          let vx = nx + rx_ * 1.4 - h.d[0] * 0.4, vy = ny + ry_ * 1.2 + 0.3, vz = nz + rz_ * 1.4 - h.d[2] * 0.4; const vl = Math.hypot(vx, vy, vz); vx *= sp2 / vl; vy *= sp2 / vl; vz *= sp2 / vl;
          const a = age, a0 = Math.max(0, a - 0.025), px = (aa) => [h.p[0] + vx * aa, h.p[1] + vy * aa - 4.9 * aa * aa, h.p[2] + vz * aa];
          const p1 = px(a), p0 = px(a0), k = 1 - a / life;
          streak(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 1.6 * k, 1.1 * k, 0.45 * k);
        }
        // 碎屑：小石子
        if (age < 0.6) for (let q = 0; q < 5; q++) {
          const sp2 = 1.5 + hrand(hs, q, 5) * 2.5, a = age;
          const vx = (nx + (hrand(hs, q, 6) - 0.5)) * sp2, vy = (ny + hrand(hs, q, 7) * 0.8) * sp2, vz = (nz + (hrand(hs, q, 8) - 0.5)) * sp2;
          const y = Math.max(0.01, h.p[1] + vy * a - 4.9 * a * a);
          part(h.p[0] + vx * a, y, h.p[2] + vz * a, 0.42, 0.4, 0.37, 1 - a / 0.6, 0.022);
        }
        // 尘烟
        if (age < 0.7) { const k = age / 0.7, s = sprite(ns++, dustTex); s.position.set(h.p[0] + nx * (0.08 + k * 0.25), h.p[1] + ny * (0.08 + k * 0.25) + k * 0.1, h.p[2] + nz * (0.08 + k * 0.25)); s.scale.setScalar(0.16 + k * 0.55); s.material.opacity = (1 - k) * 0.65; s.material.rotation = hrand(hs, 9) * 6; s.visible = true; }
      } else {
        // 打中人：血顺着子弹方向喷出去（爆头更大一团）
        const n = h.head ? 34 : 14, [dx, dy, dz] = h.d;
        if (age < 0.8) for (let q = 0; q < n; q++) {
          const life = 0.45 + hrand(hs, q) * 0.35; if (age > life) continue;
          const fwdS = (h.head ? 2.5 : 1.8) + hrand(hs, q, 1) * 3, spr = h.head ? 2.2 : 1.4;
          const vx = dx * fwdS + (hrand(hs, q, 2) - 0.5) * spr, vy = dy * fwdS + (hrand(hs, q, 3) - 0.2) * spr + 0.6, vz = dz * fwdS + (hrand(hs, q, 4) - 0.5) * spr;
          const a = age, y = h.p[1] + vy * a - 4.9 * a * a;
          if (y < 0.01) continue;
          const dk = 0.13 + hrand(hs, q, 5) * 0.12;
          part(h.p[0] + vx * a, y, h.p[2] + vz * a, dk, 0.006, 0.008, Math.min(1, (life - a) / 0.15), 0.028 + hrand(hs, q, 6) * 0.03);
        }
        // 血雾
        if (age < (h.head ? 0.7 : 0.5)) {
          const L = h.head ? 0.7 : 0.5, k = age / L;
          for (let q = 0; q < (h.head ? 3 : 1); q++) { const s = sprite(ns++, bloodTex); s.position.set(h.p[0] + h.d[0] * (0.1 + k * 0.4) * (q + 1), h.p[1] + k * 0.08, h.p[2] + h.d[2] * (0.1 + k * 0.4) * (q + 1)); s.scale.setScalar((h.head ? 0.4 : 0.26) + k * (h.head ? 0.8 : 0.45)); s.material.opacity = (1 - k) * 0.75; s.material.rotation = hrand(hs, q, 7) * 6; s.visible = true; }
        }
        // 爆头：头盔擦出火星
        if (h.head && age < 0.18) for (let q = 0; q < 6; q++) {
          const a = age, a0 = Math.max(0, a - 0.02), v = 3 + hrand(hs, q, 8) * 3, ang = hrand(hs, q, 9) * 6.3;
          const vx = Math.cos(ang) * v - h.d[0], vy = 1 + hrand(hs, q, 10) * 2, vz = Math.sin(ang) * v - h.d[2], k = 1 - a / 0.18;
          streak(h.p[0] + vx * a0, h.p[1] + vy * a0, h.p[2] + vz * a0, h.p[0] + vx * a, h.p[1] + vy * a, h.p[2] + vz * a, 1.8 * k, 1.6 * k, 1.1 * k);
        }
      }
    }
  }
  for (let i = nt; i < tracerPool.length; i++) tracerPool[i].visible = false;
  for (let i = ns; i < spritePool.length; i++) spritePool[i].visible = false;
  for (let i = nl; i < flashLights.length; i++) flashLights[i].intensity = 0;
  pGeo.setDrawRange(0, np); for (const k of ['position', 'color', 'size']) pGeo.attributes[k].needsUpdate = true;
  sGeo.setDrawRange(0, nsp * 2); sGeo.attributes.position.needsUpdate = true; sGeo.attributes.color.needsUpdate = true;
  casings.count = nc; casings.instanceMatrix.needsUpdate = true; if (casings.instanceColor) casings.instanceColor.needsUpdate = true;
  pMat.uniforms.uScale.value = renderer.domElement.height / 2 / Math.tan(camera.fov * Math.PI / 360);
}

// ---------- 摆人 ----------
const _v = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _ax = new THREE.Vector3(), _qa = new THREE.Quaternion(), _qp = new THREE.Quaternion();
function rotWorld(bone, axis, ang) {   // 骨头绕世界轴转 ang（作用在动画姿势上）
  bone.parent.getWorldQuaternion(_qp); _qa.setFromAxisAngle(axis, ang);
  bone.quaternion.premultiply(_qp.clone().invert().multiply(_qa).multiply(_qp)); bone.updateMatrixWorld(true);
}
// 手枪双手平举：两节骨头的 IK（肩 → 肘 → 手），肘往下外侧弯
const PISTOLS = new Set(['glock', 'usp', 'deagle']);
const _ik = { s: new THREE.Vector3(), e: new THREE.Vector3(), h: new THREE.Vector3(), d: new THREE.Vector3(), p: new THREE.Vector3(), c: new THREE.Vector3(), q: new THREE.Quaternion() };
function aimBone(bone, child, target) {
  bone.getWorldPosition(_ik.s); child.getWorldPosition(_ik.c);
  const cur = _ik.c.sub(_ik.s).normalize(), want = _ik.d.copy(target).sub(_ik.s).normalize();
  _ik.q.setFromUnitVectors(cur, want);
  bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.premultiply(_qp.clone().invert().multiply(_ik.q).multiply(_qp)); bone.updateMatrixWorld(true);
}
function armIK(up, fore, hand, target, pole) {
  if (!up || !fore || !hand) return;
  const S = up.getWorldPosition(new THREE.Vector3()), E = fore.getWorldPosition(new THREE.Vector3()), H = hand.getWorldPosition(new THREE.Vector3());
  const a = S.distanceTo(E), b = E.distanceTo(H);
  const dir = target.clone().sub(S), d = Math.min(dir.length(), (a + b) * 0.999); dir.normalize();
  const cosA = Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d))), sinA = Math.sqrt(1 - cosA * cosA);
  const pp = pole.clone().sub(dir.clone().multiplyScalar(pole.dot(dir))).normalize();
  const elbow = S.clone().addScaledVector(dir, a * cosA).addScaledVector(pp, a * sinA);
  aimBone(up, fore, elbow);
  aimBone(fore, hand, S.addScaledVector(dir, d));
}
// 新模型的射击上身动作低头太多，脸被刘海整个挡住：把头摆正（头→头顶 的方向拉回竖直，按比例 k）
const _up0 = new THREE.Vector3(0, 1, 0);
// 胸口朝向（双肩连线在角色自身坐标里的水平角度）。新模型（Grok / MiniMax）的走跑动作髋部扭得很厉害，
// 上身又用射击动作的骨头 → 胸口相对腿拧 70°～180°，走起来上身像在自转。每帧把胸口扭回射击动作自己的站姿角度。
const _qi = new THREE.Quaternion(), _sa = new THREE.Vector3(), _sb = new THREE.Vector3();
function chestYaw(U) {
  U.root.updateMatrixWorld(true);
  const a = U.legs.rarm.getWorldPosition(_sa).sub(U.legs.larm.getWorldPosition(_sb));
  a.applyQuaternion(U.root.getWorldQuaternion(_qi).invert());
  return Math.atan2(a.z, a.x);
}
function chestRef(U) {   // 完整射击动作（髋 + 上身都用它自己的）那一帧的胸口角度
  for (const n of ANIMS) U.actions[n].setEffectiveWeight(0); U.actions.aim.setEffectiveWeight(0);
  const a = U.actions.shoot; a.time = AIM_T * a.getClip().duration; a.setEffectiveWeight(1);
  for (const [b, q] of U.legs.rest || []) b.quaternion.copy(q);
  U.mixer.update(0); const r = chestYaw(U);
  // 整个上半身锁死用：这一帧 Spine 骨在模型自身坐标里的朝向（之后每帧都强行摆回这个朝向，腿怎么扭都不带动上身）
  U.root.updateMatrixWorld(true);
  U._sp0Ref = U.model.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(U.legs.sp0.getWorldQuaternion(new THREE.Quaternion()));
  a.setEffectiveWeight(0); return r;
}
// 上半身彻底固定（默认开；?lock=0 回到旧做法：上身用射击动作的骨头 + 扭回胸口角度）
const LOCK_UP = Q.get('lock') !== '0';
const _qm = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _qt = new THREE.Quaternion(), _bx = new THREE.Vector3(), _by = new THREE.Vector3();
// 建角色时（还没放动作）记下模型自己的直立站姿：胯、三节脊椎、脖子、头在模型坐标里的朝向
function captureStand(U) {
  U.model.updateMatrixWorld(true);
  const inv = U.model.getWorldQuaternion(new THREE.Quaternion()).invert(), got = {};
  U.model.traverse(n => { const m = n.isBone && /(Hips|Spine|Spine1|Spine2|Neck|Head|LeftShoulder|RightShoulder)$/.exec(n.name); if (m && !got[m[1]]) got[m[1]] = [n, inv.clone().multiply(n.getWorldQuaternion(new THREE.Quaternion()))]; });
  U._stand = got;
}
function setModelQ(U, bone, qModel) {   // 骨头在模型坐标里的朝向设成 qModel
  U.model.getWorldQuaternion(_qm); bone.parent.getWorldQuaternion(_qp);
  bone.quaternion.copy(_qp.invert().multiply(_qm.multiply(qModel))); bone.updateMatrixWorld(true);
}
function standUpper(U) {
  const S = U._stand; if (!S) return;
  U.root.updateMatrixWorld(true);
  if (S.Hips) {
    // 胯：去掉相对站姿的水平扭转（swing-twist 分解，绕模型竖直轴的那部分扔掉），保留走路时的前后左右晃
    const [H, q0] = S.Hips;
    U.model.getWorldQuaternion(_qm); H.getWorldQuaternion(_qd);
    const cur = _qm.clone().invert().multiply(_qd);                 // 模型坐标里的当前朝向
    const d = cur.clone().multiply(q0.clone().invert());            // 相对站姿的变化
    _qt.set(0, d.y, 0, d.w).normalize();                            // 绕竖直轴的扭转部分
    setModelQ(U, H, _qt.invert().multiply(cur));
  }
  for (const k of ['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'RightShoulder']) if (S[k]) setModelQ(U, S[k][0], S[k][1]);
}
// 绕身体自己的轴转一根骨头：back > 0 往后仰，yaw > 0 向左转（倒地、受击时身体整个转了也对）
function bendBone(U, bone, back, yaw) {
  if (!bone || (!back && !yaw)) return;
  U.root.updateMatrixWorld(true); U.body.getWorldQuaternion(_qm);
  if (back) rotWorld(bone, _bx.set(-1, 0, 0).applyQuaternion(_qm), back);
  if (yaw) rotWorld(bone, _by.set(0, 1, 0).applyQuaternion(_qm), yaw);
}
const bend = (U, back, yaw) => bendBone(U, U.spine, back, yaw);
// 右手握枪：手放在右肩前下方（跟着俯仰转），肘往下外；拿刀时手放低
function rifleArm(U, pitch, knife) {
  const L = U.legs; if (!L.rarm || !L.rfa || !L.rh) return;
  U.root.updateMatrixWorld(true); U.body.getWorldQuaternion(_qm);
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(_qm), up = new THREE.Vector3(0, 1, 0).applyQuaternion(_qm), right = new THREE.Vector3(-1, 0, 0).applyQuaternion(_qm);
  const S = L.rarm.getWorldPosition(new THREE.Vector3());
  const reach = S.distanceTo(L.rfa.getWorldPosition(new THREE.Vector3())) + L.rfa.getWorldPosition(new THREE.Vector3()).distanceTo(L.rh.getWorldPosition(new THREE.Vector3()));
  const aim = f.clone().multiplyScalar(Math.cos(pitch)).addScaledVector(up, Math.sin(pitch));
  const down = up.clone().multiplyScalar(Math.cos(pitch)).addScaledVector(f, -Math.sin(pitch));
  const T = knife ? S.clone().addScaledVector(f, reach * 0.55).addScaledVector(up, -reach * 0.5).addScaledVector(right, reach * 0.05)
                  : S.clone().addScaledVector(aim, reach * RIF[0]).addScaledVector(down, -reach * RIF[1]).addScaledVector(right, -reach * RIF[2]);
  armIK(L.rarm, L.rfa, L.rh, T, up.clone().negate().addScaledVector(right, 0.7).addScaledVector(f, -0.3));
}
const RIF = (Q.get('rif') || '0.52,0.34,0.22').split(',').map(Number);   // 右手位置：往前 / 往下 / 往里（按手臂长度的比例）
const wrapA = (x) => Math.atan2(Math.sin(x), Math.cos(x));
function levelHead(U, k) {
  const H = U.headBone, T = U.legs.htop; if (!H || !T) return;
  U.root.updateMatrixWorld(true);
  const cur = T.getWorldPosition(new THREE.Vector3()).sub(H.getWorldPosition(new THREE.Vector3())).normalize();
  const q = new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(cur, _up0), k);
  H.parent.getWorldQuaternion(_qp);
  H.quaternion.premultiply(_qp.clone().invert().multiply(q).multiply(_qp)); H.updateMatrixWorld(true);
}
function supportHand(U) {
  const L = U.legs; if (!L.larm || !L.lfa || !L.lh || !L.rarm || !U.muzzle) return;
  U.pivot.updateMatrixWorld(true);
  const C = U.pivot.getWorldPosition(new THREE.Vector3()), M = U.muzzle.getWorldPosition(new THREE.Vector3());
  const T = C.lerp(M, GRIP_AT[U.kind] ?? 0.45); T.y -= 0.035;
  const right = L.rarm.getWorldPosition(new THREE.Vector3()).sub(L.larm.getWorldPosition(new THREE.Vector3())).normalize();
  armIK(L.larm, L.lfa, L.lh, T, new THREE.Vector3(0, -1, 0).addScaledVector(right, -0.7));
}
const GRIP_AT = { ak47: 0.45, m4a1: 0.45, awp: 0.4, shotgun: 0.5, mp5: 0.4 };
function pistolArms(U) {
  const L = U.legs; if (!L.rarm || !L.larm) return;
  U.root.updateMatrixWorld(true);
  const fwd = U.pivot.getWorldDirection(new THREE.Vector3());
  // 步枪姿势是侧身的：先把胸口转正对着瞄准方向、两肩放平（双手平举手枪）
  if (U.spine) {
    const f = new THREE.Vector3(fwd.x, 0, fwd.z).normalize(), want = new THREE.Vector3(-f.z, 0, f.x);
    const sh = L.rarm.getWorldPosition(new THREE.Vector3()).sub(L.larm.getWorldPosition(new THREE.Vector3()));
    const hz = new THREE.Vector3(sh.x, 0, sh.z).normalize();
    rotWorld(U.spine, _up, Math.atan2(hz.x * want.z - hz.z * want.x, hz.dot(want)) * -1);
    const sh2 = L.rarm.getWorldPosition(new THREE.Vector3()).sub(L.larm.getWorldPosition(new THREE.Vector3()));
    rotWorld(U.spine, f, Math.atan2(sh2.y, Math.hypot(sh2.x, sh2.z)));
  }
  const R = L.rarm.getWorldPosition(new THREE.Vector3()), Lw = L.larm.getWorldPosition(new THREE.Vector3());
  const right = R.clone().sub(Lw), half = right.length() / 2; right.normalize();
  const reach = L.rfa.getWorldPosition(new THREE.Vector3()).distanceTo(R) + L.rh.getWorldPosition(new THREE.Vector3()).distanceTo(L.rfa.getWorldPosition(new THREE.Vector3()));
  const T = R.clone().lerp(Lw, 0.5).addScaledVector(fwd, reach * 0.86).add(new THREE.Vector3(0, -0.07, 0)).addScaledVector(right, half * 0.15);
  armIK(L.rarm, L.rfa, L.rh, T, new THREE.Vector3(0, -1, 0).addScaledVector(right, 0.8));
  armIK(L.larm, L.lfa, L.lh, T.clone().addScaledVector(right, -0.035).add(new THREE.Vector3(0, -0.035, 0)), new THREE.Vector3(0, -1, 0).addScaledVector(right, -0.8));
}
// 倒地：枪脱手——从手边甩出去，0.45 秒落到身旁地上、侧躺弹一下（不再死死粘在手上斜指天空）
function dropGun(r, U, p, tin, i0) {
  if (tin < 0) { if (U.drop) U.drop.visible = false; return; }
  U.gunObj.visible = false;
  if (!U.drop || U.drop.userData.kind !== U.kind) {
    if (U.drop) scene.remove(U.drop);
    U.drop = new THREE.Group(); const g = makeGun(U.kind); g.position.set(0, 0, 0); U.drop.add(g); U.drop.userData.kind = U.kind;
    U.drop.traverse(o => { if (o.name === 'muzzle') o.visible = false; });
    scene.add(U.drop);
  }
  if (U._dropKey !== `${r.round}:${i0}`) {   // 每次死亡算一次落点：往身体右前方甩，落点被墙挡就落在脚边
    U._dropKey = `${r.round}:${i0}`;
    const sc = scNow(r, U.id), h = (U.id * 13 + i0 * 7) % 10 / 10, yaw = p.yaw + (h - 0.5) * 1.6 + 0.6;
    const o = new THREE.Vector3(p.x, 0.4, p.z), dir = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
    const L = Math.min(0.9 * sc, clearBetween(o, o.clone().addScaledVector(dir, 0.9 * sc)) - 0.25);
    U._drop = { x0: p.x + Math.cos(p.yaw) * 0.25 * sc, z0: p.z + Math.sin(p.yaw) * 0.25 * sc, x1: p.x + dir.x * Math.max(0.2, L), z1: p.z + dir.z * Math.max(0.2, L), y0: 1.15 * sc, ry: Math.PI / 2 - p.yaw + (h - 0.5) * 2.4, roll: h > 0.5 ? 1 : -1, sc };
  }
  const D = U._drop, k = Math.min(1, tin / 0.45), e = k * k, bounce = tin > 0.45 ? Math.max(0, Math.sin((tin - 0.45) / 0.18 * Math.PI)) * 0.06 * D.sc * (tin < 0.63 ? 1 : 0) : 0;
  const rest = 0.05 * D.sc;
  U.drop.visible = true;
  U.drop.scale.setScalar(D.sc);
  U.drop.position.set(D.x0 + (D.x1 - D.x0) * Math.sqrt(k), D.y0 + (rest - D.y0) * e + bounce, D.z0 + (D.z1 - D.z0) * Math.sqrt(k));
  U.drop.rotation.set(0, D.ry + k * 0.6 * D.roll, D.roll * Math.PI / 2 * Math.min(1, k * 1.3));
}
function poseUnits(r, t) {
  for (const U of units) {
    const p = unitAt(r, U.id, t);
    U.root.position.set(p.x, 0, p.z);
    U.root.rotation.y = Math.PI / 2 - (PLAY && U.id === 0 && p.alive && human ? human.yaw : p.yaw);   // 真人：身体朝向直接跟鼠标，不等下一个 tick
    U.root.scale.setScalar(sizeNow(r, U.id, t));   // 缩小术 / 泰坦巨人（变的那一回合开头有弹性动画）
    U.state = p;
    if (U._chestRef === undefined && U.legs.sp0) U._chestRef = chestRef(U);
    U.ring.visible = p.alive;
    // 动画：当前状态 + 上一状态做 0.15 秒交叉淡入
    const A = r.anim[U.id], i = Math.min(A.st.length - 1, p.i0);
    const s = A.st[i], i0 = A.start[i];
    const prev = i0 > 0 ? A.st[i0 - 1] : s, p0 = i0 > 0 ? A.start[i0 - 1] : 0;
    // 死亡：不用 fall 动作的前半段（那是踉跄几步、扭身挥手，看着诡异），直接从当前姿势顺势瘫倒到 fall 结尾的躺地姿势（0.55 秒，先慢后快）
    // 复活：从躺地慢慢站起来（0.6 秒）
    const tin = t - i0 * tick, isF = s === 'fall', kF = Math.min(1, tin / 0.55);
    const w = isF ? kF * kF * (3 - 2 * kF) : Math.min(1, tin / (prev === 'fall' ? 0.6 : 0.15));
    for (const n of ANIMS) U.actions[n].setEffectiveWeight(0);
    U.actions.aim.setEffectiveWeight(0);
    const set = (n, time, wt) => { const a = U.actions[n]; const d = a.getClip().duration; a.time = n === 'fall' ? Math.min(time, d - 0.01) : time % d; a.setEffectiveWeight(a.getEffectiveWeight() + wt); };
    // 跑 = 走路动作快放（直立持枪跑，像 CS；原 run 动作前倾太狠）
    // 开火 = 站姿下身（shoot 动作原片 9 秒长、下身带后仰和交叉步，用了就像被打得往后仰）
    const S = n => n === 'run' ? 'walk' : n === 'shoot' ? 'idle' : n, R = n => n === 'run' ? RUN_RATE : 1;
    // 锁定模式下倒地不用 fall 动作（从旧模型套过来的，新模型会头嵌进身体）：整个人保持站姿僵直，向后 / 侧面倒下
    if (LOCK_UP) { if (isF) set('idle', 0, w); else set(S(s), tin * R(s), w); if (w < 1) set(prev === 'fall' ? 'idle' : S(prev), prev === 'fall' ? 0 : (t - p0 * tick) * R(prev), 1 - w); }
    else {
    if (isF) set('fall', FALL_T0 + Math.min(1, tin / 1.6) * (U.actions.fall.getClip().duration - 0.02 - FALL_T0), w);
    else set(S(s), tin * R(s), w);
    if (w < 1) set(S(prev), (t - p0 * tick) * R(prev), 1 - w);
    }
    // 上身：活着时一直是持枪姿势（开火那一帧往后顶一下），倒地时交给 fall
    const upW = LOCK_UP ? 1 : s === 'fall' ? (w < 1 ? 1 - w : 0) : 1;
    if (upW > 0) { const a = U.actions.aim, d = a.getClip().duration; a.time = AIM_T * d; a.setEffectiveWeight(upW); }
    for (const [b, q] of U.legs.rest || []) b.quaternion.copy(q);   // 有的动作（shoot）不带腿的轨道：先复位，不然腿的转动会一帧帧累加
    U.mixer.update(0);
    // 僵直倒地的角度：0 → 站着，1 → 躺平（死亡 0.55 秒倒下，复活 0.6 秒站起）
    const lieW = isF ? w : prev === 'fall' && w < 1 ? 1 - w : 0;
    const pitch = p.alive ? p.pitch : 0;
    U.pivot.rotation.x = -pitch + (LOCK_UP ? lieW * 1.15 : 0);   // 倒地：枪顺着身体压到胸前，不朝天竖着
    // 被打中：往后一缩（0.2 秒）
    let flinch = 0;
    const j1 = Math.floor(t / tick);
    let hf = 0;
    for (let j = Math.max(0, j1 - 5); j <= j1; j++) for (const e of r.evAt?.[j] || []) if (e.e === 'damage' && e.to === U.id && t >= e.t) {
      const k = 1 - (t - e.t) / 0.25; if (k <= 0) continue;
      flinch = Math.max(flinch, k * (e.dmg >= 40 ? 1.4 : 1)); if (e.part === 'head') hf = Math.max(hf, k);
    }
    U.body.rotation.x = -flinch * 0.14; U.body.rotation.z = 0; U.body.position.z = -flinch * 0.08;
    if (LOCK_UP && lieW > 0) {
      // 倒的方向按人和回合换着来：后仰 / 向左 / 向右；稍微不到 90°，看着像瘫在地上而不是一块板
      // 往空地那边倒：从默认方向起依次试 后 / 右 / 左，找身后 1.8 米内没墙没箱子的方向（不然半个身子插进墙里）
      if (U._lieR !== r || U._lieI !== i0) {
        U._lieR = r; U._lieI = i0;
        const sc = scNow(r, U.id), d0 = (U.id * 7 + i0) % 4, o = new THREE.Vector3(p.x, 0.45, p.z), q = new THREE.Quaternion().setFromAxisAngle(_up, Math.PI / 2 - p.yaw);
        const L4 = [[0, 0, -1], [0, 0, -1], [-1, 0, 0], [1, 0, 0]];   // 局部：后、后、右（rotation.z>0）、左
        let best = d0, bestFree = -1;
        for (const k of [d0, 0, 2, 3]) { const v = new THREE.Vector3(...L4[k]).applyQuaternion(q); const free = clearBetween(o, o.clone().addScaledVector(v, 1.9 * sc)); if (free > bestFree + 0.05) { best = k; bestFree = free; } if (free >= 1.85 * sc) { best = k; break; } }
        U._lieDir = best;
      }
      const dir = U._lieDir, ang = (Math.PI / 2 - 0.06) * lieW;
      if (dir < 2) U.body.rotation.x = -ang; else U.body.rotation.z = dir === 2 ? ang : -ang;
    }
    if (LOCK_UP) {
      // 上半身彻底固定：胯只留前后左右的晃动（去掉水平扭转），脊椎、脖子、头直接摆成模型自己的直立站姿，
      // 再按瞄准俯仰微微前后倾；双手用 IK 握枪（右手在胸前、左手扶护木）。动作片段里的上身一律不用。
      standUpper(U);
      bend(U, pitch * 0.22, 0);
      if (U.headBone) bendBone(U, U.headBone, pitch * 0.45 + hf * 0.35, 0);
      if (!PISTOLS.has(U.kind) || !p.alive) rifleArm(U, pitch, !!(p.flags & 16));
    } else {
      if (U.legs.sp0 && U.legs.rarm && U.legs.larm && upW > 0) rotWorld(U.legs.sp0, _up, -wrapA(U._chestRef - chestYaw(U)) * upW);
      if (U.spine && p.alive) U.spine.rotation.x += -pitch * 0.6;
      if (U.headBone && hf > 0) { U.headBone.rotation.x -= hf * 0.35; U.headBone.rotation.z += hf * 0.12; }
    }
    // 蹲 / 跳：绕身体右侧的轴转腿（世界坐标，左右腿骨轴向不同也不怕）：大腿往前抬、小腿往后折，再把身体放低到脚踩地
    // 蹲：画面上只蹲到六成深（全蹲裙子会插进地里，膝盖也往里扣得很怪）
    const L = U.legs, cr = p.alive ? Math.max(0, Math.min(1, p.crouch)) * CR_VIS * (1 - lieW) : 0, air = p.alive && (p.flags & 64) ? Math.min(1, 0.35 + p.y / 0.3) : 0;
    U.root.position.y = p.alive ? p.y : 0;
    U.body.position.y = 0;
    // 躺地：fall 结尾的姿势整个人悬空十几厘米（侧躺），按最低的骨头把身体压到贴地
    if (lieW > 0) {
      if (!U._lowB) { U._lowB = []; U.model.traverse(o => { if (o.isBone && /(Hips|Head|HeadTop_End|Hand|Foot|Spine2|Leg)$/i.test(o.name)) U._lowB.push(o); }); }
      U.root.updateMatrixWorld(true);
      let mn = 1e9; for (const b of U._lowB) mn = Math.min(mn, b.getWorldPosition(_v).y);
      const sc = scNow(r, U.id), gap = mn - (p.alive ? p.y || 0 : 0) - (LOCK_UP ? 0.1 : 0.06) * sc;
      if (gap > 0 || LOCK_UP) U.body.position.y = -gap * lieW;   // 僵直倒下时后背会插进地里：也要往上抬
    }
    if (L.lu && L.thigh && (cr > 0.005 || air > 0)) {
      U.root.updateMatrixWorld(true);
      _ax.set(-Math.sin(p.yaw), 0, Math.cos(p.yaw));
      const th = cr * CR_TH + air * 0.8, kn = cr * CR_KN + air * 1.5;
      for (const [up, lo, ft, ts] of [[L.lu, L.ll, L.lf, 1], [L.ru, L.rl, L.rf, 0.75]]) {
        rotWorld(up, _ax, th * ts); rotWorld(lo, _ax, -kn * ts); if (ft) rotWorld(ft, _ax, (kn - th) * ts * 0.9);
      }
      if (cr > 0.005 && L.lf) {
        const fy = Math.min(L.lf.getWorldPosition(_v).y, L.rf.getWorldPosition(_v).y) - (p.y || 0);
        U.body.position.y = -(fy - L.ankle) * Math.min(1, cr * 3);
      }
      if (LOCK_UP) bend(U, -cr * 0.3, 0); else if (U.spine) U.spine.rotation.x += cr * 0.18;
    }
    // 手里拿的：刀 / 雷 / 枪
    const UE = unitEv(r)[U.id];
    const sl = p.alive ? nearEv(UE.slash, t, 0.16, 0.32) : null;
    const th = p.alive ? nearEv(UE.thr, t, 0.38, 0.32) : null;
    const knifeOn = p.alive && ((p.flags & 16) || sl), nadeOn = th && t < th.t, throwing = !!th || (p.alive && (p.flags & 32));
    U.knifeObj.visible = !!knifeOn && !nadeOn; U.nadeObj.visible = !!nadeOn; U.gunObj.visible = !knifeOn && !throwing;
    U.gunObj.position.z = 0.02; U.pivot.rotation.y = 0; U.pivot.rotation.z = 0;
    dropGun(r, U, p, isF ? tin : -1, i0);
    if (sl) {
      // 挥刀：先往右后拉，再从右往左横劈过去，收回
      const a = (t - sl.t + 0.16) / 0.48;
      const phi = a < 0.33 ? a / 0.33 : a < 0.5 ? 1 - (a - 0.33) / 0.17 * 2.1 : -1.1 + (a - 0.5) / 0.5 * 1.1;
      if (LOCK_UP) bend(U, -Math.max(0, -phi) * 0.15, phi * 0.55); else if (U.spine) { U.spine.rotation.y += phi * 0.55; U.spine.rotation.x += Math.max(0, -phi) * 0.15; }
      if (U.legs.rarm) { U.root.updateMatrixWorld(true); rotWorld(U.legs.rarm, _up, phi * 0.8); }
      U.pivot.rotation.y = phi * 1.1; U.pivot.rotation.x += -0.25 + Math.max(0, -phi) * 0.4; U.pivot.rotation.z = -phi * 0.6;
    } else if (knifeOn) U.pivot.rotation.x = 0.35;   // 拿刀跑：刀尖朝前下
    if (th) {
      // 扔雷：举过肩往后仰 → 甩出去 → 收手
      const a = (t - th.t + 0.38) / 0.38, b = (t - th.t) / 0.32;
      const up = t < th.t ? Math.min(1, a * 1.4) : Math.max(0, 1 - b * 3);
      const fw = t < th.t ? 0 : Math.sin(Math.min(1, b) * Math.PI);
      if (LOCK_UP) bend(U, up * 0.35 - fw * 0.45, up * 0.5 - fw * 0.35); else if (U.spine) { U.spine.rotation.x += -up * 0.35 + fw * 0.45; U.spine.rotation.y += up * 0.5 - fw * 0.35; }
      if (U.legs.rarm) { U.root.updateMatrixWorld(true); _ax.set(-Math.sin(p.yaw), 0, Math.cos(p.yaw)); rotWorld(U.legs.rarm, _ax, up * 2.0 - fw * 0.6); }
      U.pivot.rotation.x = -up * 2.2 + fw * 0.8;
    } else if (p.alive && (p.flags & 32)) U.pivot.rotation.x = 0.6;
    // 开火后坐 + 连发上跳（AK 最明显）
    const ls = p.alive && !knifeOn && !throwing ? lastBefore(UE.shots, t) : null;
    if (ls) {
      const age = t - ls.t, K = KICK[U.kind] || KICK.ak47, reset = WEAPONS[U.gun]?.recoilReset || 0.3;
      const k = age < 0.11 ? Math.min(1, age / 0.012) * (1 - age / 0.11) : 0;
      U.gunObj.position.z = 0.02 - K[0] * k;
      U.pivot.rotation.x -= K[1] * k;
      const rec = WEAPONS[U.gun]?.recoil;
      if (rec && rec.length > 1 && age < reset + 0.15) {
        const q = rec[Math.min(ls.idx, rec.length - 1)], f = age < reset ? 1 - 0.4 * age / reset : 0.6 * (1 - (age - reset) / 0.15);
        U.pivot.rotation.x -= q[1] * SPRAY_VIS * f; U.pivot.rotation.y += q[0] * SPRAY_VIS * f;
        if (LOCK_UP) bend(U, q[1] * SPRAY_VIS * f * 0.35, 0); else if (U.spine) U.spine.rotation.x -= q[1] * SPRAY_VIS * f * 0.35;
      }
    }
    // 加特林：预转 / 开火时枪管转
    if (U.barrels && p.alive) { const spin = (p.flags & 128) || (ls && t - ls.t < 0.25); if (spin) U.barrels.rotation.z = t * 42; }
    U.pivot.visible = p.alive || LOCK_UP || (t - i0 * tick) < 0.15;   // 锁定模式：枪跟着人一起倒在地上
    if (p.alive && !knifeOn && !throwing && PISTOLS.has(U.kind)) pistolArms(U);
    if (!LOCK_UP && (U.isNew || HEAD_ALL) && p.alive) levelHead(U, HEAD_LEVEL);
    // 枪握在右手上（每帧跟手），枪口朝视线方向
    if (U.hand) {
      U.root.updateMatrixWorld(true);
      U.body.worldToLocal(U.hand.getWorldPosition(_v));
      U.pivot.position.set(_v.x, _v.y, _v.z);
      // 长枪：左手扶到护木上（原来左手按动作自己摆，常常举在半空不碰枪）
      if ((p.alive || LOCK_UP) && !knifeOn && !throwing && !PISTOLS.has(U.kind) && U.kind !== 'minigun') supportHand(U);
    }
  }
}

// ---------- 摄像机 ----------
const camState = { pos: new THREE.Vector3(0, 30, 30), look: new THREE.Vector3() };
// 越肩机位的方向（yaw 取最近 0.35 秒平均）和想去的位置；不管墙
function shoulderWant(r, id, t, q) {
  const p = unitAt(r, id, t);
  let sy = 0, cy = 0, sp = 0, n = 0;
  for (let k = 0; k <= 7; k++) { const o = unitAt(r, id, Math.max(0, t - k * 0.05)); sy += Math.sin(o.yaw); cy += Math.cos(o.yaw); sp += o.pitch; n++; }
  const yaw = Math.atan2(sy, cy), pitch = Math.max(-0.5, Math.min(0.4, sp / n));
  const fx = Math.cos(yaw), fz = Math.sin(yaw), rx = -fz, rz = fx;
  // 海克斯体型（泰坦 ×1.35、缩小 ×0.65）：镜头跟着体型放大缩小，不然泰坦的身子会挡满屏幕
  const sc = scNow(r, id), k = Math.max(1, sc);
  const eye = new THREE.Vector3(p.x, RULES.eye * sc + 0.12, p.z);
  const kk = Math.pow(k, 1.3), back = (p.alive ? lerp(3.3, 6.5, q) : 4.2) * kk, side = (p.alive ? lerp(0.8, 0.2, q) : 0.3) * kk, up = (p.alive ? lerp(0.55, 3.4, q) : 1.6) * k;
  const want = new THREE.Vector3(p.x - fx * back + rx * side, eye.y + up, p.z - fz * back + rz * side);
  return { p, yaw, pitch, fx, fz, rx, rz, eye, want };
}
// 头顶到镜头之间能退多远：打 5 条射线（中间 + 左右上下各偏 0.35 米），取最近的；射线擦过墙角也不会一帧拉近一帧弹回
function shoulderRoom(S) {
  const { eye, want, rx, rz } = S, L = eye.distanceTo(want);
  let room = L;
  for (const [ox, oy, oz] of [[0, 0, 0], [rx * 0.35, 0, rz * 0.35], [-rx * 0.35, 0, -rz * 0.35], [0, 0.35, 0], [0, -0.3, 0]]) {
    const tx = want.x + ox, ty = want.y + oy, tz = want.z + oz, dx = tx - eye.x, dy = ty - eye.y, dz = tz - eye.z, l = Math.hypot(dx, dy, dz);
    const hit = MAP.rayWorld(eye.x, eye.y, eye.z, dx / l, dy / l, dz / l, l + 0.3);
    if (hit && hit.t < l + 0.3) room = Math.min(room, (hit.t - 0.35) * L / l);
  }
  return Math.max(0.3, room) / L;
}
function shoulderCam(r, id, t, out, q = 0) {
  // 越肩：身后 2.7 米、右肩 0.7 米、眼睛上方 0.35 米；yaw 取最近 0.35 秒的平均（不晃）
  const S = shoulderWant(r, id, t, q);
  // 防穿墙：前后 0.4 秒各算一次能退多远，取平均（镜头被墙逼近时慢慢推进、慢慢退出，不跳）；但不能比现在这一刻更远
  let f = 0, nf = 0; const f0 = shoulderRoom(S);
  for (const dt_ of [-0.4, -0.2, 0.2, 0.4]) { const tt = t + dt_; if (tt < 0 || tt > (r.frames.length - 1) * tick) continue; f += shoulderRoom(shoulderWant(r, id, tt, q)); nf++; }
  const frac = Math.min(f0, (f + f0) / (nf + 1));
  const p = S.p;
  const { pitch, fx, fz, rx, rz, eye } = S;
  const want = S.want.clone().sub(eye).multiplyScalar(frac).add(eye);
  const look = new THREE.Vector3(p.x + fx * 12 * Math.cos(pitch) + rx * 0.4, eye.y + Math.sin(pitch) * 12 * (1 - q) - 0.3 - q * 2.2, p.z + fz * 12 * Math.cos(pitch) + rz * 0.4);
  // 被墙逼近（退不开）或人正对着墙站：镜头往上抬、往下看，变成斜上方俯拍，不贴背、不拍满屏的墙
  if (CAM_LIFT) {
    const sc = Math.max(1, scNow(r, id));
    const fwd = clearBetween(eye, new THREE.Vector3(eye.x + fx * 6, eye.y, eye.z + fz * 6));
    const wall = Math.max(0, Math.min(1, (3 - fwd) / 2.2)), tight = Math.max(0, Math.min(1, (0.8 - frac) / 0.5));
    const lift = Math.max(wall * 0.8, tight) * 1.9 * sc;
    if (lift > 0.02) {
      const top = clearBetween(want, new THREE.Vector3(want.x, want.y + lift + 0.4, want.z)) - 0.4;
      const l = Math.max(0, Math.min(lift, top));
      want.y += l;
      look.lerp(new THREE.Vector3(p.x + fx * 3, 0.6 * sc, p.z + fz * 3), Math.min(1, l / (1.9 * sc)) * 0.75);
    }
    // 镜头和人之间隔着矮箱子（镜头蹲在箱子后面拍，画面下半截全是箱子）：一点点往上抬，抬到能看见人胸口为止
    const chest = new THREE.Vector3(p.x, (p.y || 0) + 1.1 * sc, p.z);
    for (let k = 0; k < 6; k++) {
      const L = want.distanceTo(chest);
      if (clearBetween(want, chest) >= L - 0.1) break;
      const up = clearBetween(want, new THREE.Vector3(want.x, want.y + 0.65, want.z));
      if (up < 0.6) break;
      want.y += 0.25 * sc;
    }
  }
  // 抬高以后（巨人头顶已高过矮墙）再试着往后退：在新高度上身后常常是空的
  { const hz = Math.hypot(want.x - p.x, want.z - p.z), wantHz = Math.hypot(S.want.x - p.x, S.want.z - p.z);
    if (want.y > eye.y + 0.5 && hz < wantHz * 0.8) {
      const dx = -fx, dz = -fz, room = clearBetween(want, new THREE.Vector3(want.x + dx * (wantHz - hz), want.y, want.z + dz * (wantHz - hz))) - 0.4;
      const lim = Math.max(0, Math.min(wantHz - hz, room)), sc = scNow(r, id), chest = new THREE.Vector3(p.x, (p.y || 0) + 1.1 * sc, p.z), c = new THREE.Vector3();
      let go = 0;
      for (let g = 0.5; g <= lim + 1e-6; g += 0.5) { c.set(want.x + dx * g, want.y, want.z + dz * g); if (clearBetween(c, chest) < c.distanceTo(chest) - 0.2) break; go = g; }   // 退到看不见人为止
      want.x += dx * go; want.z += dz * go;
    } }
  // 镜头被墙逼到人头顶正上方（巨人在窄巷里常见）：往下看人，不然人掉出画面底边
  { const sc = scNow(r, id), hz = Math.hypot(want.x - p.x, want.z - p.z), vt = want.y - (p.y || 0) - 1.1 * sc;
    if (sc > 1.15 && p.alive) look.lerp(new THREE.Vector3(p.x + fx * 4 * sc, (p.y || 0) + 0.6 * sc, p.z + fz * 4 * sc), Math.min(0.45, (sc - 1) * 0.35));   // 巨人：镜头稍微往下压，身体留在画面下三分之一而不是只露个头
    if (vt > hz * 0.7) look.lerp(new THREE.Vector3(p.x + fx * 1.2 * sc, (p.y || 0) + 0.7 * sc, p.z + fz * 1.2 * sc), Math.min(0.92, (vt / Math.max(0.3, hz) - 0.7) / 1.2)); }
  clampCam(want);
  out.pos.copy(want); out.look.copy(look);
  return out;
}
const CAM_LIFT = Q.get('lift') !== '0';
function clampCam(v) {
  const B = MAP.BOUNDS;
  v.x = Math.max(B.x0 + 0.35, Math.min(B.x1 - 0.35, v.x)); v.z = Math.max(B.z0 + 0.35, Math.min(B.z1 - 0.35, v.z));
  v.y = Math.max(0.4, v.y);
  return v;
}
function bombCam(r, t, segKind, segT, out) {
  const ex = r.events.find(e => e.e === 'bomb_explode'); if (!ex) return null;
  const tt = segKind === 'outro' ? ex.t + segT : t; if (tt < ex.t - 2.5) return null;
  if (bombCam.r !== r) {   // 每回合选一次：8 个方向里找一个看得见包的高位机位
    bombCam.r = r; bombCam.a = 0;
    for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; tmpB.pos.set(ex.x + Math.cos(a) * 11, 8, ex.z + Math.sin(a) * 11); tmpB.look.set(ex.x, 0.4, ex.z); if (clearBetween(tmpB.pos, tmpB.look) >= tmpB.pos.distanceTo(tmpB.look) - 0.2) { bombCam.a = a; break; } }
  }
  const a = bombCam.a + (tt - ex.t) * 0.05, d = 11 + Math.max(0, tt - ex.t) * 0.8;
  out.pos.set(ex.x + Math.cos(a) * d, 8 + Math.max(0, tt - ex.t) * 0.6, ex.z + Math.sin(a) * d); out.look.set(ex.x, 0.4, ex.z);
  return out;
}
function overview(T, out, side = 0) {
  const a = T * 0.08 + side * Math.PI;
  out.pos.set(Math.cos(a) * 30, 24, Math.sin(a) * 22 + 6); out.look.set(0, 0, 0);
  return out;
}
const tmpA = { pos: new THREE.Vector3(), look: new THREE.Vector3() }, tmpB = { pos: new THREE.Vector3(), look: new THREE.Vector3() };
// 两点之间是否通视（镜头别隔着墙拍）
function clearBetween(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, L = Math.hypot(dx, dy, dz);
  const h = MAP.rayWorld(a.x, a.y, a.z, dx / L, dy / L, dz / L, L);
  return !h || h.t >= L - 0.05 ? L : h.t;
}
// 击杀特写：近距离从侧面拍两个人（对枪的正侧面），远距离从开枪的人肩后拍过去
let camShows = null;   // HUD 上「镜头 · 谁」
function killCam(r, win, t, out) {
  let k = win.kills[0];
  for (const o of win.kills) if (o.t <= t + 0.35) k = o;
  camShows = k.by;
  const u = (t - win.t0) / Math.max(0.01, win.t1 - win.t0);
  const a = unitAt(r, k.by, Math.min(t, k.t)), b = unitAt(r, k.id, Math.min(t, k.t));
  const dx = b.x - a.x, dz = b.z - a.z, d = Math.max(0.5, Math.hypot(dx, dz)), fx = dx / d, fz = dz / d, rx = -fz, rz = fx;
  const sA = Math.max(1, scNow(r, k.by)), sB = Math.max(1, scNow(r, k.id)), sAB = Math.max(sA, sB);
  out.fov = 42;
  // 两人同框的侧面近景（刀杀、贴脸对枪）
  const twoShot = (R, h, fov) => {
    k.side ??= (() => {
      const mid = new THREE.Vector3((a.x + b.x) / 2, 1.3, (a.z + b.z) / 2); let best = null;
      for (const sgn of [1, -1]) { const c = new THREE.Vector3(mid.x - fz * R * sgn, h, mid.z + fx * R * sgn); const free = Math.min(clearBetween(mid, c), clearBetween(new THREE.Vector3(a.x, 1.3, a.z), c), clearBetween(new THREE.Vector3(b.x, 1.3, b.z), c)); if (!best || free > best.free) best = { sgn, free }; }
      if (best.free >= 2.1) return { sgn: best.sgn, R: Math.min(R, best.free - 0.25) };
      // 侧面被墙挡（窄巷）：改从出手的人身后斜上方拍，或从挨刀的人身后拍
      for (const [P, Qv] of [[a, b], [b, a]]) {
        const ex = Qv.x - P.x, ez = Qv.z - P.z, L = Math.hypot(ex, ez) || 1, ux = ex / L, uz = ez / L, o = new THREE.Vector3(P.x, 1.4, P.z);
        for (const sd of [0.6, -0.6]) { const c = new THREE.Vector3(P.x - ux * 1.9 - uz * sd, 1.75, P.z - uz * 1.9 + ux * sd); if (clearBetween(o, c) >= 1.95) return { behind: c, from: P === a ? 'a' : 'b' }; }
      }
      return { sgn: best.sgn, R: Math.max(1.4, best.free - 0.25) };
    })();
    if (k.side.behind) { const T_ = k.side.from === 'a' ? b : a; out.pos.copy(k.side.behind); out.look.set(T_.x, 1.0, T_.z); out.fov = 50; return clampCam(out.pos), out; }
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, S = k.side.sgn, D = k.side.R * (1.06 - 0.12 * u), drift = (u - 0.5) * 0.5;
    out.pos.set(mx - fz * D * S + fx * drift, h, mz + fx * D * S + fz * drift); out.look.set(mx, 1.1 - 0.15 * u, mz); out.fov = fov;
    return clampCam(out.pos), out;
  };
  if (k.gun === 'knife') return twoShot(Math.max(2.4, d * 0.7 + 1.8) * sAB, 1.4 * Math.sqrt(sAB), 46);
  if (k.gun === 'he') {
    // 雷杀：离爆点 4~6 米，爆点和被炸的人都在画面里
    const B = r.events.find(e => e.e === 'boom' && e.by === k.by && Math.abs(e.t - k.t) < 0.1) || { x: b.x, z: b.z };
    k.hecam ??= (() => {
      const bx = b.x - B.x, bz = b.z - B.z, L = Math.hypot(bx, bz) || 1, ux = bx / L, uz = bz / L, c0 = new THREE.Vector3(B.x, 0.8, B.z);
      let best = null;
      for (const ang of [1.3, -1.3, 0.9, -0.9, 1.8, -1.8, 2.5, -2.5]) {
        const c = Math.cos(ang), s_ = Math.sin(ang), vx = ux * c - uz * s_, vz = uz * c + ux * s_, R = 5.2;
        const p = new THREE.Vector3(B.x + vx * R, 2.1, B.z + vz * R), free = Math.min(clearBetween(c0, p), clearBetween(new THREE.Vector3(b.x, 1.1, b.z), p) + 0.6);
        if (!best || free > best.free + 0.2) best = { p, free };
        if (free >= R - 0.1) break;
      }
      if (best.free < 3) best.p = new THREE.Vector3(B.x - ux * 2, 7, B.z - uz * 2);
      return best.p;
    })();
    out.pos.copy(k.hecam).lerp(new THREE.Vector3(B.x, 0.8, B.z), 0.1 * u);
    out.look.set(lerp(B.x, b.x, 0.35), 0.9, lerp(B.z, b.z, 0.35)); out.fov = 56; camShows = k.id;
    return clampCam(out.pos), out;
  }
  if (d < 3.5) return twoShot(Math.max(2.4, d * 0.8 + 1.6) * sAB, 1.45 * Math.sqrt(sAB), 44);
  // 枪杀：先贴着开枪的人肩膀拍（看准星和后坐），子弹打到前 0.18 秒切到被打的人身边，看他中弹倒下
  if (t >= k.t - 0.18) {
    const bv = new THREE.Vector3(b.x, 1.2 * sB, b.z), R = 2.7 * sB;
    k.vcam ??= (() => {
      let best = null;
      for (const ang of [1.15, -1.15, 0.75, -0.75, 1.6, -1.6, 2.3, -2.3]) {
        const c = Math.cos(ang), s_ = Math.sin(ang), vx = -fx * c + fz * s_, vz = -fz * c - fx * s_;
        const p = new THREE.Vector3(b.x + vx * R, 1.5 * Math.sqrt(sB), b.z + vz * R);
        // 也看一眼膝盖高度：中间隔着矮墙/箱子的话画面下半截全是墙，算它不通
        const free = Math.min(clearBetween(bv, p), clearBetween(p, bv), clearBetween(p, new THREE.Vector3(b.x, 0.45, b.z)) + 0.35);
        if (!best || free > best.free + 0.15) best = { p, free };
        if (free >= R - 0.05) break;
      }
      if (best.free < R) {
        // 八个方向都隔着矮墙：抬高到墙头上方俯拍，而不是贴到人脸上
        const hi = new THREE.Vector3(best.p.x, 2.6 * sB, best.p.z);
        if (clearBetween(hi, new THREE.Vector3(b.x, 0.6, b.z)) > hi.distanceTo(new THREE.Vector3(b.x, 0.6, b.z)) - 0.1 && clearBetween(bv, hi) > 1.8) best.p = hi;
        else best.p.lerpVectors(bv, best.p, Math.max(0.3 + 0.25 * (sB - 1), (best.free - 0.3) / R));
      }
      return best.p;
    })();
    const tt = Math.min(1, (t - k.t + 0.18) / 0.9), e = tt * tt * (3 - 2 * tt);
    out.pos.copy(k.vcam).lerp(bv, 0.14 * e);
    out.look.set(b.x, lerp(1.1, 0.55, e) * sB, b.z);
    out.fov = 44; camShows = k.id;
    return clampCam(out.pos), out;
  }
  // 肩后近景：右肩 → 左肩 → 稍高，挑第一个不被墙挡的
  const eyeOf = (P) => new THREE.Vector3(P.x, RULES.eye * sA + (P.y || 0) - (P.crouch || 0) * 0.45 * sA, P.z);
  const eye = eyeOf(a);
  // 机位候选（身后距离, 右偏, 上抬）；最后一个几乎贴着眼睛（开枪那一刻弹道是通的，这个位置基本一定看得见）
  const opts = [[1.4, 0.45, 0.22], [1.4, -0.45, 0.22], [1.9, 0.6, 0.6], [1.9, -0.6, 0.6], [1.1, 0.35, 0.5], [1.1, -0.35, 0.5], [0.75, 0.22, 0.18], [0.75, -0.22, 0.18], [0.35, 0.1, 0.12]];
  // 挑机位：这一杀在镜头里的整段时间（窗口开始或上一杀之后 → 切到受害者特写前），每个采样时刻镜头都得完整看到受害者，镜头和开枪的人之间也不能隔墙
  k.pick ??= (() => {
    const prev = win.kills.filter(o => o.t < k.t - 1e-6).pop(), s0 = prev ? prev.t + 0.35 : win.t0, s1 = Math.max(s0, k.t - 0.18);
    let best = 0, bs = -1;
    for (let j = 0; j < opts.length; j++) {
      const [bk, sd, up] = opts[j]; let worst = 1;
      for (let q = 0; q <= 5; q++) {
        const ts = lerp(s0, s1, q / 5), A = unitAt(r, k.by, ts), B = unitAt(r, k.id, ts);
        const ex = B.x - A.x, ez = B.z - A.z, dd = Math.max(0.5, Math.hypot(ex, ez)), gx = ex / dd, gz = ez / dd, hx = -gz, hz = gx;
        const e = eyeOf(A), c = new THREE.Vector3(A.x - gx * bk * sA * sA + hx * sd * sA * sA, e.y + up * sA, A.z - gz * bk * sA * sA + hz * sd * sA * sA);
        const vb = new THREE.Vector3(B.x, (1.2 - (B.crouch || 0) * 0.4) * sB, B.z), L1 = Math.hypot(bk * sA * sA, sd * sA * sA, up * sA), L2 = c.distanceTo(vb);
        worst = Math.min(worst, Math.min(1, clearBetween(e, c) / (L1 - 0.05)), Math.min(1, Math.min(clearBetween(c, vb), clearBetween(vb, c)) / (L2 - 0.3)));
      }
      if (worst >= 0.999) return j;
      if (worst > bs + 1e-3) { bs = worst; best = j; }
    }
    return best;
  })();
  const [bk0, sd0, up0] = opts[k.pick], bk = bk0 * sA * sA, sd = sd0 * sA * sA, up = up0 * sA, back = bk * lerp(1, 0.85, u);
  out.pos.set(a.x - fx * back + rx * sd, eye.y + up, a.z - fz * back + rz * sd);
  out.fov = d < 8 ? 42 : Math.max(20, 42 - (d - 8) * 0.9);
  out.look.set(b.x, 1.15 - (b.crouch || 0) * 0.4, b.z);
  return clampCam(out.pos), out;
}
// 回合结束：绕最后一个倒下的人转一圈
function orbitCam(r, segT, out) {
  const k = [...r.events].reverse().find(e => e.e === 'kill');
  if (!k) return null;
  const sv = Math.max(1, scNow(r, k.id)), v = unitAt(r, k.id, k.t), c = new THREE.Vector3(v.x, 0.9 * sv, v.z);
  let R = 4.6 * sv;
  // 起始角：挑一个整段转下来都不被墙挡的方向
  r.orbitA ??= (() => {
    let best = 0, bs = -1;
    for (let j = 0; j < 16; j++) {
      const a0 = j / 16 * Math.PI * 2; let m = 9;
      for (let q = 0; q <= 4; q++) { const a = a0 + q / 4 * OUTRO * 0.32; m = Math.min(m, clearBetween(c, new THREE.Vector3(c.x + Math.cos(a) * R, 2.3 * sv, c.z + Math.sin(a) * R))); }
      if (m > bs) { bs = m; best = a0; }
    }
    return best;
  })();
  const ang = r.orbitA + segT * 0.32;
  const want = new THREE.Vector3(c.x + Math.cos(ang) * R, 2.3 * sv, c.z + Math.sin(ang) * R);
  const L = clearBetween(c, want); if (L < R) want.lerpVectors(c, want, Math.max(0.35 + 0.2 * (sv - 1), (L - 0.3) / R));
  out.pos.copy(clampCam(want)); out.look.set(c.x, 0.6 * sv, c.z);
  camShows = k.by;
  return out;
}
// 手动镜头：1 导播 2 跟拍（Q/E 换人）3 全景；录制用 ?cam=director|follow:3|overview
let camMode = (Q.get('cam') || 'director').split(':')[0], followId = +((Q.get('cam') || '').split(':')[1] || 0);
// 两个机位之间滑过去；中间隔着墙（直线会穿墙）就直接硬切到新机位
function slideCam(from, to, e) {
  const L = from.pos.distanceTo(to.pos);
  if (L > 0.2 && clearBetween(from.pos, to.pos) < L - 0.1) { camState.pos.copy(to.pos); camState.look.copy(to.look); return camState; }
  camState.pos.lerpVectors(from.pos, to.pos, e); camState.look.lerpVectors(from.look, to.look, e);
  return camState;
}
function directedCam(r, t, segKind, segT, win) {
  camShows = null; camState.fov = null;
  if (camMode === 'overview' && segKind !== 'final') return overview(segT + r.round * 3, camState);
  if (camMode === 'follow' && segKind === 'play') { camShows = followId; return shoulderCam(r, followId, t, camState, 0); }
  if (segKind === 'intro') return overview(segT + r.round * 3, camState);
  if (segKind === 'final') return overview(segT, camState, 1);
  if (BOMB_ON && (segKind === 'play' || segKind === 'outro') && bombCam(r, t, segKind, segT, camState)) return camState;   // 爆炸前 2.5 秒到收尾：高位拍包点，看清这一炸
  // 变身那 2.6 秒（弹性长大 + 落定）优先于击杀镜头：开局 2 秒内就有人开枪时，不然变身会被抢掉
  if (!(HEX_ON && segKind === 'play' && t < GROW.delay + GROW.dur + 0.4 && sizeChanges(r).some(c => units[c.id].state?.alive)) && win) return killCam(r, win, t, camState);
  if (HEX_ON && segKind === 'play' && t < GROW.delay + GROW.show) {
    const c = sizeChanges(r).find(c => units[c.id].state?.alive);
    if (c) { camShows = c.id; return growCam(r, c, t, camState) || shoulderCam(r, c.id, t, camState, 0); }   // 正面拍不了就越肩跟拍（距离按最终体型定，人在画面里长大）
  }
  // 收尾：最后一杀若有慢动作窗口（终结杀都有），接着用近景击杀镜头（受害者特写 / 手雷爆点），不切远景环绕
  if (segKind === 'outro') {
    const fw = r.slow?.[r.slow.length - 1], last = (r.frames.length - 1) * tick;
    if (fw && last - fw.kills[fw.kills.length - 1].t < 1.5) return killCam(r, fw, t, camState);
  }
  if (segKind === 'outro' && orbitCam(r, segT, camState)) return camState;
  const i = Math.min(r.cam.focus.length - 1, Math.floor(t / tick));
  const id = r.cam.focus[i], since = r.cam.start[i] * tick;
  const fi = Math.min(r.cam.q.length - 1, t / tick), q0 = r.cam.q[Math.floor(fi)], q1 = r.cam.q[Math.min(r.cam.q.length - 1, Math.floor(fi) + 1)];
  const q = lerp(q0, q1, fi - Math.floor(fi));
  shoulderCam(r, id, t, tmpA, q);
  // 刚切人：0.5 秒从上一个人的机位滑过来
  const k = (t - since) / 0.8;
  // 刚从击杀特写出来：从特写机位滑回来
  const lastWin = r.slow?.findLast?.(w => w.t1 <= t && t - w.t1 < 0.8);
  if (lastWin) {
    killCam(r, lastWin, lastWin.t1, tmpB); camShows = null;
    const e0 = (t - lastWin.t1) / 0.8, e = e0 * e0 * (3 - 2 * e0);
    return slideCam(tmpB, tmpA, e);
  }
  if (k < 1 && r.cam.start[i] > 0) {
    const prevId = r.cam.focus[r.cam.start[i] - 1];
    shoulderCam(r, prevId, t, tmpB, q);
    // 两个人隔得远：直接硬切，不要飞过半张地图
    if (tmpB.pos.distanceTo(tmpA.pos) > 14) { camState.pos.copy(tmpA.pos); camState.look.copy(tmpA.look); return camState; }
    const e = k * k * (3 - 2 * k);
    return slideCam(tmpB, tmpA, e);
  }
  camState.pos.copy(tmpA.pos); camState.look.copy(tmpA.look);
  return camState;
}

// ---------- 声音（真人模式 / 浏览器里看时）----------
const AUD = { ctx: null, buf: {}, last: -1 };
const SND = { glock: 'cs-glock', usp: 'cs-usp', ak47: 'cs-ak47', m4a1: 'cs-m4a1', awp: 'cs-awp', deagle: 'cs-deagle', shotgun: 'cs-shotgun', mp5: 'cs-mp5', bolt: 'cs-bolt', pump: 'cs-pump', shell: 'cs-shell', impact: 'cs-impact', ricochet: 'cs-ricochet',
  minigun: 'cs-minigun', spin: 'cs-spin', he: 'cs-he', bounce: 'cs-nade-bounce', pin: 'cs-pin', swish: 'cs-knife-swish', khit: 'cs-knife-hit', stab: 'cs-knife-stab', land: 'cs-land',
  step: 'footstep-wet', hit: 'cs-hit', kill: 'kill-tick', reload: 'reload-mag-out', reloaded: 'reload-mag-in', hurt: 'player-hurt', head: 'cs-headshot',
  bodyfall: 'cs-bodyfall', rstart: 'cs-round-start', rend: 'cs-round-end', card: 'cs-hex-card', c4beep: 'cs-c4-beep', c4press: 'cs-c4-press', c4def: 'cs-c4-defuse', c4boom: 'cs-c4-boom',
  st1: 'cs-step-stone1', st2: 'cs-step-stone2', st3: 'cs-step-stone3', st4: 'cs-step-stone4', sw1: 'cs-step-wet1', sw2: 'cs-step-wet2', grow: 'cs-grow', shrink: 'cs-shrink', tstep: 'cs-titan-step' };
const AMB = MAP_Q === 'dust' ? ['ambience-desert.wav', 0.3] : ['ambience-rain-city.wav', 0.18];   // 沙城白天：风；新东京：雨夜
const SHOT_VOL = { glock: 0.8, usp: 0.7, ak47: 0.95, m4a1: 0.85, awp: 1.35, deagle: 1.15, shotgun: 1.2, mp5: 0.7, minigun: 0.5 };
async function audioInit() {
  if (Q.get('mute') === '1') return;   // ?mute=1：完全不出声（自动测试默认带上）
  if (AUD.ctx || REC) return;
  AUD.ctx = new AudioContext();
  await Promise.all(Object.values(SND).map(async n => {
    try { AUD.buf[n] = await AUD.ctx.decodeAudioData(await (await fetch(`./audio/${n}.mp3`)).arrayBuffer()); } catch { }
  }));
  try {
    const amb = await AUD.ctx.decodeAudioData(await (await fetch('./audio/' + AMB[0])).arrayBuffer());
    const s = AUD.ctx.createBufferSource(); s.buffer = amb; s.loop = true; const g = AUD.ctx.createGain(); g.gain.value = AMB[1]; s.connect(g).connect(AUD.ctx.destination); s.start();
  } catch { }
}
const recSounds = [];
let sndBase = 0, sndNow = 0, sndMap = null, sndRate = 1;   // 录屏时：回合时间 → 全片时间的偏移；当前声音的回合时间
function play(name, x, z, vol = 1, rate = 1, delay = 0) {
  const d = Math.hypot(x - camera.position.x, z - camera.position.z);
  const gain = vol / (1 + d / 9);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const dir = new THREE.Vector3(x - camera.position.x, 0, z - camera.position.z).normalize();
  const panV = d < 0.5 ? 0 : Math.max(-1, Math.min(1, dir.dot(right) * 0.8));
  rate *= sndRate;
  // 远处的声音发闷（高频先没）：像 CS 里隔一条街听到的枪声
  const lp = Math.round(Math.min(18000, 18000 / (1 + Math.max(0, d - 7) / 7)));
  if (REC) { recSounds.push({ t: +(sndMap ? sndMap(sndNow + delay) : sndBase + sndNow + delay).toFixed(3), n: name, g: +gain.toFixed(3), p: +panV.toFixed(2), r: +rate.toFixed(3), ...(lp < 17000 ? { lp } : {}) }); return; }
  const A = AUD.ctx, b = AUD.buf[name]; if (!A || !b) return;
  const g = A.createGain(); g.gain.value = gain;
  const pan = A.createStereoPanner();
  pan.pan.value = panV;
  const s = A.createBufferSource(); s.buffer = b; s.playbackRate.value = rate * (0.96 + Math.random() * 0.08);
  const f = A.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp;
  s.connect(f).connect(g).connect(pan).connect(A.destination); s.start(A.currentTime + delay);
}
function soundsBetween(r, t0, t1) {
  if ((!AUD.ctx && !REC) || t1 <= t0 || t1 - t0 > 0.5) return;
  for (let j = Math.floor(t0 / tick); j <= Math.floor(t1 / tick); j++) for (const e of r.evAt?.[j] || []) {
    if (e.t <= t0 || e.t > t1) continue;
    sndNow = e.t;
    if (e.e === 'shot') {
      const U = units[e.by], u = U.state; play(SND[U.kind], u.x, u.z, SHOT_VOL[U.kind]);
      if (U.kind === 'awp') play(SND.bolt, u.x, u.z, 0.55, 1, 0.45);
      if (U.kind === 'shotgun') play(SND.pump, u.x, u.z, 0.6, 1, 0.3);
      const dc = Math.hypot(u.x - camera.position.x, u.z - camera.position.z);
      if (dc < 9 && (U.kind !== 'ak47' && U.kind !== 'm4a1' && U.kind !== 'mp5' && U.kind !== 'minigun' || Math.round(e.t * 20) % 3 === 0)) play(SND.shell, u.x, u.z, 0.22, 0.9 + (e.t * 7 % 1) * 0.25, U.kind === 'awp' ? 1.1 : U.kind === 'shotgun' ? 0.85 : 0.5);
      // 子弹打在镜头附近的墙上：噗 / 偶尔跳弹
      for (const ray of e.rays) {
        if (ray[3] != null && ray[3] >= 0) continue;
        const di = Math.hypot(ray[0] - camera.position.x, ray[2] - camera.position.z); if (di > 12) continue;
        const dd = Math.hypot(ray[0] - u.x, ray[2] - u.z) / 700;
        play((Math.round(ray[0] * 13 + ray[2] * 7) & 7) === 0 ? SND.ricochet : SND.impact, ray[0], ray[2], U.kind === 'shotgun' ? 0.25 : 0.45, 1, dd);
        if (U.kind === 'shotgun') break;
      }
    }
    if (e.e === 'nade') { play(SND.pin, e.o[0], e.o[2], 0.5); play(SND.bounce, e.land[0], e.land[1], 0.7, 1, e.tl); }
    if (e.e === 'boom' && !e.c4) play(SND.he, e.x, e.z, 1.7);
    if (e.e === 'bomb_explode') { play(SND.c4boom, e.x, e.z, 4.5); play(SND.he, e.x, e.z, 2.5, 0.7); }
    if (e.e === 'plant_start') { const u = units[e.id].state; play(SND.c4press, u.x, u.z, 1.1); }
    if (e.e === 'defuse_start') { const u = units[e.id].state; play(SND.c4def, u.x, u.z, 1.2); }
    if (e.e === 'defuse') { const u = units[e.id].state; play(SND.c4def, u.x, u.z, 1.4, 1.25); }
    if (e.e === 'slash') { const u = units[e.by].state; play(SND.swish, u.x, u.z, 0.8); }
    if (e.e === 'land') { const u = units[e.id].state; play(SND.land, u.x, u.z, 0.45); }
    if (e.e === 'jump') { const u = units[e.id].state; play(SND.step, u.x, u.z, 0.35); }
    if (e.e === 'damage' && e.gun === 'knife') { const u = units[e.to].state; play(e.back ? SND.stab : SND.khit, u.x, u.z, 1.1); }
    else if (e.e === 'damage' && e.gun === 'he') { const u = units[e.to].state; play(SND.hit, u.x, u.z, 0.6); }
    else if (e.e === 'damage') { const u = units[e.to].state; if (e.part === 'head') play(SND.head, u.x, u.z, 1.1); else play(SND.hit, u.x, u.z, 0.85); if (PLAY && e.to === 0) play(SND.hurt, u.x, u.z, 0.8); }
    if (e.e === 'kill') { const u = units[e.id].state; play(SND.bodyfall, u.x, u.z, 0.9, 1, 0.4); }
    if (e.e === 'kill' && PLAY && e.by === 0) play(SND.kill, camera.position.x, camera.position.z, 1);
    if (e.e === 'reload') { const u = units[e.id].state; play(SND.reload, u.x, u.z, 0.6); }
    if (e.e === 'reloaded') { const u = units[e.id].state; play(SND.reloaded, u.x, u.z, 0.6); }
  }
  // 体型海克斯：变大＝低频蓄力 + 落点重击（落点对上弹性长大那一下），变小＝卡通下滑音
  if (HEX_ON) for (const c of sizeChanges(r)) {
    const big = c.to > c.from, ts = GROW.delay - (big ? 0.3 : 0);
    if (ts > t0 && ts <= t1 && units[c.id].state?.alive !== false) { sndNow = ts; const u = units[c.id].state; play(big ? SND.grow : SND.shrink, u.x, u.z, big ? 1.5 : 1.1); }
  }
  // C4 滴滴声：越到后面越快
  if (BOMB_ON) for (const bt of r.c4?.beeps || []) if (bt > t0 && bt <= t1) { sndNow = bt; play(SND.c4beep, r.c4.x, r.c4.z, 1.3); }
  // 加特林开始预转：呜——
  for (let j = Math.floor(t0 / tick) + 1; j <= Math.floor(t1 / tick) && j < r.frames.length; j++) for (const U of units) {
    if (U.kind !== 'minigun' || j < 1) continue;
    const f = r.frames[j].u[U.id][6], f0 = r.frames[j - 1].u[U.id][6];
    if ((f & 128) && !(f0 & 128)) { sndNow = j * tick; const p = r.frames[j].u[U.id]; play(SND.spin, p[0], p[1], 0.55); }
  }
  // 脚步声（CS 最重要的信息声）：跑 0.34 秒一步、声音大；慢走 0.5 秒一步、很轻；蹲着走没声音
  // 沙城踩石板（4 个变体轮换），新东京踩水
  for (const U of units) {
    const p = U.state; if (!p?.alive || (p.flags & 2) || p.crouch > 0.3 || (p.y || 0) > 0.05) continue;
    const full = WEAPONS[U.gun].speed, run = p.speed >= full * 0.62; if (p.speed < full * 0.2) continue;
    const sz = HEX_ON ? sizeNow(r, U.id, t1) : 1;   // 泰坦步子慢、每步一声闷咚；缩小的人小碎步、声音尖
    const per = (run ? 0.34 : 0.5) * (sz > 1.3 ? 1.35 : sz < 0.7 ? 0.72 : 1), off = U.id * 0.07;
    const ph0 = Math.floor((t0 + off) / per), ph1 = Math.floor((t1 + off) / per);
    if (ph1 > ph0) {
      sndNow = ph1 * per - off;
      const nm = MAP_Q === 'dust' ? SND['st' + (1 + (ph1 + U.id) % 4)] : SND['sw' + (1 + (ph1 + U.id) % 2)];
      const rt = (0.94 + ((ph1 * 7 + U.id) % 5) * 0.03) * (sz > 1.3 ? 0.72 : sz < 0.7 ? 1.45 : 1);
      play(nm, p.x, p.z, (run ? 0.75 : 0.28) * (sz < 0.7 ? 0.6 : 1), rt);
      if (sz > 1.3) play(SND.tstep, p.x, p.z, run ? 1.1 : 0.5, 0.95 + ((ph1 + U.id) % 3) * 0.05);
    }
  }
}

// ---------- HUD ----------
function text(s, x, y, size, color, align = 'left', weight = 600) {
  ctx.font = `${weight} ${size}px -apple-system, "PingFang SC", "Hiragino Sans GB", sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.fillStyle = color; ctx.fillText(s, x, y);
}
function rrect(x, y, w, h, rad, fill) { ctx.beginPath(); ctx.roundRect(x, y, w, h, rad); ctx.fillStyle = fill; ctx.fill(); }
// ---------- 经典竞技（爆破）----------
const SIDE_COL = { T: '#e8b04a', CT: '#6fa8ff' };
function sideTag(k, x, y, S, align) {
  ctx.font = `900 ${12 * S}px -apple-system, sans-serif`; const w = ctx.measureText(k).width + 12 * S, x0 = align === 'right' ? x - w : x;
  rrect(x0, y - 10 * S, w, 20 * S, 4 * S, SIDE_COL[k]); text(k, x0 + w / 2, y, 12 * S, '#141821', 'center', 900);
}
// 每回合预处理：C4 爆炸 = 中心一个大火球 + 一圈错开 0.3 秒的火球；滴滴声越到后面越快
function c4Prep(r) {
  if (r.c4) return;
  const pl = r.events.find(e => e.e === 'plant'), ex = r.events.find(e => e.e === 'bomb_explode');
  r.c4 = { beeps: [], x: pl?.x ?? 0, z: pl?.z ?? 0 };
  if (ex) [[0, 0, 2.8, 0], [2.4, 0.9, 1.7, 0.05], [-2, 1.7, 1.6, 0.09], [0.7, -2.5, 1.8, 0.13], [-2.6, -1.3, 1.5, 0.18], [2.8, -1.9, 1.4, 0.23], [-0.5, 3, 1.5, 0.28], [4.2, 0.2, 1.2, 0.33], [-4, 0.4, 1.2, 0.36]]
    .forEach(([dx, dz, sc, dt], k) => r.events.push({ e: 'boom', t: ex.t + dt, x: ex.x + dx, z: ex.z + dz, by: 90 + k, s: sc, c4: 1 }));
  if (pl) {
    const end = r.events.find(e => e.e === 'defuse' || e.e === 'bomb_explode')?.t ?? (r.frames.length - 1) * tick, timer = pl.at - pl.t;
    for (let bt = pl.t + 0.4; bt < end - 0.05;) { r.c4.beeps.push(+bt.toFixed(3)); const rem = pl.at - bt; bt += Math.max(0.13, 1.0 * Math.pow(rem / timer, 1.1)); }
  }
}
// 场景里的包点标记和 C4
let BV = null;
function bombVisInit() {
  BV = { sites: [] };
  for (const [k, st] of Object.entries(MAP.TAC.bomb?.sites || {})) {
    const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d');
    g.strokeStyle = 'rgba(230,60,40,.75)'; g.lineWidth = 14; g.setLineDash([38, 22]); g.beginPath(); g.arc(256, 256, 236, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(220,50,30,.16)'; g.beginPath(); g.arc(256, 256, 230, 0, Math.PI * 2); g.fill();
    // 包点字母：立在包点上空的牌子（永远朝向镜头），墙能挡住
    const c2 = document.createElement('canvas'); c2.width = c2.height = 256; const g2 = c2.getContext('2d');
    g2.fillStyle = 'rgba(200,40,25,.85)'; g2.beginPath(); g2.roundRect(28, 28, 200, 200, 36); g2.fill();
    g2.font = '900 170px Impact, -apple-system, sans-serif'; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillStyle = '#fff'; g2.fillText(k, 128, 138);
    const t2 = new THREE.CanvasTexture(c2); t2.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t2, transparent: true, opacity: 0.9 })); sp.scale.setScalar(1.3); sp.position.set(st.x, 3.6, st.z); scene.add(sp);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(st.r * 2, st.r * 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, fog: true }));
    m.rotation.x = -Math.PI / 2; m.rotation.z = Math.PI / 2; m.position.set(st.x, 0.03, st.z); m.renderOrder = 2; scene.add(m); BV.sites.push(m);
  }
  const bomb = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.13, 0.22), new THREE.MeshStandardMaterial({ color: 0x5b5a3c, roughness: 0.8 }));
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.12), new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.5 }));
  pad.position.set(0.05, 0.08, 0);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.135, 0.225), new THREE.MeshStandardMaterial({ color: 0x2b2b2b }));
  tape.position.x = -0.1;
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), new THREE.MeshBasicMaterial({ color: 0x401010 }));
  led.position.set(-0.04, 0.085, 0.04);
  const light = new THREE.PointLight(0xff2a1a, 0, 3.5, 1.6); light.position.set(0, 0.35, 0);
  bomb.add(body, pad, tape, led, light); bomb.visible = false; scene.add(bomb);
  Object.assign(BV, { bomb, led, light });
}
function bombVis(r, t) {
  if (!BV) bombVisInit();
  const f = r.frames[Math.min(r.frames.length - 1, Math.max(0, Math.floor(t / tick)))], b = f?.bomb;
  const B = BV.bomb; BV.light.intensity = 0; BV.led.material.color.setHex(0x401010);
  if (!b || b[0] === 4) { B.visible = false; return; }
  B.visible = true;
  if (b[0] === 0 && b[3] >= 0) {   // 背在带包的人背上
    const p = unitAt(r, b[3], t); if (!p.alive) { B.visible = false; return; }
    const sc = r.hex?.scale?.[b[3]] ?? 1;
    B.position.set(p.x - Math.cos(p.yaw) * 0.22, (1.12 - (p.crouch || 0) * 0.35) * sc + (p.y || 0), p.z - Math.sin(p.yaw) * 0.22); B.rotation.set(0, -p.yaw, 0.15);
  } else { B.position.set(b[1], 0.07, b[2]); B.rotation.set(0, (b[1] * 7 + b[2] * 3) % 6.28, 0); }
  if (b[0] === 2) {   // 已下：红灯跟着滴声闪
    let last = -9; for (const bt of r.c4?.beeps || []) { if (bt <= t) last = bt; else break; }
    const on = t - last < 0.09;
    BV.led.material.color.setHex(on ? 0xff3020 : 0x501010); BV.light.intensity = on ? 2.4 : 0.25;
  } else if (b[0] === 3) BV.led.material.color.setHex(0x30c0ff);
}
// 口令：画面上方中间，最近 5 秒的队内喊话（T / CT 各留最新一条）
const CALL_ICON = { plan: '📋', go: '▶', rotate: '↻', collapse: '⇄', drop: '📦', time: '⏱', plant: '💣', alert: '⚠', adjust: '💬', defuse: '✂', save: '💰' };
function wrapText(str, maxW) {
  const out = []; let line = '';
  for (const ch of str) { if (ctx.measureText(line + ch).width > maxW && line) { out.push(line); line = ch; } else line += ch; }
  if (line) out.push(line); return out;
}
function callToasts(r, t, S) {
  const W = hud.width, tt = tTeamOf(r), latest = {};
  for (const e of r.events) { if (e.e !== 'call') continue; if (e.t > t) break; if (t - e.t < 5 && e.kind !== 'plan') latest[e.team] = e; }   // 开场打法已经在战术板上讲过
  const list = Object.values(latest).sort((a, b) => a.t - b.t);
  let y = 64 * S;
  for (const e of list) {
    const a = Math.min(1, (t - e.t) / 0.25, (5 - (t - e.t)) / 0.4), side = e.team === tt ? 'T' : 'CT';
    ctx.font = `600 ${14 * S}px -apple-system, "PingFang SC", sans-serif`;
    const lines = wrapText(e.text, 560 * S), h = (16 + lines.length * 19) * S, w = 640 * S, x = W / 2 - w / 2;
    ctx.globalAlpha = a;
    rrect(x, y, w, h, 7 * S, 'rgba(8,12,20,.74)'); rrect(x, y, 5 * S, h, 3 * S, SIDE_COL[side]);
    text(`${CALL_ICON[e.kind] || '💬'} ${side}`, x + 14 * S, y + 17 * S, 12 * S, SIDE_COL[side], 'left', 800);
    lines.forEach((l, i) => text(l, x + 64 * S, y + (17 + i * 19) * S, 14 * S, '#eef3f8', 'left', 600));
    { const ai = e.src === 'ai' && e.kind === 'plan';   // 只有开局战术是模型原话；局内转点、下包、保枪等是游戏 AI 规则喊话
    text(ai ? '局内原话' : '游戏 AI 指挥', x + w - 10 * S, y + h - 9 * S, 9 * S, ai ? '#facc15' : '#8a96a8', 'right', 600); }
    ctx.globalAlpha = 1; y += h + 6 * S;
  }
}
// 下包 / 拆包进度条（画面下方中间）
function actBar(r, t, S) {
  const f = r.frames[Math.min(r.frames.length - 1, Math.max(0, Math.floor(t / tick)))]; if (!f?.bomb || f.bomb[0] >= 3 || t > r.frames.length * tick - 0.1) return;
  let who = -1, kind = null;
  for (let id = 0; id < lineup.length; id++) { const fl = f.u[id][6]; if (f.u[id][4] > 0 && (fl & 256)) { who = id; kind = 'plant'; } if (f.u[id][4] > 0 && (fl & 512)) { who = id; kind = 'defuse'; } }
  if (who < 0) return;
  const W = hud.width, H = hud.height, w = 420 * S, x = W / 2 - w / 2, y = H * 0.8, k = Math.max(0, Math.min(1, f.bomb[4]));
  const ds = kind === 'defuse' ? r.events.findLast?.(e => e.e === 'defuse_start' && e.id === who && e.t <= t) : null;
  const label = kind === 'plant' ? `${charOf(who).name} 正在下包` : `${charOf(who).name} 正在拆包${ds?.kit ? '（有拆弹钳，5 秒）' : '（没钳子，10 秒）'}`;
  rrect(x, y, w, 46 * S, 8 * S, 'rgba(8,12,20,.78)');
  text(label, x + 14 * S, y + 15 * S, 14 * S, kind === 'plant' ? SIDE_COL.T : SIDE_COL.CT, 'left', 800);
  if (kind === 'defuse' && f.bomb[5] >= 0) text(`炸弹还剩 ${f.bomb[5].toFixed(1)} 秒`, x + w - 14 * S, y + 15 * S, 12 * S, f.bomb[5] < 5 ? '#ff5a5a' : '#cfd8e6', 'right', 700);
  rrect(x + 14 * S, y + 29 * S, w - 28 * S, 9 * S, 4 * S, 'rgba(255,255,255,.14)');
  rrect(x + 14 * S, y + 29 * S, (w - 28 * S) * k, 9 * S, 4 * S, kind === 'plant' ? SIDE_COL.T : SIDE_COL.CT);
}
// 回合开场战术板：小地图上画两队的打法（T 走哪条路、CT 站哪里），两边写指挥原话
function tacBoard(r, st, dur, S, alpha) {
  const W = hud.width, H = hud.height, TB = MAP.TAC.bomb; if (!TB) return;
  const tt = tTeamOf(r), plans = {};
  for (const e of r.events) { if (e.e === 'call' && e.kind === 'plan' && e.t < 0.5) plans[e.team] = e; }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(6,9,14,.86)'; ctx.fillRect(0, 0, W, H);
  text(`第 ${r.round} 回合 · 战术板`, W / 2, 40 * S, 26 * S, '#fff', 'center', 800);
  const half = match.rules?.half ?? 4;
  text(r.round === 1 ? '上半场开始' : r.round === half + 1 ? '下半场：两队换边' : `比分 ${scoreBefore(r).join(' : ')}`, W / 2, 70 * S, 13 * S, '#9aa6b8', 'center', 600);
  // 小地图
  const Bd = MAP.BOUNDS, mw = Bd.x1 - Bd.x0, mh = Bd.z1 - Bd.z0, w = 600 * S, h = w * mh / mw, x0 = W / 2 - w / 2, y0 = 96 * S;
  const P = (x, z) => [x0 + (x - Bd.x0) / mw * w, y0 + (z - Bd.z0) / mh * h];
  rrect(x0, y0, w, h, 10 * S, 'rgba(96,102,114,.55)');
  for (const b of MAP.BOXES) { if (b.vis === false) continue; ctx.fillStyle = b.h >= 1.6 ? 'rgba(14,18,26,.92)' : 'rgba(44,50,62,.8)'; const [a1, b1] = P(b.x - b.w / 2, b.z - b.d / 2); ctx.fillRect(a1, b1, Math.max(1, b.w / mw * w), Math.max(1, b.d / mh * h)); }
  for (const [k, s2] of Object.entries(TB.sites)) { const [sx, sy] = P(s2.x, s2.z); ctx.fillStyle = 'rgba(255,70,50,.25)'; ctx.beginPath(); ctx.arc(sx, sy, s2.r / mw * w, 0, 7); ctx.fill(); text(k, sx, sy, 26 * S, 'rgba(255,110,90,.95)', 'center', 900); }
  const grow = Math.min(1, Math.max(0, (st - 0.4) / 1.8));
  // T 路线（假打用虚线）
  const tp = plans[tt], byKey = {};
  for (const [id, key, fake] of tp?.arrows || []) (byKey[key + (fake ? '*' : '')] ??= { key, fake, ids: [] }).ids.push(id);
  Object.values(byKey).forEach((g, gi) => {
    const pts = TB.routes[g.key]?.map(([x, z]) => P(x, z)); if (!pts) return;
    let L = 0; const seg = []; for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(d); L += d; }
    let rem = L * grow, end = pts[0];
    ctx.strokeStyle = SIDE_COL.T; ctx.lineWidth = 4 * S; ctx.lineCap = 'round'; ctx.setLineDash(g.fake ? [10 * S, 8 * S] : []);
    ctx.beginPath(); ctx.moveTo(...pts[0]);
    for (let i = 1; i < pts.length && rem > 0; i++) { const k = Math.min(1, rem / seg[i - 1]); end = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k]; ctx.lineTo(...end); rem -= seg[i - 1]; }
    ctx.stroke(); ctx.setLineDash([]);
    if (grow > 0.05) { const prev = pts[Math.max(0, pts.findIndex((p, i) => i > 0 && seg.slice(0, i).reduce((a, b) => a + b, 0) >= L * grow) - 1)] || pts[0]; const ang = Math.atan2(end[1] - prev[1], end[0] - prev[0]); ctx.fillStyle = SIDE_COL.T; ctx.beginPath(); ctx.moveTo(end[0] + Math.cos(ang) * 12 * S, end[1] + Math.sin(ang) * 12 * S); ctx.lineTo(end[0] + Math.cos(ang + 2.4) * 10 * S, end[1] + Math.sin(ang + 2.4) * 10 * S); ctx.lineTo(end[0] + Math.cos(ang - 2.4) * 10 * S, end[1] + Math.sin(ang - 2.4) * 10 * S); ctx.fill(); }
    const lp = pts[Math.min(pts.length - 1, 2 + gi)], nm = g.ids.map(i => charOf(i).name).join('、') + (g.fake ? '（假打）' : '');
    ctx.font = `700 ${12 * S}px -apple-system, "PingFang SC", sans-serif`; const tw = ctx.measureText(nm).width + 12 * S;
    rrect(lp[0] - tw / 2, lp[1] - 24 * S + gi * 4 * S, tw, 18 * S, 4 * S, 'rgba(40,28,8,.9)'); text(nm, lp[0], lp[1] - 15 * S + gi * 4 * S, 12 * S, SIDE_COL.T, 'center', 700);
  });
  // CT 站位
  const cp = plans[1 - tt];
  if (st > 1.2) for (const [id, spot, peek] of cp?.arrows || []) {
    const sp = TB.ct[spot]; if (!sp) continue;
    const [px, py] = P(...sp.at), [lx, ly] = P(...sp.look), ang = Math.atan2(ly - py, lx - px);
    ctx.strokeStyle = 'rgba(111,168,255,.55)'; ctx.lineWidth = 2 * S; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + Math.cos(ang) * 34 * S, py + Math.sin(ang) * 34 * S); ctx.stroke();
    ctx.fillStyle = SIDE_COL.CT; ctx.beginPath(); ctx.arc(px, py, 7 * S, 0, 7); ctx.fill();
    const same = (cp.arrows.filter(a => a[1] === spot).findIndex(a => a[0] === id));
    text(charOf(id).name + (peek ? '（前压）' : ''), px, py + (14 + same * 14) * S, 11 * S, '#cfe0ff', 'center', 700);
  }
  // 两边：打法名 + 指挥原话
  const panel = (e, side, team, x) => {
    if (!e) return;
    const pw = 270 * S; rrect(x, y0, pw, h, 10 * S, 'rgba(14,18,26,.9)'); rrect(x, y0, pw, 5 * S, 3 * S, SIDE_COL[side]);
    text(side === 'T' ? 'T · 进攻方' : 'CT · 防守方', x + 14 * S, y0 + 24 * S, 12 * S, SIDE_COL[side], 'left', 800);
    const ig = match.igl?.[team], NTm = match.teams[0].lineup.length, igI = ig ? match.teams[team].lineup.indexOf(ig) : -1;
    text(match.teams[team].name + (igI >= 0 ? `  ·  指挥：${charOf(team * NTm + igI).name}` : ''), x + 14 * S, y0 + 44 * S, 11 * S, TEAM_COL[team], 'left', 600);
    text(PLAN_NAME[e.plan] || e.plan, x + 14 * S, y0 + 76 * S, 22 * S, '#fff', 'left', 900);
    ctx.font = `600 ${14 * S}px -apple-system, "PingFang SC", sans-serif`;
    const ql = wrapText(`「${e.text}」`, pw - 28 * S).slice(0, e.think ? 3 : 7);
    ql.forEach((l, i) => text(l, x + 14 * S, y0 + (110 + i * 21) * S, 14 * S, '#dfe6ee', 'left', 600));
    if (e.think && e.src === 'ai') {
      const ty = 110 + ql.length * 21 + 14;
      text('指挥思路', x + 14 * S, y0 + ty * S, 11 * S, '#facc15', 'left', 800);
      ctx.font = `500 ${12.5 * S}px -apple-system, "PingFang SC", sans-serif`;
      wrapText(e.think, pw - 28 * S).slice(0, 4).forEach((l, i) => text(l, x + 14 * S, y0 + (ty + 20 + i * 18) * S, 12.5 * S, '#aab4c3', 'left', 500));
    }
    text(e.src === 'ai' ? '局内原话' : '游戏 AI 指挥（规则生成）', x + 14 * S, y0 + h - 14 * S, 10 * S, e.src === 'ai' ? '#facc15' : '#8a96a8', 'left', 600);
  };
  panel(plans[tt], 'T', tt, x0 - 286 * S); panel(plans[1 - tt], 'CT', 1 - tt, x0 + w + 16 * S);
  ctx.globalAlpha = 1;
}

function drawHud(r, t, seg) {
  const W = hud.width, H = hud.height, S = H / 720;
  ctx.clearRect(0, 0, W, H);
  if (seg.kind === 'final') { ctx.fillStyle = 'rgba(4,6,10,.38)'; ctx.fillRect(0, 0, W, H); finalBoard(S); return; }   // 终局只留结算板：比分条、名册、击杀条都收掉
  const score = r.result && seg.kind !== 'play' && seg.kind !== 'intro' ? r.result.score : scoreBefore(r);
  // 顶部比分
  const cx = W / 2;
  rrect(cx - 250 * S, 10 * S, 500 * S, 44 * S, 8 * S, 'rgba(8,12,20,.72)');
  // 队名是五个人名连起来的，太长就缩字号，保证不压到两侧的 T / CT 标
  const nmFs = [0, 1].map(i => { ctx.font = `600 ${15 * S}px -apple-system, "PingFang SC", sans-serif`; const w0 = ctx.measureText(match.teams[i].name).width; return 15 * S * Math.min(1, (BOMB_ON ? 136 : 172) * S / w0); });
  text(match.teams[0].name, cx - 70 * S, 32 * S, nmFs[0], TEAM_COL[0], 'right');
  text(match.teams[1].name, cx + 70 * S, 32 * S, nmFs[1], TEAM_COL[1], 'left');
  if (BOMB_ON) { const tt = tTeamOf(r); sideTag(tt === 0 ? 'T' : 'CT', cx - 244 * S, 32 * S, S, 'left'); sideTag(tt === 1 ? 'T' : 'CT', cx + 244 * S, 32 * S, S, 'right'); }
  text(`${score[0]}`, cx - 40 * S, 32 * S, 26 * S, '#fff', 'center', 800);
  text(`${score[1]}`, cx + 40 * S, 32 * S, 26 * S, '#fff', 'center', 800);
  const left = Math.max(0, (match.rules?.roundTime ?? RULES.roundTime) - t);
  const bf = BOMB_ON && seg.kind !== 'intro' ? r.frames[Math.min(r.frames.length - 1, Math.max(0, Math.floor(t / tick)))]?.bomb : null;
  if (bf && bf[0] === 2) { const bl = Math.max(0, bf[5]), on = (t * (bl < 10 ? 4 : 2)) % 1 < 0.6; text(`💣 ${Math.ceil(bl)}`, cx, 26 * S, 14 * S, on ? '#ff4040' : '#ff9a9a', 'center', 800); }
  else if (bf && bf[0] === 3) text('已拆除', cx, 26 * S, 12 * S, '#7fd4ff', 'center', 800);
  else if (bf && bf[0] === 4) text('💥 已爆炸', cx, 26 * S, 12 * S, '#ff6b4a', 'center', 800);
  else text(`${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`, cx, 26 * S, 13 * S, left < 10 ? '#ff6b6b' : '#cfd8e6', 'center', 700);
  text(`第 ${r.round} 回合`, cx, 43 * S, 10 * S, '#8a96a8', 'center', 500);
  // 两边的人：名字、枪、血条
  const CH = HEX_ON ? 52 : 34, CG = HEX_ON ? 58 : 40;   // 海克斯：卡片下面多一排强化图标
  const yAcc = [70, 70];
  for (let team = 0; team < 2; team++) for (let k = 0; k < NT; k++) {
    const id = team * NT + k, U = units[id], p = U.state, ch = charOf(id);
    const kt = p.alive ? null : r.events.findLast?.(e => e.e === 'kill' && e.id === id && e.t <= t), fold = kt && seg.kind !== 'intro' ? Math.max(0, Math.min(1, (t - kt.t - 0.8) / 0.3)) : 0;
    const x = team === 0 ? 14 * S : W - 214 * S, y = yAcc[team] * S;
    yAcc[team] += CG - (CG - 26) * fold;
    if (fold > 0) {
      ctx.globalAlpha = 1 - fold; rrect(x, y, 200 * S, CH * S * (1 - fold) + 20 * S * fold, 6 * S, 'rgba(8,12,20,.35)'); ctx.globalAlpha = 1;
      if (fold >= 1) { rrect(x, y, 200 * S, 20 * S, 5 * S, 'rgba(8,12,20,.42)'); text("💀 " + ch.name, x + 10 * S, y + 10 * S, 11 * S, "#a3abb8", 'left', 700); continue; }
    }
    rrect(x, y, 200 * S, CH * S, 6 * S, p.alive ? 'rgba(8,12,20,.66)' : 'rgba(8,12,20,.35)');
    if (HEX_ON) hexRow(r, t, seg, id, x + 10 * S, y + 41 * S, S, p);
    text(ch.name + (PLAY && id === 0 ? '（你）' : ''), x + 10 * S, y + 11 * S, 13 * S, p.alive ? TEAM_COL[team] : '#667', 'left', 700);
    if (BOMB_ON && p.alive) { const fb = r.frames[Math.min(r.frames.length - 1, Math.max(0, Math.floor(t / tick)))]?.bomb; ctx.font = `700 ${13 * S}px -apple-system, "PingFang SC", sans-serif`; const nx = x + 14 * S + ctx.measureText(ch.name).width; if (fb && fb[0] === 0 && fb[3] === id) text('💣', nx, y + 11 * S, 11 * S, '#fff'); else if (r.buy?.loadout?.[id]?.kit) text('✂', nx, y + 11 * S, 11 * S, '#7fd4ff', 'left', 800); }
    { const igl = BOMB_ON && match.igl?.[team] === lineup[id], tag = BOMB_ON && STYLE[lineup[id]]?.tag;   // 12-12 经典爆破：显示选手风格，指挥标金色
      text(`${tag || ch.brand} · ${gunCN(id)}`, x + 190 * S, y + 11 * S, 10 * S, '#8a96a8', 'right', 500);
      if (igl) { ctx.font = `700 ${10 * S}px -apple-system, "PingFang SC", sans-serif`; const tw = ctx.measureText(`${tag || ch.brand} · ${gunCN(id)}`).width; rrect(x + 190 * S - tw - 34 * S, y + 4 * S, 28 * S, 14 * S, 3 * S, '#facc15'); text('指挥', x + 190 * S - tw - 20 * S, y + 11 * S, 9 * S, '#1a1400', 'center', 900); } }
    const bwid = HEX_ON && p.alive && p.maxHp !== 100 ? 128 : 180;
    rrect(x + 10 * S, y + 23 * S, bwid * S, 5 * S, 2 * S, 'rgba(255,255,255,.12)');
    const fr = p.hp / p.maxHp;
    if (p.alive) rrect(x + 10 * S, y + 23 * S, bwid * S * Math.min(1, fr), 5 * S, 2 * S, fr > 0.5 ? (p.maxHp > 100 ? '#ffe9a8' : '#e8f0f8') : fr > 0.25 ? '#ffc04d' : '#ff5a5a');
    if (HEX_ON && p.alive && p.maxHp !== 100) text(`${Math.ceil(p.hp)}/${p.maxHp}`, x + 190 * S, y + 25.5 * S, 10 * S, '#ffe9a8', 'right', 700);
  }
  // 击杀栏
  const kills = r.events.filter(e => e.e === 'kill' && e.t <= t && t - e.t < 7).slice(-5);
  kills.forEach((e, i) => {
    const y = (yAcc[1] + 10 + i * 28) * S, xr = W - 14 * S;
    const a = charOf(e.by).name, b = charOf(e.id).name, mid = ` [${e.gun === 'knife' ? (e.back ? '匕首 · 背刺' : '匕首') : e.gun === 'he' ? '高爆手雷' : e.gun === 'chick' ? '🐔 爆破小鸡' : e.gun === 'boom' ? '💥 同归于尽' : e.gun === 'bomb' ? '💣 C4 爆炸' : gunCN(e.by, e.gun) + (e.head ? ' · 爆头' : '')}] `;
    ctx.font = `600 ${13 * S}px -apple-system, "PingFang SC", sans-serif`;
    const wa = ctx.measureText(a).width, wm = ctx.measureText(mid).width, wb = ctx.measureText(b).width;
    const w = wa + wm + wb + 20 * S;
    rrect(xr - w, y - 11 * S, w, 22 * S, 4 * S, (PLAY && (e.by === 0 || e.id === 0)) ? 'rgba(120,20,20,.7)' : 'rgba(8,12,20,.66)');
    text(a, xr - w + 10 * S, y, 13 * S, TEAM_COL[teamOf(e.by)]);
    text(mid, xr - w + 10 * S + wa, y, 13 * S, e.head || e.back ? '#ff8080' : e.gun === 'he' || e.gun === 'chick' || e.gun === 'boom' || e.gun === 'bomb' ? '#ffb060' : '#cfd8e6');
    text(b, xr - 10 * S, y, 13 * S, TEAM_COL[teamOf(e.id)], 'right');
  });
  // 镜头跟拍的人
  if (!PLAY && (seg.kind === 'play' || (seg.kind === 'outro' && camShows != null))) {
    const id = camShows ?? r.cam.focus[Math.min(r.cam.focus.length - 1, Math.floor(t / tick))];
    const p = units[id].state, ch = charOf(id);
    const bx = 14 * S, by = H - (REC ? 58 : 84) * S;
    const cw = HEX_ON ? 300 : 250;
    rrect(bx, by, cw * S, 40 * S, 8 * S, 'rgba(8,12,20,.66)');
    text(`镜头 · ${ch.name}`, bx + 12 * S, by + 20 * S, 14 * S, TEAM_COL[teamOf(id)], 'left', 700);
    text(r.hex?.knifeOnly?.[id] ? `${p.alive ? Math.ceil(p.hp) : 0}/${p.maxHp} 血 · 🔪 只能用刀` : `${p.alive ? Math.ceil(p.hp) : 0}${p.maxHp !== 100 ? '/' + p.maxHp : ''} 血 · ${gunCN(id)} ${p.ammo}/${HEX_ON ? Math.round(WEAPONS[units[id].gun].mag * (r.hex?.aug?.[id]?.includes('mag') ? 1.5 : 1)) : WEAPONS[units[id].gun].mag}${p.flags & 1 ? ' 换弹' : ''}`, bx + (cw - 12) * S, by + 20 * S, 12 * S, '#cfd8e6', 'right', 500);
  }
  // 回合开场 / 结束字幕
  if (HEX_ON && !DMG_NUM && seg.kind === 'play') hexFloat(r, t, S);
  if (HEX_ON && seg.kind === 'play') hexProcs(r, t, S);   // 海克斯效果触发：头顶弹技能小牌（金身挡伤、吸血、复活……）   // 老飘字：和 dmgNums 重复（逐枪一个数，加特林刷成一列 4），开了 dmgNums 就不画
  if (HEX_ON && seg.kind === 'play' && !PLAY) sizeLabel(r, t, S);
  const HX = seg.kind === 'intro' ? seg.dur - INTRO : 0, sT = seg.segT - HX;
  if (BOMB_ON && (seg.kind === 'play' || seg.kind === 'outro')) { callToasts(r, t, S); actBar(r, t, S); }
  if (seg.kind === 'intro' && HX > 0 && seg.segT < HX && BOMB_ON) tacBoard(r, seg.segT, HX, S, Math.min(1, seg.segT / 0.3) * Math.min(1, (HX - seg.segT) / 0.3));
  else if (seg.kind === 'intro' && HX > 0 && seg.segT < HX) hexBoard(r, seg.segT, S, Math.min(1, seg.segT / 0.3) * Math.min(1, (HX - seg.segT) / 0.3));
  if (seg.kind === 'intro' && r.buy && sT > 0) buyBoard(r, S, Math.min(1, (sT - 0.4) / 0.3) * Math.min(1, (INTRO - sT) / 0.3));
  if (seg.kind === 'intro' && sT > 0) banner(`第 ${r.round} 回合`, `${match.teams[0].name}  ${score[0]} : ${score[1]}  ${match.teams[1].name}`, S, Math.min(1, sT / 0.3) * Math.min(1, (INTRO - sT) / 0.3));
  if (seg.kind === 'outro' && r.result) {
    const w = r.result.winner;
    const why = { elim: '全歼', time: BOMB_ON ? '时间到，T 没下包' : '时间到', trade: '同归于尽', bomb: '💣 C4 爆炸', defuse: '✂ 炸弹已拆除' }[r.result.why] || '';
    banner(w < 0 ? '平局' : `${match.teams[w].name}${BOMB_ON ? (w === tTeamOf(r) ? '（T）' : '（CT）') : ''} 拿下本回合`, `${why} · ${r.result.score[0]} : ${r.result.score[1]}`, S, Math.min(1, seg.segT / 0.25), w < 0 ? '#ddd' : TEAM_COL[w]);
  }
  // 名场面字幕（?cap=标题|副标题），片段开头 3.5 秒
  if (CAP && !PLAY) {
    const age = T - CAP_T0, a = Math.max(0, Math.min(1, age / 0.3, (3.8 - age) / 0.4));
    if (a > 0) {
      const [c1, c2] = CAP.split('|');
      ctx.globalAlpha = a;
      const y = H * 0.72;
      ctx.font = `800 ${30 * S}px -apple-system, "PingFang SC", sans-serif`;
      const w = Math.max(ctx.measureText(c1).width, c2 ? ctx.measureText(c2).width * 0.6 : 0) + 60 * S;
      rrect(W / 2 - w / 2, y - 30 * S, w, (c2 ? 82 : 56) * S, 10 * S, 'rgba(8,12,20,.78)');
      rrect(W / 2 - w / 2, y - 30 * S, 6 * S, (c2 ? 82 : 56) * S, 3 * S, '#ffcf4a');
      text(c1, W / 2, y - 2 * S, 30 * S, '#ffcf4a', 'center', 800);
      if (c2) text(c2, W / 2, y + 32 * S, 17 * S, '#e8f0f8', 'center', 600);
      ctx.globalAlpha = 1;
    }
  }
}
const CAP = Q.get('cap'); let CAP_T0 = 0;

// ---------- 海克斯 ----------
const TIER_COL = { 1: '#4fd1c5', 2: '#f5c04a', 3: '#b46bff' };
const TIER_BG = { 1: ['rgba(20,70,72,.95)', 'rgba(8,22,28,.95)'], 2: ['rgba(92,66,14,.95)', 'rgba(28,20,6,.95)'], 3: ['rgba(70,30,110,.95)', 'rgba(22,10,36,.95)'] };
// 连斩层数：到此刻为止最后一次 streak 事件
function streakOf(r, t, id) {
  let n = 0;
  for (const R of match.rounds) { for (const e of R.events) if (e.e === 'hex' && e.k === 'streak' && e.id === id && (R !== r || e.t <= t)) n = e.n; if (R === r) break; }
  return n;
}
// 玩家卡下面一排：身上的强化图标（本回合刚选的那张亮一圈）
function hexRow(r, t, seg, id, x, y, S, p) {
  const own = r.hex?.aug?.[id] || []; if (!own.length) return;
  const fresh = r.hex.picks?.[id], gain = r.hex.gained?.[id] || [];
  const hidden = seg.kind === 'intro' && seg.segT < seg.dur - INTRO;   // 选卡面板还在放：新卡先不亮出来
  let cx = x;
  for (const a of new Set(own)) {
    if (hidden && (a === fresh || gain.includes(a))) continue;
    const A = AUGS[a]; if (!A) continue;
    ctx.globalAlpha = p.alive ? 1 : 0.4;
    rrect(cx, y - 7 * S, 15 * S, 14 * S, 3 * S, TIER_BG[A.tier][0]);
    ctx.strokeStyle = TIER_COL[A.tier]; ctx.lineWidth = 1 * S; ctx.beginPath(); ctx.roundRect(cx, y - 7 * S, 15 * S, 14 * S, 3 * S); ctx.stroke();
    text(A.icon, cx + 7.5 * S, y + 0.5 * S, 9 * S, '#fff', 'center', 400);
    const L = lvOfAug(own, a); if (L > 1) text(ROMAN[L], cx + 15 * S, y + 6 * S, 7 * S, '#7dffb0', 'right', 900);   // 升级过的卡：右下角罗马数字
    cx += 17 * S; if (cx > x + 170 * S) break;
  }
  const n = streakOf(r, t, id);
  if (n > 0) text(`⚔️${n}`, x + 180 * S, y, 10 * S, '#ff8a70', 'right', 800);
  else if (p.alive && p.sc && p.sc > (r.hex?.scale?.[id] ?? 1) * 1.02 || own.includes('grow') || own.includes('giant')) { const sc = p.sc || r.hex?.scale?.[id] || 1; if (sc > 1.04) text(`📏×${sc.toFixed(2)}`, x + 186 * S, y, 9.5 * S, '#ffb86b', 'right', 800); }   // 第四版：越打越大，显示当前体型
  ctx.globalAlpha = 1;
}
// 选卡面板：每人 3 张卡翻出来 → 依次选中一张（其他变暗）→ 「我全都要 / 抄袭大师」再拿的卡
function hexBoard(r, segT, S, alpha) {
  if (alpha <= 0 || !r.hex?.offers) return;
  const W = hud.width, H = hud.height, HX = r.hex;
  ctx.globalAlpha = alpha;
  const cw = 88 * S, chh = 62 * S, gap = 6 * S, nameW = 74 * S, rowH = 80 * S;
  const bw = nameW + 3 * cw + 2 * gap + 22 * S, y0 = H * 0.2;
  rrect(W / 2 - bw - 14 * S, y0 - 46 * S, bw * 2 + 28 * S, 46 * S + NT * rowH + 44 * S, 12 * S, 'rgba(6,9,16,.93)');
  if (SAYS) { rrect(W / 2 - bw + 2 * S, y0 - 34 * S, 64 * S, 22 * S, 5 * S, '#ffd23a'); text('局内原话', W / 2 - bw + 34 * S, y0 - 23 * S, 12 * S, '#1a1400', 'center', 900); }
  text(`海克斯选卡 · 第 ${r.round} 回合`, W / 2, y0 - 22 * S, 22 * S, '#f5e6ff', 'center', 800);
  const tiers = HX.offers[0].map(a => AUGS[a].tier), top = Math.max(...Object.values(HX.offers).flat().map(a => AUGS[a].tier));
  text(`本轮最高：${TIER_CN[top]}`, W / 2 + bw - 6 * S, y0 - 22 * S, 12 * S, TIER_COL[top], 'right', 700);
  for (let team = 0; team < 2; team++) {
    const bx = team === 0 ? W / 2 - bw - 4 * S : W / 2 + 4 * S;
    for (let k = 0; k < NT; k++) {
      const id = team * NT + k, offer = HX.offers[id], pick = HX.picks[id], gain = HX.gained?.[id] || [];
      const ry = y0 + k * rowH, tp = 2.5 + (team * NT + k) * 0.32;
      text(charOf(id).name, bx + 8 * S, ry + chh / 2 - 6 * S, 14 * S, TEAM_COL[team], 'left', 800);
      text(gunCN(id), bx + 8 * S, ry + chh / 2 + 11 * S, 10 * S, '#8a96a8', 'left', 500);
      if (HX.rerolled?.[id]) text(`🔄 刷新×${HX.rerolled[id].length}`, bx + 8 * S, ry + chh / 2 + 25 * S, 10 * S, '#8fd8ff', 'left', 700);
      offer.forEach((a, j) => {
        const A = AUGS[a], t0 = 0.35 + k * 0.12 + j * 0.1 + team * 0.05, f = Math.max(0, Math.min(1, (segT - t0) / 0.25));
        if (f <= 0) return;
        const cx = bx + nameW + j * (cw + gap), chosen = segT >= tp && a === pick, dim = segT >= tp && a !== pick;
        ctx.save();
        ctx.translate(cx + cw / 2, ry + chh / 2);
        const pop = chosen ? 1 + 0.08 * Math.max(0, 1 - (segT - tp) / 0.25) + 0.02 : 1;
        ctx.scale(Math.sin(f * Math.PI / 2) * pop, pop);
        ctx.globalAlpha = alpha * (dim ? 0.3 : 1);
        const g = ctx.createLinearGradient(0, -chh / 2, 0, chh / 2); g.addColorStop(0, TIER_BG[A.tier][0]); g.addColorStop(1, TIER_BG[A.tier][1]);
        ctx.beginPath(); ctx.roundRect(-cw / 2, -chh / 2, cw, chh, 7 * S); ctx.fillStyle = g; ctx.fill();
        ctx.lineWidth = (chosen ? 3 : 1.2) * S; ctx.strokeStyle = chosen ? '#fff' : TIER_COL[A.tier];
        if (chosen) { ctx.shadowColor = TIER_COL[A.tier]; ctx.shadowBlur = 16 * S; }
        ctx.stroke(); ctx.shadowBlur = 0;
        rrect(-cw / 2 + 6 * S, -chh / 2 + 4 * S, cw - 12 * S, 3 * S, 1.5 * S, TIER_COL[A.tier]);
        text(A.icon, 0, -13 * S, 17 * S, '#fff', 'center', 400);
        text(A.name, 0, 8 * S, 12 * S, chosen ? '#fff' : '#e8e0f0', 'center', 800);
        if (A.tag) text(A.tag, 0, 22 * S, 10 * S, chosen ? '#ffe27a' : '#c9b8e0', 'center', 700);
        ctx.restore();
      });
      const sy = sayOf(r, id);
      if (sy && segT >= tp + 0.3) {
        ctx.globalAlpha = alpha * Math.min(1, (segT - tp - 0.3) / 0.25);
        const L = gain.length ? 15 : 26, q = sy.fb ? '（接口欠费，规则代选）' : `「${sy.say.length > L ? sy.say.slice(0, L - 1) + '…' : sy.say}」`;
        text(q, bx + 8 * S, ry + chh + 9 * S, 13 * S, sy.fb ? '#8a96a8' : '#ffe27a', 'left', 700);
        ctx.globalAlpha = alpha;
      }
      if (gain.length && segT >= tp + 0.6) {
        ctx.globalAlpha = alpha * Math.min(1, (segT - tp - 0.6) / 0.25);
        text(`再拿 ${gain.map(a => AUGS[a].icon + AUGS[a].name).join(' ')}`, sy ? bx + nameW + 3 * cw + 2 * gap : bx + nameW, ry + chh + 7 * S, 10 * S, '#ffd77a', sy ? 'right' : 'left', 700);
        ctx.globalAlpha = alpha;
      }
    }
  }
  // 最后一张选完：底部写出本轮最离谱的那张（棱彩优先）
  const last = 2.5 + (2 * NT - 1) * 0.32 + 0.4;
  if (segT > last) {
    const ids = [...Array(2 * NT).keys()].sort((a, b) => AUGS[HX.picks[b]].tier - AUGS[HX.picks[a]].tier);
    const id = ids[0], A = AUGS[HX.picks[id]];
    ctx.globalAlpha = alpha * Math.min(1, (segT - last) / 0.3);
    text(`${charOf(id).name} 选了「${A.name}${A.tag ? '｜' + A.tag : ''}」：${descOf(HX.picks[id], !!match.rules?.bigSize, match.rules?.hex3 ? 3 : 1)}`, W / 2, y0 + NT * rowH + 20 * S, 14 * S, TIER_COL[A.tier], 'center', 700);
  }
  ctx.globalAlpha = 1;
}
// 伤害飘字（海克斯模式血量很大，数字能看出来打了多少）
const _pv = new THREE.Vector3();
// 海克斯触发提示：从伤害 / 海克斯事件推出来（不改引擎），同一人同一种 1.2 秒内只弹一次
function procsOf(r) {
  if (r._procs) return r._procs;
  const out = [], last = {}, augs = id => r.hex?.aug?.[id] || [], V3 = !!match.rules?.hex3;
  const LOW = { lc: 1, ft: 1, sonar: 1, recycle: 1, rabbit: 1, march: 1, link: 1, streak: 1, nadegen: 1, mg: 2, hh: 2 }, HI = { giant: 4, grow: 3, jjk: 4, revive: 4, phoenix: 4, boom: 4, revive_wait: 3, phoenix_wait: 3, octo: 3, leap: 3, flash: 3, bd: 3 };
  const add = (t, id, key, txt, col) => { const k = id + key; if (last[k] != null && t - last[k] < (LOW[key] === 1 ? 3 : 1.2)) return; last[k] = t; out.push({ t, id, txt, col, pr: HI[key] ?? LOW[key] ?? 2, key }); };
  for (const e of r.events) {
    if (e.e === 'shot' && e.magic) add(e.t, e.by, 'mg', '🪄 魔法子弹：拐弯了！', '#d59bff');
    if (e.e === 'damage' && e.gun !== 'bomb') {
      const va = augs(e.to), aa = augs(e.by), enemy = Math.floor(e.by / NT) !== Math.floor(e.to / NT);
      if (va.includes('buddha')) add(e.t, e.to, 'bd', e.part === 'head' ? '🛕 金身被爆头打穿！' : '🛕 金身：挡掉 85%', e.part === 'head' ? '#ff6a5a' : '#ffd84a');
      if (enemy && aa.includes('leech') && e.dmg * 0.25 >= 5) add(e.t, e.by, 'lc', `🧛 吸血 +${Math.max(1, Math.round(e.dmg * 0.25))}`, '#7dffa8');
      if (enemy && aa.includes('headhunter') && e.part === 'head') add(e.t, e.by, 'hh', `💀 爆头专家 ×${V3 ? 7 : 6}`, '#ffd84a');
      if (enemy && aa.includes('foot') && e.part === 'legs') add(e.t, e.by, 'ft', '🦶 修脚 +20', '#9ff0c8');
      if (e.gun === 'chick') add(e.t, e.to, 'ck', '🐔 被小鸡炸了', '#ff9a4a');
      if (e.gun === 'fire') add(e.t, e.to, 'fi', '🔥 被凤凰火烧了', '#ff8a3a');
    }
    if (e.e === 'hex') {
      const T = { revive_wait: ['👼 复活甲：3 秒后起身', '#ffe08a'], revive: ['👼 复活！', '#ffe08a'], boom: ['💥 同归于尽！', '#ff7a4a'], link: [`🔗 生命链接 +${V3 ? 8 : 30}`, '#9be0ff'], streak: [`⚔️ 连斩 ${e.n} 层`, '#ff8a70'],
        phoenix_wait: ['🔥 凤凰核心：2 秒后重生', '#ffb04a'], phoenix: ['🔥 浴火重生！满血', '#ffb04a'], octo: ['🈴 八门遁甲·开！', '#ff5a4a'], octo_end: [`🈴 爆种结束，虚弱 ${V3 ? 3 : 5} 秒`, '#9fb4d8'],
        flash: [`💫 闪光连锁 ×${e.ids?.length || 1}`, '#ffffff'], leap: ['🦘 腾空！空中无敌', '#8fe0ff'], jjk: [`👹 咒灵操术：吸走「${AUGS[e.a]?.name || ''}」`, '#c07aff'], march: [`🥾 强行军 +${(e.n || 0) * 5}%`, '#c8e6a0'],
        well: ['🌀 重力井：吸过来！', '#c08aff'], sonar: [`📡 声呐：${Math.round(e.d)} 米外有人`, '#6ff0ff'], rabbit: [`🐇 狡兔 ${e.n} 层，移速 +${e.n * 6}%`, '#b8ffd8'], recycle: ['♻️ 战地回收 +35', '#7dff8a'], nadegen: ['📦 补给到了：+1 颗雷', '#ffd27a'],
        grow: [`🍖 暴食成长 ${e.n} 层 · 体型 ×${(e.sc || 1).toFixed(2)} · ${e.hp} 血`, '#ffb86b'], giant: [`🗻 巨像觉醒 ${e.n} 层 · 体型 ×${(e.sc || 1).toFixed(2)}`, '#ffd36b'] }[e.k];
      if (T) add(e.t, e.id, e.k, T[0], T[1]);
    }
  }
  return (r._procs = out);
}
const PROC_FS = +(Q.get('procfs') || 27);
function hexProcs(r, t, S) {
  const W = hud.width, H = hud.height;
  // 同一人头顶只留 1 张（优先级高的、再看新的），全屏最多 4 张：团战里不再叠成一摞看不清是谁的
  const best = {};
  for (const p of procsOf(r)) { const age = t - p.t; if (age < 0 || age > 1.6 || p.key === 'jjk') continue; const b = best[p.id]; if (!b || p.pr > b.pr || (p.pr === b.pr && p.t > b.t)) best[p.id] = p; }
  const shown = Object.values(best).sort((a, b) => b.pr - a.pr || b.t - a.t).slice(0, 4);
  const placed = [];   // 已摆好的牌：两人站得近时后摆的往上让，不压在一起
  for (const p of shown) {
    const age = t - p.t, k = 0;
    const u = units[p.id].state, sc = scNow(r, p.id); if (!u) continue;
    _pv.set(u.x, 2.35 * sc + 0.25 + age * 0.35, u.z).project(camera);
    if (_pv.z > 1 || Math.abs(_pv.x) > 1.05 || Math.abs(_pv.y) > 1.05) continue;
    const X = (_pv.x + 1) / 2 * W, a = Math.min(1, age / 0.12, (1.6 - age) / 0.4), pop = age < 0.15 ? 1.2 - age * 1.3 : 1;
    const Y0 = (1 - _pv.y) / 2 * H - k * PROC_FS * S * 1.75;
    const fs = PROC_FS * S * pop, ph = fs * 1.6;   // 技能牌字号（?procfs= 调，默认 27；旧版 17）
    ctx.globalAlpha = a; ctx.font = `800 ${fs}px -apple-system, "PingFang SC", sans-serif`;
    const w = ctx.measureText(p.txt).width + fs * 1.1;
    let Y = Y0;
    for (let it = 0; it < 4; it++) { const o = placed.find(q => Math.abs(q.X - X) < (q.w + w) / 2 + 4 * S && Math.abs(q.Y - Y) < (q.ph + ph) / 2 + 4 * S); if (!o) break; Y = o.Y - (o.ph + ph) / 2 - 6 * S; }
    placed.push({ X, Y, w, ph });
    rrect(X - w / 2, Y - ph / 2, w, ph, ph / 2, 'rgba(10,8,20,.86)');
    ctx.strokeStyle = p.col; ctx.lineWidth = 2.5 * S; ctx.beginPath(); ctx.roundRect(X - w / 2, Y - ph / 2, w, ph, ph / 2); ctx.stroke();
    text(p.txt, X, Y + 0.5 * S, fs, p.col, 'center', 800);
  }
  ctx.globalAlpha = 1;
  // 改变战局的事件（咒灵操术偷牌）：屏幕下方居中一张两行结果卡，谁偷了谁的什么一眼看懂；同时只出 1 张
  const J = r.events.filter(e => e.e === 'hex' && e.k === 'jjk' && t - e.t >= 0 && t - e.t < 2.4).pop();
  if (J && AUGS[J.a]) {
    const age = t - J.t, al = Math.min(1, age / 0.1, (2.4 - age) / 0.25), cw = 560 * S, ch = 92 * S, cx = W / 2, cy = H * 0.72 + (age < 0.15 ? (0.15 - age) * 120 * S : 0);
    ctx.globalAlpha = al;
    rrect(cx - cw / 2, cy - ch / 2, cw, ch, 14 * S, 'rgba(22,8,36,.92)');
    ctx.strokeStyle = '#c07aff'; ctx.lineWidth = 3 * S; ctx.beginPath(); ctx.roundRect(cx - cw / 2, cy - ch / 2, cw, ch, 14 * S); ctx.stroke();
    text(`👹 ${charOf(J.id).name} · 咒灵操术`, cx, cy - 18 * S, 30 * S, '#e2b8ff', 'center', 900);
    text(`吸走 ${charOf(J.from).name} 的「${AUGS[J.a].icon} ${AUGS[J.a].name}」`, cx, cy + 22 * S, 23 * S, TIER_STYLE[AUGS[J.a].tier][0], 'center', 800);
    ctx.globalAlpha = 1;
  }
}
function hexFloat(r, t, S) {
  const W = hud.width, H = hud.height, j1 = Math.floor(t / tick);
  for (let j = Math.max(0, j1 - 20); j <= j1; j++) for (const e of r.evAt?.[j] || []) {
    const age = t - e.t; if (e.e !== 'damage' || age < 0 || age > 0.9 || e.dmg < 1) continue;
    const u = units[e.to].state, sc = scNow(r, e.to); if (!u) continue;
    const ox = (hrand(Math.round(e.t * 20), e.to, e.by) - 0.5) * 0.8;
    _pv.set(u.x + ox * Math.sin(camera.rotation.y), 1.9 * sc + age * 0.9, u.z + ox * Math.cos(camera.rotation.y)).project(camera);
    if (_pv.z > 1 || Math.abs(_pv.x) > 1.1 || Math.abs(_pv.y) > 1.1) continue;
    const X = (_pv.x + 1) / 2 * W, Y = (1 - _pv.y) / 2 * H;
    const big = e.dmg >= 100, a = Math.min(1, (0.9 - age) / 0.3);
    const col = e.part === 'head' ? '#ffd84a' : e.gun === 'chick' || e.gun === 'boom' || e.gun === 'he' ? '#ff9a4a' : e.part === 'legs' ? '#9ff0c8' : '#ffffff';
    const sz = (13 + Math.min(14, e.dmg / 12)) * S * (age < 0.12 ? 1.25 - age * 2 : 1);
    ctx.globalAlpha = a; ctx.lineWidth = 3 * S; ctx.strokeStyle = 'rgba(0,0,0,.75)';
    ctx.font = `900 ${sz}px -apple-system, "PingFang SC", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const s = (big ? '' : '') + e.dmg; ctx.strokeText(s, X, Y); ctx.fillStyle = col; ctx.fillText(s, X, Y);
  }
  ctx.globalAlpha = 1;
}
function scoreBefore(r) { const i = match.rounds.indexOf(r); return i > 0 ? match.rounds[i - 1].result.score : [0, 0]; }
function buyBoard(r, S, alpha) {
  if (alpha <= 0) return;
  const W = hud.width, H = hud.height, B = r.buy;
  const MODE = { pistol: '手枪局', full: '全起', force: '强起', eco: '经济局（攒钱）' };
  ctx.globalAlpha = alpha;
  const y0 = H * 0.34 + 58 * S, w = 330 * S;
  [0, 1].forEach(team => {
    const x0 = W / 2 + (team ? 10 : -10 - 330) * S;
    rrect(x0, y0, w, 150 * S, 10 * S, 'rgba(6,9,16,.78)');
    text(`${match.teams[team].name} · ${MODE[B.modes[team]]}`, x0 + 14 * S, y0 + 22 * S, 15 * S, TEAM_COL[team], 'left', 800);
    for (let k = 0; k < NT; k++) {
      const id = team * NT + k, o = B.loadout[id], y = y0 + (54 + k * 32) * S;
      const tag = o.from != null ? `${charOf(o.from).name} 送的` : o.kept ? '沿用' : o.upgraded ? '升级' : '';
      text(charOf(id).name, x0 + 14 * S, y, 14 * S, '#fff', 'left', 700);
      text(`$${o.money0}`, x0 + 120 * S, y, 13 * S, '#9fd49a', 'left', 600);
      const big = o.gun === 'sniper' || o.gun === 'ar';
      text(KIND_CN[gunKind(o.gun, team)] + (o.nades ? ' + 雷' : ''), x0 + 190 * S, y, 13 * S, big ? '#ffd27a' : '#cfd8e6', 'left', big ? 800 : 600);
      if (tag) text(tag, x0 + w - 12 * S, y, 11 * S, '#8a96a8', 'right', 500);
    }
  });
  ctx.globalAlpha = 1;
}
function banner(a, b, S, alpha, col = '#fff') {
  const W = hud.width, H = hud.height;
  ctx.globalAlpha = Math.max(0, alpha);
  rrect(W / 2 - 300 * S, H * 0.34 - 40 * S, 600 * S, 86 * S, 10 * S, 'rgba(6,9,16,.78)');
  text(a, W / 2, H * 0.34 - 8 * S, 30 * S, col, 'center', 800);
  text(b, W / 2, H * 0.34 + 26 * S, 15 * S, '#cfd8e6', 'center', 500);
  ctx.globalAlpha = 1;
}
function finalBoard(S) {
  const W = hud.width, H = hud.height, sc = match.score;
  const n = match.stats.length, rh = n > 6 ? 40 : 40, y0 = n > 6 ? 46 : 90, top = y0 + 150;
  rrect(W / 2 - 360 * S, y0 * S, 720 * S, (150 + n * rh + 24) * S, 12 * S, 'rgba(6,9,16,.9)');
  const w = sc[0] === sc[1] ? -1 : sc[0] > sc[1] ? 0 : 1;
  text(w < 0 ? '平局' : `${match.teams[w].name} 赢了`, W / 2, (y0 + 40) * S, 30 * S, w < 0 ? '#fff' : TEAM_COL[w], 'center', 800);
  text(`${sc[0]} : ${sc[1]}`, W / 2, (y0 + 78) * S, 22 * S, '#fff', 'center', 700);
  const head = ['选手', '枪', '击杀', '死亡', '伤害', '爆头击杀', '命中率'];
  const xs = [-300, -150, -60, 10, 80, 170, 270];
  head.forEach((h, i) => text(h, W / 2 + xs[i] * S, (top - 30) * S, 12 * S, '#8a96a8', i ? 'center' : 'left', 600));
  const stats = [...match.stats].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  stats.forEach((s, k) => {
    const y = (top + k * rh) * S, ch = CHARS[s.char];
    if (k % 2 === 0) rrect(W / 2 - 340 * S, y - rh / 2 * S, 680 * S, rh * S, 6 * S, 'rgba(255,255,255,.04)');
    text(ch.name + (PLAY && s.id === 0 ? '（你）' : ''), W / 2 + xs[0] * S, y, 15 * S, TEAM_COL[s.team], 'left', 700);
    const row = [gunCN(s.id), s.kills, s.deaths, Math.round(s.dmg), s.hs_kills, `${Math.round(s.hits / Math.max(1, s.shots) * 100)}%`];
    row.forEach((v, i) => text(String(v), W / 2 + xs[i + 1] * S, y, 14 * S, '#e8f0f8', 'center', 600));
  });
}

// ---------- 真人模式：海克斯选卡 ----------
const TIER_STYLE = { 1: ['#c9d2de', 'linear-gradient(160deg,#3a4250,#232a35)'], 2: ['#ffd25e', 'linear-gradient(160deg,#5a4417,#2c2310)'], 3: ['#f3a8ff', 'linear-gradient(160deg,#5b2a78,#1f3a66 60%,#205a4a)'] };
// 参考 CS2「海克斯大乱GO」的军械库：顶栏（稀有度 + 倒计时）→ 三张卡（稀有度 / 分类、图标、名字、说明）→ 刷新（整场 2 次）→ 选完左下角弹出已装备
const PICK_SECS = 25;
function pickCss() {
  if (document.getElementById('hexpick-css')) return;
  const st = document.createElement('style'); st.id = 'hexpick-css';
  st.textContent = `
#hexpick{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:radial-gradient(ellipse at 50% 40%,rgba(30,22,60,.72),rgba(4,6,12,.9) 70%);z-index:50;color:#e8f0f8;font-family:inherit;user-select:none}
#hexpick .top{width:min(900px,94vw);display:flex;align-items:flex-end;justify-content:space-between;border-bottom:1px solid #ffffff22;padding-bottom:10px}
#hexpick .brand{font-size:12px;letter-spacing:6px;color:#b9a8ff;font-weight:800}
#hexpick .ttl{font-size:30px;font-weight:900;letter-spacing:3px;background:linear-gradient(90deg,#fff,#d9c8ff 40%,#8fd8ff);-webkit-background-clip:text;color:transparent}
#hexpick .sub{font-size:13px;color:#9fb0c4;margin-top:4px}
#hexpick .clock{text-align:right;font-size:13px;color:#cfd8e4}
#hexpick .clock b{display:block;font-size:30px;font-variant-numeric:tabular-nums;color:#fff}
#hexpick .clock b.low{color:#ff6a5a;animation:hxblink .5s infinite alternate}
#hexpick .cards{display:flex;gap:22px;justify-content:center;flex-wrap:wrap;perspective:900px}
#hexpick .card{position:relative;cursor:pointer;width:236px;min-height:330px;border-radius:16px;padding:16px 16px 14px;display:flex;flex-direction:column;align-items:center;gap:10px;transition:transform .14s,box-shadow .14s;animation:hxflip .42s cubic-bezier(.2,.9,.3,1.2) both}
#hexpick .card:hover{transform:translateY(-10px) scale(1.03)}
#hexpick .card .hd{width:100%;display:flex;justify-content:space-between;font-size:12px;font-weight:800;letter-spacing:1px}
#hexpick .card .hexi{width:104px;height:116px;clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%);display:flex;align-items:center;justify-content:center;font-size:54px;margin-top:4px}
#hexpick .card .nm{font-size:22px;font-weight:900;letter-spacing:1px;text-align:center}
#hexpick .card .tg{font-size:12px;padding:2px 10px;border-radius:99px;background:#ffffff18}
#hexpick .card .ds{font-size:14px;line-height:1.55;color:#dfe8f2;text-align:center;flex:1}
#hexpick .card .ft{font-size:12px;color:#ffffffaa;letter-spacing:2px;border-top:1px dashed #ffffff30;width:100%;text-align:center;padding-top:8px}
#hexpick .card.t3::before{content:'';position:absolute;inset:-3px;border-radius:18px;z-index:-1;background:conic-gradient(from var(--a,0deg),#ff8af0,#8fd8ff,#9bffb0,#ffe08a,#ff8af0);animation:hxspin 3s linear infinite}
#hexpick .card.t3{isolation:isolate;border-color:transparent!important}
#hexpick .card.t3::after{content:'';position:absolute;inset:0;border-radius:15px;z-index:-1;background:linear-gradient(160deg,#4a1f66,#1a2f57 60%,#173f38)}
#hexpick .card.t3 .nm{text-shadow:0 0 12px #f3a8ff88}
#hexpick .bot{display:flex;gap:18px;align-items:center;font-size:13px;color:#9fb0c4}
#hexpick .re{cursor:pointer;padding:9px 18px;border-radius:10px;border:1px solid #8fd8ff88;background:#0d2236;color:#bfe9ff;font-weight:800;font-size:14px;letter-spacing:1px}
#hexpick .re:hover{background:#163552}
#hexpick .re.off{opacity:.35;cursor:not-allowed}
#hexpick .owned span{display:inline-block;margin:0 3px;padding:2px 7px;border-radius:6px;background:#ffffff12;font-size:12px}
#hextoast{position:fixed;left:24px;bottom:120px;z-index:40;display:flex;gap:12px;align-items:center;padding:12px 18px 12px 12px;border-radius:14px;color:#fff;font-family:inherit;animation:hxtoast 3.6s ease both;pointer-events:none}
#hextoast .i{font-size:40px;width:58px;height:64px;clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%);display:flex;align-items:center;justify-content:center}
@property --a{syntax:'<angle>';inherits:false;initial-value:0deg}
@keyframes hxspin{to{--a:360deg}}
@keyframes hxflip{from{opacity:0;transform:rotateY(80deg) translateY(30px)}to{opacity:1;transform:none}}
@keyframes hxblink{to{opacity:.45}}
@keyframes hxtoast{0%{opacity:0;transform:translateX(-40px)}10%{opacity:1;transform:none}85%{opacity:1}100%{opacity:0;transform:translateY(10px)}}`;
  document.head.appendChild(st);
}
let pickTimer = null;
function showPick() {
  if (!pickWait) return;
  pickCss();
  let box = document.getElementById('hexpick');
  if (!box) { box = document.createElement('div'); box.id = 'hexpick'; document.body.appendChild(box); }
  const w = pickWait, top = Math.max(...w.offer.map(k => AUGS[k].tier));
  const owned = [...new Set(w.owned || [])].filter(k => AUGS[k]).map(k => { const L = lvOfAug(w.owned, k); return `<span style="color:${TIER_STYLE[AUGS[k].tier][0]}">${AUGS[k].icon} ${AUGS[k].name}${L > 1 ? ' ' + ROMAN[L] : ''}</span>`; }).join('') || '<span>还没有</span>';
  const left = reLeft();
  if (!w.first && w.deadline == null) w.deadline = performance.now() + PICK_SECS * 1000;
  box.innerHTML = `<div class="top"><div><div class="brand">HEX / MAYHEM</div><div class="ttl">海克斯军械库</div>
      <div class="sub">第 ${w.round} 回合 · 选一张，效果整场叠加 · 按 1 / 2 / 3 或点卡面${HEX_LV >= 3 ? ' · R 刷新' : ''}</div></div>
      <div class="clock"><div style="color:${TIER_STYLE[top][0]};font-weight:800;letter-spacing:2px">本轮 · ${TIER_CN[top]}</div>${w.first ? '<b>开局</b>' : `<div>剩余 <b id="hxclock" style="display:inline">${PICK_SECS}</b> 秒</div>`}</div></div>
    <div class="cards">${w.offer.map((k, i) => { const a = AUGS[k], [c, bg] = TIER_STYLE[a.tier], L = lvOfAug(w.owned || [], k) + 1, up = HEX_LV >= 4 && L > 1; return `<div class="card t${a.tier}" data-k="${k}" style="background:${bg};border:2px solid ${c};box-shadow:0 0 30px ${c}44;animation-delay:${i * 0.09}s">
      <div class="hd" style="color:${c}"><span>${TIER_CN[a.tier]} / ${CAT[k] || '特殊'}</span><span style="opacity:.75">[${i + 1}]</span></div>
      <div class="hexi" style="background:radial-gradient(circle at 50% 40%,${c}66,${c}18 70%)">${a.icon}</div>
      <div class="nm" style="color:${c}">${a.name}${HEX_LV >= 4 && (up || AUGS[k] && L === 1 && descOf(k, FIVE, HEX_LV, 2) !== descOf(k, FIVE, HEX_LV, 1)) ? ' ' + ROMAN[L] : ''}</div><div class="tg">${up ? `<b style="color:#7dffb0">⬆ 升级 ${ROMAN[L - 1]} → ${ROMAN[L]}</b>` : a.tag}</div>
      <div class="ds">${descOf(k, FIVE, HEX_LV, L)}</div><div class="ft">点 击 装 备</div></div>`; }).join('')}</div>
    <div class="bot">${HEX_LV >= 3 ? `<div class="re${left > 0 ? '' : ' off'}" id="hxre">🔄 刷新 · 剩 ${left} 次</div>` : ''}<div class="owned">已有：${owned}</div></div>`;
  box.style.display = 'flex';
  box.querySelectorAll('[data-k]').forEach(el => el.onclick = () => choosePick(el.dataset.k));
  const re = document.getElementById('hxre'); if (re) re.onclick = rerollPick;
  if (w.first) menu.classList.remove('show');
  clearInterval(pickTimer);
  if (!w.first) pickTimer = setInterval(() => {
    if (pickWait !== w) return clearInterval(pickTimer);
    const s = Math.max(0, Math.ceil((w.deadline - performance.now()) / 1000)), el = document.getElementById('hxclock');
    if (el) { el.textContent = s; el.classList.toggle('low', s <= 5); }
    if (s <= 0) { clearInterval(pickTimer); choosePick(w.offer[0]); }   // 时间到：自动拿第一张
  }, 200);
  play?.(SND.swish, camera.position.x, camera.position.z, 0.5, 1.3);
}
function rerollPick() {
  const w = pickWait; if (!w || reLeft() <= 0) return;
  hexRe[w.round] = (hexRe[w.round] || 0) + 1;
  w.offer = dealOffer(w.seed, w.round, 0, w.owned || [], HEX_LV, hexRe[w.round]);
  showPick();
}
function pickToast(k) {
  pickCss();
  document.getElementById('hextoast')?.remove();
  const a = AUGS[k], [c, bg] = TIER_STYLE[a.tier], el = document.createElement('div'); el.id = 'hextoast';
  el.style.cssText = `background:${bg};border:2px solid ${c};box-shadow:0 0 24px ${c}55`;
  el.innerHTML = `<div class="i" style="background:radial-gradient(circle,${c}77,${c}22)">${a.icon}</div><div><div style="font-size:12px;color:${c};font-weight:800;letter-spacing:2px">已装备 · ${TIER_CN[a.tier]} / ${CAT[k] || '特殊'}</div><div style="font-size:20px;font-weight:900">${a.name}</div><div style="font-size:12px;color:#dfe8f2;max-width:300px">${descOf(k, FIVE, HEX_LV)}</div></div>`;
  document.body.appendChild(el); setTimeout(() => el.remove(), 3700);
}
function choosePick(k) {
  if (!pickWait || !pickWait.offer.includes(k)) return;
  const w = pickWait; pickWait = null; hexChoice[w.round] = k; clearInterval(pickTimer);
  document.getElementById('hexpick').style.display = 'none';
  try { play?.(SND.card, camera.position.x, camera.position.z, 0.5, 1.2); } catch {}
  pickToast(k);
  if (w.first) { makeSim(); menu.classList.add('show'); }
  else { w.resume(); pauseUntil = performance.now() + 500; }
}
if (PLAY) addEventListener('keydown', (e) => { if (!pickWait || document.getElementById('hexpick')?.style.display !== 'flex') return; if (/^Digit[123]$/.test(e.code)) choosePick(pickWait.offer[+e.code.slice(5) - 1]); else if (e.code === 'KeyR') rerollPick(); });

// ---------- 真人模式：输入 ----------
const menu = document.getElementById('menu');
if (PLAY) {
  const sel = document.getElementById('me');
  try { document.getElementById('winN').textContent = sim.R.winRounds; } catch {}
  for (const c of Object.keys(CHARS)) { const o = document.createElement('option'); o.value = c; o.textContent = `${CHARS[c].name}（${GUN_CN[CHARS[c].gun]}）`; if (c === lineup[0]) o.selected = true; sel.appendChild(o); }
  sel.onchange = () => { const q = new URLSearchParams(location.search); q.set('me', sel.value); location.search = q.toString(); };
  if (pickWait?.first) showPick(); else menu.classList.add('show');
  // 菜单文字按人数 / 模式写
  { const n = NT, h = document.querySelector('#menu h2'), d = document.getElementById('intro');
    if (h) h.textContent = `AI ${n}v${n}${HEX_ON ? ' · 海克斯大乱斗' : ''} · 你也上场`;
    if (d) d.innerHTML = `和 ${n - 1} 个 AI 队友一起打对面 ${n} 个 AI。先赢 <b>${sim.R.winRounds}</b> 回合的队赢。` + (HEX_ON ? `<br>第 ${pickRounds(HEX_LV).join(' / ')} 回合开局每人选一张海克斯，效果整场叠加；每回合有经济，开局自动买枪。` : ''); }
  // 鼠标锁定失败（嵌在网页里、浏览器不让锁）时退回「自由鼠标」：鼠标在画面上移动就转视角
  const setActive = (on) => { human.locked = on; menu.classList.toggle('show', !on && !sim.over); human.paused = !on; };
  const start = async () => {
    await audioInit(); human.started = true;
    let p; try { p = glCanvas.requestPointerLock?.(); } catch { p = null; }
    if (p?.catch) p.catch(() => { human.free = true; setActive(true); });
    setTimeout(() => { if (!human.locked) { human.free = true; setActive(true); } }, 400);
  };
  document.getElementById('go').onclick = start;
  document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement === glCanvas) { human.free = false; setActive(true); } else if (!human.free) setActive(false); });
  document.addEventListener('pointerlockerror', () => { if (human.started) { human.free = true; setActive(true); } });
  addEventListener('keydown', (e) => { if (e.code === 'Escape' && human.free && human.locked) setActive(false); });
  glCanvas.addEventListener('click', () => { if (!human.locked && human.started) start(); });
  addEventListener('mousemove', (e) => {
    if (!human.locked) return;
    const sens = (human.scope ? 0.0009 : 0.0024) * +(Q.get('sens') || 1);
    human.yaw += e.movementX * sens; human.pitch = Math.max(-1.2, Math.min(1.1, human.pitch - e.movementY * sens));
  });
  addEventListener('mousedown', (e) => { if (!human.locked) return; if (e.button === 0) human.fire = true; if (e.button === 2) human.scope = !human.scope; });
  addEventListener('mouseup', (e) => { if (e.button === 0) human.fire = false; });
  addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('keydown', (e) => { human.keys[e.code] = true; if (e.code === 'KeyR') human.reloadReq = true; if (e.code === 'Tab' || e.code === 'Space') e.preventDefault(); if (e.repeat) return; if (e.code === 'Space') human.jumpReq = true; if (e.code === 'KeyG') human.nadeReq = true; if (e.code === 'KeyV') human.knifeReq = true; });
  addEventListener('keyup', (e) => { human.keys[e.code] = false; });
  addEventListener('keydown', (e) => { if (sim.over && (e.code === 'Enter' || e.code === 'NumpadEnter')) { const q = new URLSearchParams(location.search); q.set('seed', String(Date.now() % 100000)); location.search = q.toString(); } });
  // 初始朝向：出生点朝场地中心
  const u0 = sim.units[0]; human.yaw = Math.atan2(-u0.z, -u0.x) * 0 + (sim.sides[0] === 0 ? 0 : Math.PI);
}
// 准星打到的点 → 人物眼睛到那个点的方向（越肩镜头也能指哪打哪）
function humanView() {
  const u = sim.units[0];
  const cd = new THREE.Vector3(Math.cos(human.yaw) * Math.cos(human.pitch), Math.sin(human.pitch), Math.sin(human.yaw) * Math.cos(human.pitch));
  const o = camera.position;
  let tEnd = 90;
  const w = MAP.rayWorld(o.x, o.y, o.z, cd.x, cd.y, cd.z, 90); if (w) tEnd = w.t;
  for (const v of sim.units) {
    if (!v.alive || v.team === 0) continue;
    // 粗测：射线离敌人竖轴的最近距离
    const px = v.x - o.x, pz = v.z - o.z, tt = px * cd.x + pz * cd.z;
    if (tt > 0 && tt < tEnd) { const cx = o.x + cd.x * tt - v.x, cz = o.z + cd.z * tt - v.z, cy = o.y + cd.y * tt; if (Math.hypot(cx, cz) < 0.35 && cy > 0 && cy < 1.8) tEnd = tt; }
  }
  const P = o.clone().addScaledVector(cd, tEnd);
  const ex = P.x - u.x, ey = P.y - RULES.eye, ez = P.z - u.z;
  // 太近（准星点在自己身后或脚下）就直接用相机方向
  if (Math.hypot(ex, ez) < 1.2) return [human.yaw, human.pitch];
  return [Math.atan2(ez, ex), Math.atan2(ey, Math.hypot(ex, ez))];
}
function humanAction() {
  const k = human.keys, u = sim.units[0];
  if (!u.alive) return null;
  const f = [Math.cos(human.yaw), Math.sin(human.yaw)], rgt = [-f[1], f[0]];
  let mx = 0, mz = 0;
  if (k.KeyW) { mx += f[0]; mz += f[1]; } if (k.KeyS) { mx -= f[0]; mz -= f[1]; }
  if (k.KeyD) { mx += rgt[0]; mz += rgt[1]; } if (k.KeyA) { mx -= rgt[0]; mz -= rgt[1]; }
  const a = { id: 0, view: humanView(), walk: !!(k.ShiftLeft || k.ShiftRight), fire: human.fire && human.locked, reload: human.reloadReq, crouch: !!k.KeyC };
  if (human.jumpReq) { a.jump = true; human.jumpReq = false; }
  if (human.knifeReq) { a.knife = true; human.knifeReq = false; }
  // 手雷：扔到准星指着的地面（打到墙就落在墙前；太远按最远 22 米算）
  if (human.nadeReq) {
    human.nadeReq = false;
    if (u.nades > 0) {
      const cd = new THREE.Vector3(Math.cos(human.yaw) * Math.cos(human.pitch), Math.sin(human.pitch), Math.sin(human.yaw) * Math.cos(human.pitch)), o = camera.position;
      const w = MAP.rayWorld(o.x, o.y, o.z, cd.x, cd.y, cd.z, 40), tt = w ? w.t : (cd.y < -0.02 ? Math.min(40, o.y / -cd.y) : 24);
      a.throw = [o.x + cd.x * tt, o.z + cd.z * tt];
    } else human.noNadeT = performance.now();
  }
  if (mx || mz) a.move = [mx, mz];
  human.reloadReq = false;
  if (u.gun === 'sniper' || u.gun === 'shotgun') { if (human.fire && human.firedHeld) a.fire = false; if (a.fire) human.firedHeld = true; if (!human.fire) human.firedHeld = false; }
  return a;
}
function humanCam(out) {
  const u = sim.units[0];
  const fx = Math.cos(human.yaw), fz = Math.sin(human.yaw), rx = -fz, rz = fx;
  const sc = units[0].root.scale.x || 1, k = Math.pow(Math.max(1, sc), 1.3);   // 海克斯体型：长大了镜头跟着抬高、拉远（和引擎里枪口高度一致）
  const P0 = units[0].root.position, ex = P0.x, ey = RULES.eye * sc + 0.1, ez = P0.z;   // 用插值后的身体位置（和画出来的人同一个点），不用 20Hz 跳变的引擎坐标：否则人在镜头里一抖一抖
  if (human.scope && u.alive) {
    out.pos.set(ex + fx * 0.3 * sc, RULES.eye * sc, ez + fz * 0.3 * sc);
  } else {
    const want = new THREE.Vector3(ex - fx * 2.4 * k * Math.cos(human.pitch) + rx * 0.75 * k, ey + 0.32 * k - Math.sin(human.pitch) * 1.6 * k, ez - fz * 2.4 * k * Math.cos(human.pitch) + rz * 0.75 * k);
    const dx = want.x - ex, dy = want.y - ey, dz = want.z - ez, L = Math.hypot(dx, dy, dz);
    const hit = MAP.rayWorld(ex, ey, ez, dx / L, dy / L, dz / L, L + 0.25);
    if (hit) want.set(ex + dx / L * (hit.t - 0.25), ey + dy / L * (hit.t - 0.25), ez + dz / L * (hit.t - 0.25));
    out.pos.copy(clampCam(want));
  }
  out.look.set(out.pos.x + Math.cos(human.yaw) * Math.cos(human.pitch) * 20, out.pos.y + Math.sin(human.pitch) * 20, out.pos.z + Math.sin(human.yaw) * Math.cos(human.pitch) * 20);
  return out;
}
function drawCrosshair(S) {
  const u = sim.units[0]; if (!u.alive) return;
  const W = hud.width, H = hud.height, cx = W / 2, cy = H / 2;
  const w = WEAPONS[u.gun];
  const spread = sim.spreadOf(u);   // 和引擎同一套散布（含海克斯：稳如老狗、被闪、空中）
  const gap = Math.max(4 * S, Math.tan(spread) / Math.tan(camera.fov * Math.PI / 360) * H / 2);
  ctx.strokeStyle = 'rgba(120,255,170,.95)'; ctx.lineWidth = 2 * S;
  ctx.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + dx * gap, cy + dy * gap); ctx.lineTo(cx + dx * (gap + 8 * S), cy + dy * (gap + 8 * S)); }
  ctx.stroke();
  // 命中提示：刚打中人时准星外画一个 ×
  const r = sim.cur; const last = r.events.findLast?.(e => e.e === 'damage' && e.by === 0);
  if (last && sim.time - last.t < 0.22) {
    const big = Math.min(1, last.dmg / 80), k = (sim.time - last.t) / 0.22, r0 = (6 + 4 * k) * S, r1 = r0 + (7 + 9 * big) * S;
    ctx.strokeStyle = last.part === 'head' ? `rgba(255,80,70,${1 - k * 0.5})` : `rgba(255,255,255,${1 - k * 0.5})`; ctx.lineWidth = (2 + big * 1.5) * S;
    ctx.beginPath(); for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { ctx.moveTo(cx + dx * r0, cy + dy * r0); ctx.lineTo(cx + dx * r1, cy + dy * r1); } ctx.stroke();
    text(`-${last.dmg}`, cx + 22 * S, cy - 20 * S - k * 10 * S, (14 + big * 8) * S, last.part === 'head' ? '#ff6a5a' : '#fff', 'left', 900);
  }
  // 暴食成长：层数涨了，准星左下角冒一个「🍖 +1 · 37 层」（真人能直接感觉到越打越大）
  { const gs = sim.growS?.[0] || 0, D = drawCrosshair; if (gs !== D.gs) { if (D.gs != null && gs > D.gs) D.gUp = { t: sim.time, n: gs - D.gs, tot: gs }; D.gs = gs; }
    const gu = D.gUp, ga = gu ? sim.time - gu.t : 9; if (ga < 0.9) text(`🍖 +${gu.n} · ${gu.tot} 层`, cx - 26 * S, cy + 34 * S - ga * 16 * S, (gu.n > 1 ? 21 : 15) * S, `rgba(255,184,107,${Math.min(1, (0.9 - ga) / 0.35)})`, 'right', 800); }
  // 击杀横幅：准星下方「击杀 名字」，连杀显示双杀 / 三杀……
  const myK = r.events.filter(e => e.e === 'kill' && e.by === 0 && Math.floor(e.id / NT) !== 0), lk = myK.at(-1);
  if (lk && sim.time - lk.t < 1.6) {
    const a = Math.min(1, (1.6 - (sim.time - lk.t)) / 0.3), pop = 1 + Math.max(0, 0.25 - (sim.time - lk.t)) * 1.6, n = myK.length;
    const tag = n >= 5 ? '五杀！' : ['', '', '双杀', '三杀', '四杀'][n] || '';
    ctx.globalAlpha = a;
    rrect(cx - 130 * S, cy + 70 * S, 260 * S, 46 * S * pop, 10 * S, 'rgba(120,10,10,.78)');
    text(`${lk.head ? '💀 爆头击杀' : '✖ 击杀'}  ${charOf(lk.id).name}`, cx, cy + 86 * S * pop, 19 * S * pop, '#fff', 'center', 900);
    if (tag) text(tag, cx, cy + 106 * S * pop, 13 * S, '#ffd84a', 'center', 900);
    ctx.globalAlpha = 1;
  }
  // 血量和子弹
  rrect(W / 2 - 160 * S, H - 58 * S, 320 * S, 42 * S, 8 * S, 'rgba(8,12,20,.7)');
  { const f = Math.max(0, Math.min(1, u.hp / u.maxHp)); rrect(W / 2 - 152 * S, H - 22 * S, 96 * S, 4 * S, 2 * S, '#ffffff22'); rrect(W / 2 - 152 * S, H - 22 * S, 96 * S * f, 4 * S, 2 * S, f > 0.3 ? '#6fe08a' : '#ff5a5a'); }
  text(`${Math.ceil(u.hp)}`, W / 2 - 140 * S, H - 39 * S, 24 * S, u.hp > u.maxHp * 0.3 ? '#fff' : '#ff5a5a', 'left', 800);
  text(`/${Math.ceil(u.maxHp)}`, W / 2 - 140 * S + ctx.measureText(`${Math.ceil(u.hp)}`).width + 2 * S, H - 35 * S, 11 * S, '#8a96a8', 'left', 600);
  text(u.reloadT > 0 ? '换弹中…' : `${u.ammo} / ${w.mag}`, W / 2 + 140 * S, H - 37 * S, 22 * S, u.ammo <= w.mag * 0.25 ? '#ffc04d' : '#fff', 'right', 800);
  text(gunCN(u.id) + (u.walking ? ' · 静步' : '') + (u.crouch > 0.5 ? ' · 蹲' : ''), W / 2, H - 37 * S, 12 * S, '#8a96a8', 'center');
  text(`手雷 ×${u.nades}  [G]`, W / 2, H - 22 * S, 11 * S, u.nades > 0 ? '#c8d2e0' : '#5a6474', 'center');
  // 我的海克斯（右下角，按拿到的顺序）
  if (HEX_ON && !pickWait?.first) {
    const all0 = sim.aug?.[0] || [], mine = [...new Set(all0)].filter(k => AUGS[k]);
    if (mine.length) {
      const x1 = W - 14 * S, rh = 24 * S, y1 = H - 16 * S - mine.length * rh;
      rrect(x1 - 200 * S, y1 - 26 * S, 200 * S, mine.length * rh + 32 * S, 8 * S, 'rgba(8,12,20,.66)');
      text('我的海克斯', x1 - 188 * S, y1 - 12 * S, 11 * S, '#8a96a8', 'left', 600);
      mine.forEach((k, i) => { const a = AUGS[k], L = lvOfAug(all0, k), st = k === 'grow' ? sim.growS?.[0] : k === 'giant' ? sim.giantS?.[0] : 0; text(`${a.icon} ${a.name}${L > 1 ? ' ' + ROMAN[L] : ''}${st ? ` · ${st} 层` : ''}`, x1 - 188 * S, y1 + (i + 0.5) * rh, 14 * S, TIER_STYLE[a.tier][0], 'left', 700); });
    }
  }
  if (human.noNadeT && performance.now() - human.noNadeT < 900) text('没有手雷了（开局有钱会自动买）', W / 2, H - 80 * S, 14 * S, '#ffc04d', 'center', 700);
  // 中弹方向：准星周围一段红色弧线，指向开枪的人（CS 的受击指示）
  const seenBy = new Set();
  for (let i = r.events.length - 1; i >= 0; i--) {
    const e = r.events[i]; if (sim.time - e.t > 1.2) break;
    if (e.e !== 'damage' || e.to !== 0 || e.by == null || e.by === 0 || seenBy.has(e.by)) continue;
    seenBy.add(e.by);
    const v = sim.units[e.by]; if (!v) continue;
    const ang = Math.atan2(v.z - u.z, v.x - u.x) - human.yaw;   // 0 = 正前方，正 = 右边
    const a = ang - Math.PI / 2, R0 = 120 * S, al = 1 - (sim.time - e.t) / 1.2;
    ctx.strokeStyle = `rgba(255,50,40,${0.85 * al})`; ctx.lineWidth = 7 * S; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx, cy, R0, a - 0.32, a + 0.32); ctx.stroke(); ctx.lineCap = 'butt';
  }
  // 被闪光连锁闪到：整屏发白
  if (u.blindT > sim.time) { ctx.fillStyle = `rgba(255,255,250,${Math.min(0.85, (u.blindT - sim.time) / 1.5 * 0.9)})`; ctx.fillRect(0, 0, W, H); }
  // 受伤时屏幕边缘发红
  const hurt = r.events.findLast?.(e => e.e === 'damage' && e.to === 0);
  if (hurt && sim.time - hurt.t < 0.4) {
    const g = ctx.createRadialGradient(cx, cy, H * 0.35, cx, cy, H * 0.8); g.addColorStop(0, 'rgba(160,0,0,0)'); g.addColorStop(1, `rgba(160,0,0,${0.45 * (1 - (sim.time - hurt.t) / 0.4)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
}

// ---------- 主循环 ----------
say('');
const seek = document.getElementById('seek'), clock = document.getElementById('clock');
// 按「第几回合 + 回合内秒数」定位（名场面链接、片段录制用）
function Tof(round, rt) {
  const s = TL.segs.find(s => s.kind === 'play' && s.ri === round - 1); if (!s) return 0;
  return s.t0 + unwarpT(s, Math.max(0, rt));
}
if (!PLAY && Q.has('round')) {
  const rd = +Q.get('round'), s = TL.segs.find(s => s.kind === 'play' && s.ri === rd - 1);
  if (Q.has('rt0')) Q.set('from', Tof(rd, +Q.get('rt0')).toFixed(3));
  else if (!Q.has('from')) Q.set('from', (s ? s.t0 - introOf(match.rounds[rd - 1]) : 0).toFixed(3));
  if (Q.has('rt1')) Q.set('to', Tof(rd, +Q.get('rt1')).toFixed(3));
  else if (!Q.has('to') && s) Q.set('to', (s.t0 + s.dur + OUTRO).toFixed(3));
}
let T = +(Q.get('t') || Q.get('from') || 0), speed = 1, paused = false, lastNow = performance.now();
CAP_T0 = T;
if (!PLAY) {
  document.getElementById('play').onclick = (e) => { paused = !paused; e.target.textContent = paused ? '播放' : '暂停'; audioInit(); };
  document.getElementById('speed').onclick = (e) => { speed = speed === 1 ? 2 : speed === 2 ? 0.5 : 1; e.target.textContent = speed + '×'; };
  seek.oninput = () => { T = seek.value / 1000 * TL.total; };
  addEventListener('keydown', (e) => {
    if (e.code === 'Space') { paused = !paused; audioInit(); } if (e.code === 'ArrowRight') T += 5; if (e.code === 'ArrowLeft') T -= 5;
    if (e.code === 'Digit1') camMode = 'director';
    if (e.code === 'Digit3') camMode = 'overview';
    if (e.code === 'Digit2' || e.code === 'KeyQ' || e.code === 'KeyE') {
      const L = locate(T), alive = units.filter(U => U.state?.alive).map(U => U.id);
      if (camMode !== 'follow') { camMode = 'follow'; followId = camShows ?? L.r.cam.focus[Math.min(L.r.cam.focus.length - 1, Math.floor(L.t / tick))]; }
      else if (alive.length) { const j = alive.indexOf(followId); followId = alive[(j + (e.code === 'KeyQ' ? alive.length - 1 : 1)) % alive.length]; }
    }
  });
  addEventListener('pointerdown', () => audioInit(), { once: true });
}

// ---------- 体型变化的那一刻（海克斯：泰坦巨人 / 缩小术）----------
// 这一回合体型和上一回合不一样的人：开打 0.35 秒后弹性放大 / 缩小，脚下一圈光、头顶「体积变大！」，导播镜头正面给 ~3 秒
const GROW = { delay: 0.8, dur: 1.4, show: 3.0 };
function sizeChanges(r) {
  if (r._sz !== undefined) return r._sz;
  const i = match.rounds.indexOf(r), pr = i > 0 ? match.rounds[i - 1] : null, lf = pr?.frames?.at(-1)?.u;
  const prev = pr ? (pr.hex?.scale || []).map((s0, id) => lf?.[id]?.[11] ?? s0) : null;   // 第四版：上回合结束时的体型（回合中途会长）
  r._sz = (r.hex?.scale || []).map((s, id) => ({ id, from: prev?.[id] ?? 1, to: s })).filter(c => Math.abs(c.to - c.from) > 0.01);
  r._sz.sort((a, b) => Math.abs(Math.log(b.to / b.from)) - Math.abs(Math.log(a.to / a.from)));
  return r._sz;
}
// 当前画面上的体型（第四版回合中途会长；镜头、特效高度都跟它走）
function scNow(r, id) { const U = units[id]; return U?.root ? U.root.scale.x || 1 : r.hex?.scale?.[id] ?? 1; }
function sizeNow(r, id, t) {
  const to0 = r.hex?.scale?.[id] ?? 1;
  if (!HEX_ON) return to0;
  // 第四版：回合中途体型会长（暴食成长 / 巨像觉醒），按帧里记的体型走，层数涨的那一下弹一下
  const live = r.frames?.length && r.frames[0].u[id]?.[11] != null ? unitAt(r, id, t).sc : null;
  const ratio = live ? live / to0 : 1;
  let pop = 1;
  if (live) { const g = growEvs(r, id); for (let q = g.length - 1; q >= 0; q--) { const a = t - g[q].t; if (a < 0) continue; if (a < 0.7) pop = 1 + (g[q].k === 'giant' ? 0.12 : 0.05) * Math.sin(a / 0.7 * Math.PI) * (1 - a / 0.7); break; } }
  return sizeNow0(r, id, t) * ratio * pop;
}
function growEvs(r, id) { if (r._gevN !== r.events.length) { r._gev = {}; r._gevN = r.events.length; } return r._gev[id] ??= r.events.filter(e => e.e === 'hex' && (e.k === 'grow' || e.k === 'giant') && e.id === id); }   // 真人对局里事件一直在加，事件数变了就重算
function sizeNow0(r, id, t) {
  const to = r.hex?.scale?.[id] ?? 1;
  const c = sizeChanges(r).find(c => c.id === id); if (!c) return to;
  const k = (t - GROW.delay) / GROW.dur; if (k <= 0) return c.from; if (k >= 1) return to;
  return c.from + (to - c.from) * (1 - Math.pow(2, -6 * k) * Math.cos(k * Math.PI * 3));   // 0.3 秒涨上去、冲过头一点、弹回定住
}
const growRings = [];
function growFx(r, t) {
  let n = 0;
  if (HEX_ON) for (const c of sizeChanges(r)) {
    const U = units[c.id], age = t - GROW.delay; if (age < 0 || age > 1.7 || !U.state?.alive) continue;
    const big = c.to > c.from;
    for (let q = 0; q < 3; q++) {
      const a = age - q * 0.22; if (a < 0 || a > 1.1) continue;
      const m = growRings[n] ??= (() => { const m = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 56), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending })); m.rotation.x = -Math.PI / 2; scene.add(m); return m; })();
      n++;
      const k = a / 1.1, R = big ? 0.5 + k * 3.4 * c.to : 2.8 * (1 - k) + 0.25;   // 变大：光圈往外炸；变小：往里收
      m.material.color.set(big ? 0xffb733 : 0x55d6ff); m.material.opacity = (1 - k) * 0.95;
      m.scale.setScalar(R); m.position.set(U.root.position.x, 0.05 + q * 0.01, U.root.position.z); m.visible = true;
    }
  }
  for (let i = n; i < growRings.length; i++) growRings[i].visible = false;
}
function sizeLabel(r, t, S) {
  const W = hud.width, H = hud.height;
  for (const c of sizeChanges(r)) {
    const U = units[c.id], age = t - GROW.delay; if (age < 0 || age > GROW.show || !U.state?.alive) continue;
    const sc = sizeNow(r, c.id, t);
    _pv.set(U.root.position.x, 2.0 * sc + 0.3, U.root.position.z).project(camera);
    if (_pv.z > 1 || Math.abs(_pv.x) > 1.05 || Math.abs(_pv.y) > 1.05) continue;
    const X = (_pv.x + 1) / 2 * W, Y = Math.max(100 * S, (1 - _pv.y) / 2 * H);
    const big = c.to > c.from, a = Math.min(1, age / 0.12, (GROW.show - age) / 0.4);
    const pop = age < 0.22 ? 0.5 + age / 0.22 * 0.7 : age < 0.38 ? 1.2 - (age - 0.22) / 0.16 * 0.2 : 1;
    ctx.globalAlpha = a; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    ctx.font = `900 ${30 * S * pop}px -apple-system, "PingFang SC", sans-serif`;
    ctx.lineWidth = 6 * S; ctx.strokeStyle = 'rgba(0,0,0,.8)';
    const s1 = big ? '体积变大！' : '体积变小！';
    ctx.strokeText(s1, X, Y - 18 * S); ctx.fillStyle = big ? '#ffc23d' : '#5fdcff'; ctx.fillText(s1, X, Y - 18 * S);
    ctx.font = `800 ${15 * S}px -apple-system, "PingFang SC", sans-serif`; ctx.lineWidth = 4 * S;
    const s2 = `${charOf(c.id).name} · 体型 ×${+c.to.toFixed(2)}`;
    ctx.strokeText(s2, X, Y + 8 * S); ctx.fillStyle = '#fff'; ctx.fillText(s2, X, Y + 8 * S);
    const sy = sayOf(r, c.id);
    if (sy?.say && camShows === c.id) {   // 只给镜头主角配原话气泡，免得叠字
      const q = `「${sy.say}」`, fs = 17 * S; ctx.font = `800 ${fs}px -apple-system, "PingFang SC", sans-serif`;
      const w = Math.min(W * 0.8, ctx.measureText(q).width + 24 * S), bx = Math.max(8 * S, Math.min(W - w - 8 * S, X - w / 2)), by = Y + 26 * S;
      rrect(bx, by, w, 34 * S, 8 * S, 'rgba(10,10,14,.78)');
      rrect(bx, by - 15 * S, 62 * S, 18 * S, 4 * S, '#ffd23a');
      text('局内原话', bx + 31 * S, by - 6 * S, 11 * S, '#1a1400', 'center', 900);
      text(q, bx + w / 2, by + 17 * S, fs, '#ffe27a', 'center', 800);
    }
  }
  ctx.globalAlpha = 1;
}
// 正面机位：机位整段固定（按变化前后较大的体型取景），人在画面里长大 / 缩小才看得出来
// 7 个角度 × 2 个距离打分：到胸口、头顶、左右肩外侧都要看得见（不贴墙、不被门板挡半边），取最好的；整段同一个机位，不跟着人晃
function growCam(r, c, t, out) {
  const key = `${r.round}:${c.id}`;
  if (growCam.k !== key) {
    const p = unitAt(r, c.id, GROW.delay), M = Math.max(c.from, c.to), yaw = p.yaw;
    let best = null;
    for (const dm of [1, 0.78]) for (const da of [0.3, -0.3, 0.8, -0.8, 1.4, -1.4, 2.2, -2.2, Math.PI]) {
      const a = yaw + da, dist = (2.6 + 2.0 * M) * dm, pos = new THREE.Vector3(p.x + Math.cos(a) * dist, 0.8 + 0.7 * M, p.z + Math.sin(a) * dist);
      const rx = -Math.sin(a), rz = Math.cos(a);
      const tg = [[0, 1.05 * M, 0], [0, 1.95 * M, 0], [rx * 1.1 * M, 1.0 * M, rz * 1.1 * M], [-rx * 1.1 * M, 1.0 * M, -rz * 1.1 * M], [0, 0.15, 0]];
      let sc = 1;
      for (const [ox, oy, oz] of tg) { const q = new THREE.Vector3(p.x + ox, oy, p.z + oz), L = pos.distanceTo(q); sc = Math.min(sc, clearBetween(pos, q) / L); }
      // 别人挡在镜头和主角之间（或镜头钻进别人身体里）也扣分：泰坦队友贴身站时最常见
      const lk = new THREE.Vector3(p.x, 1.05 * M, p.z), seg = lk.clone().sub(pos), sl = seg.length(); seg.divideScalar(sl);
      for (let o = 0; o < units.length; o++) {
        if (o === c.id) continue; const q = unitAt(r, o, GROW.delay); if (!q || q.alive === false) continue;
        const os = scNow(r, o), v = new THREE.Vector3(q.x - pos.x, 1.0 * os - pos.y, q.z - pos.z), along = v.dot(seg);
        if (along < -0.6 * os || along > sl - 0.5) continue;
        const off = Math.hypot(v.x - seg.x * along, v.z - seg.z * along);
        if (off < 0.75 * os) sc -= 0.6;
      }
      sc -= Math.abs(da) * 0.03 + (dm < 1 ? 0.05 : 0);   // 同分时偏好正面、远一点
      if (!best || sc > best.sc) best = { sc, pos, look: new THREE.Vector3(p.x, 1.05 * M, p.z), p0: { x: p.x, z: p.z }, M };
    }
    growCam.k = key; growCam.v = best && best.sc > 0.7 ? best : null;
  }
  const v = growCam.v; if (!v) return null;
  // 人在走：机位跟着平移（相对位置不变）；平移后被墙挡了就放弃这个镜头，回到普通导播
  // 变身前（t < delay）机位停在变身那一刻的位置，不跟着出生点平移（逐帧录制从 0 秒开始，平移过去常撞墙，会把整段锁死）
  const p = unitAt(r, c.id, Math.max(t, GROW.delay)), dx = p.x - v.p0.x, dz = p.z - v.p0.z;
  out.pos.set(v.pos.x + dx, v.pos.y, v.pos.z + dz); out.look.set(p.x, v.look.y, p.z);
  if (clearBetween(out.pos, out.look) < out.pos.distanceTo(out.look) - 0.2) { if (t >= GROW.delay) growCam.v = null; return null; }   // 变身开始后挡了一次就这一段都不用（不来回切）
  out.fov = 50;
  return out;
}

function renderAt(r, t, seg, camFn) {
  applyLoadout(r);
  poseUnits(r, t);
  if (HEX_ON) poseChicks(r, t);
  drawFx(r, t);
  growFx(r, t);
  if (BOMB_ON) bombVis(r, t);
  const c = camFn();
  if (window.__camOverride) { const o = window.__camOverride; camera.position.set(...o.pos); camera.lookAt(...o.look); } else { camera.position.copy(c.pos); camera.lookAt(c.look); }
  // 镜头被墙逼得贴到人背上时（泰坦体型尤其明显），把离镜头太近的人淡成半透明，别挡满屏幕
  for (const U of units) {
    const sc = scNow(r, U.id), d = Math.hypot(camera.position.x - U.root.position.x, CAM_LIFT ? Math.max(0, camera.position.y - 1.75 * sc) : 0, camera.position.z - U.root.position.z);   // 镜头抬高了就不用淡
    const camOp = window.__camOverride ? 1 : PLAY && U.id === 0 ? (d < 0.75 * sc ? 0.35 : 1) : Math.max(0.5, Math.min(1, (d - 0.9 * sc) / (1.4 * sc)));   // 真人自己：第三人称镜头常年 2 米多，旧公式会让身体在半透明和不透明之间来回闪（虚影）
    const inv = HEX_ON && U.state?.alive && (U.state.flags & 1024) ? 0.18 + 0.06 * Math.sin(t * 9) : 1;   // 海克斯·隐身：半透明，带一点闪
    const op = camOp * inv;
    if (U._op === op) continue;
    U._op = op;
    if (!U._mats) { U._mats = []; U.root.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) if (!U._mats.includes(m)) U._mats.push(m); }); }
    for (const m of U._mats) {
      if (m.userData.op0 == null) { m.userData.op0 = m.opacity; m.userData.wasT = m.transparent; m.userData.dw0 = m.depthWrite; }
      const t1 = op < 1 || m.userData.wasT; if (m.transparent !== t1) { m.transparent = t1; m.needsUpdate = true; }
      m.opacity = m.userData.op0 * op; m.depthWrite = m.userData.wasT ? m.userData.dw0 : true;
    }
    U.root.visible = camOp > 0.3;
  }
  // 镜头附近有人开大枪（狙 / 沙鹰 / 霰弹）：画面轻轻一震
  if (!PLAY && !window.__camOverride) {
    let sh = 0; const j1 = Math.floor(t / tick);
    for (let j = Math.max(0, j1 - 12); j <= j1; j++) for (const e of r.evAt?.[j] || []) {
      if (e.e === 'boom' && t >= e.t) { const d = Math.hypot(e.x - camera.position.x, e.z - camera.position.z); sh = Math.max(sh, 3 * Math.max(0, 1 - (t - e.t) / 0.6) * Math.max(0, 1 - d / 22)); continue; }
      if (e.e !== 'shot' || t < e.t) continue;
      const g = e.gun === 'sniper' ? 1 : e.gun === 'shotgun' ? 0.7 : e.gun === 'deagle' ? 0.6 : 0.15, p = units[e.by].state;
      const d = Math.hypot(p.x - camera.position.x, p.z - camera.position.z); if (d > 7) continue;
      sh = Math.max(sh, g * Math.max(0, 1 - (t - e.t) / 0.2) * (1 - d / 7));
    }
    if (sh > 0) { camera.rotateX(Math.sin(t * 95) * 0.014 * sh); camera.rotateY(Math.cos(t * 73) * 0.009 * sh); }
  }
  fill.position.copy(c.pos).add(new THREE.Vector3(0, 0.8, 0));
  const fov = PLAY && human?.scope && sim.units[0].alive ? (sim.units[0].gun === 'sniper' ? 18 : 40) : (c.fov || 55);
  if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  // 开镜时隐藏自己
  if (PLAY) units[0].root.visible = !(human.scope && sim.units[0].alive);
  composer.render();
  drawHud(r, t, seg);
  if (DMG_NUM && (seg.kind === 'play' || seg.kind === 'outro')) dmgNums(r, t);
  if (RADAR && (seg.kind === 'play' || seg.kind === 'outro')) drawRadar(r, t);
}
// 小地图（CS 式雷达，?radar=0 关）：俯视、北朝上；观战显示 6 个人，真人模式只显示队友和此刻被我方看见的敌人
const RADAR = Q.get('radar') !== '0';
let radarBg = null;
function drawRadar(r, t) {
  const S = hud.height / 720, B = MAP.BOUNDS, mw = B.x1 - B.x0, mh = B.z1 - B.z0;
  const w = Math.round(220 * S), h = Math.round(w * mh / mw);
  const x0 = 14 * S, y0 = hud.height - (PLAY ? 16 * S : (REC ? 66 : 92) * S) - h;
  if (!radarBg || radarBg.width !== w) {
    radarBg = document.createElement('canvas'); radarBg.width = w; radarBg.height = h;
    const g = radarBg.getContext('2d');
    g.fillStyle = 'rgba(96,102,114,.62)'; g.beginPath(); g.roundRect(0, 0, w, h, 8 * S); g.fill();
    for (const b of MAP.BOXES) {
      if (b.vis === false) continue;
      g.fillStyle = b.h >= 1.6 ? 'rgba(14,18,26,.9)' : 'rgba(44,50,62,.8)';
      g.fillRect((b.x - b.w / 2 - B.x0) / mw * w, (b.z - b.d / 2 - B.z0) / mh * h, Math.max(1, b.w / mw * w), Math.max(1, b.d / mh * h));
    }
    g.strokeStyle = 'rgba(255,255,255,.18)'; g.lineWidth = 1; g.beginPath(); g.roundRect(0.5, 0.5, w - 1, h - 1, 8 * S); g.stroke();
    if (BOMB_ON && MAP.TAC.bomb) for (const [k, st] of Object.entries(MAP.TAC.bomb.sites)) {
      const sx = (st.x - B.x0) / mw * w, sy = (st.z - B.z0) / mh * h;
      g.fillStyle = 'rgba(255,80,60,.22)'; g.beginPath(); g.arc(sx, sy, st.r / mw * w, 0, Math.PI * 2); g.fill();
      g.font = `900 ${14 * S}px -apple-system, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = 'rgba(255,120,100,.95)'; g.fillText(k, sx, sy);
    }
  }
  if (radarBg.width && radarBg.height) ctx.drawImage(radarBg, x0, y0);   // 窗口被隐藏（宽高 0）时跳过，不然整个循环报错停住
  const f = r.frames[Math.min(r.frames.length - 1, Math.max(0, Math.floor(t / tick)))];
  const seen = PLAY ? new Set(f.vis?.[0] || []) : null, focus = PLAY ? 0 : camShows ?? r.cam?.focus?.[Math.min(r.cam.focus.length - 1, Math.floor(t / tick))];
  if (BOMB_ON && f.bomb && f.bomb[0] !== 0 && f.bomb[0] !== 4) {   // 掉在地上 / 已下的包
    const bx = x0 + (f.bomb[1] - B.x0) / mw * w, by = y0 + (f.bomb[2] - B.z0) / mh * h, on = f.bomb[0] !== 2 || (t * 3) % 1 < 0.55;
    ctx.fillStyle = f.bomb[0] === 3 ? '#7fd4ff' : on ? '#ff3b30' : '#7a1d18'; ctx.fillRect(bx - 4 * S, by - 3 * S, 8 * S, 6 * S);
  }
  for (const U of units) {
    const p = unitAt(r, U.id, t), team = teamOf(U.id);
    if (PLAY && team === 1 && !seen.has(U.id) && p.alive) continue;
    const px = x0 + (p.x - B.x0) / mw * w, py = y0 + (p.z - B.z0) / mh * h;
    if (!p.alive) {
      ctx.strokeStyle = 'rgba(190,190,190,.7)'; ctx.lineWidth = 1.5 * S; const d = 3 * S;
      ctx.beginPath(); ctx.moveTo(px - d, py - d); ctx.lineTo(px + d, py + d); ctx.moveTo(px + d, py - d); ctx.lineTo(px - d, py + d); ctx.stroke(); continue;
    }
    const fx = Math.cos(p.yaw), fz = Math.sin(p.yaw), R = (U.id === focus ? 5 : 4) * S;
    ctx.fillStyle = TEAM_COL[team]; ctx.beginPath(); ctx.arc(px, py, R, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(px + fx * R * 2.1, py + fz * R * 2.1); ctx.lineTo(px - fz * R * 0.8, py + fx * R * 0.8); ctx.lineTo(px + fz * R * 0.8, py - fx * R * 0.8); ctx.fill();
    if (U.id === focus) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * S; ctx.beginPath(); ctx.arc(px, py, R + 2 * S, 0, Math.PI * 2); ctx.stroke(); }
    if (BOMB_ON && f.bomb && f.bomb[0] === 0 && f.bomb[3] === U.id) { ctx.fillStyle = '#ff3b30'; ctx.fillRect(px - 2.5 * S, py - R - 6 * S, 5 * S, 4 * S); }
    if (p.flags & 4) { ctx.fillStyle = 'rgba(255,230,140,.9)'; ctx.beginPath(); ctx.arc(px + fx * R * 2.6, py + fz * R * 2.6, 1.6 * S, 0, Math.PI * 2); ctx.fill(); }   // 正在开枪
  }
}
// 伤害数字（海克斯大乱斗默认开，?dmg=0 关 / ?dmg=1 正赛也开）：挨打的人头顶飘出数字，爆头红、大伤害橙；隔墙的不画
const _dv = new THREE.Vector3();
function dmgNums(r, t) {
  const S = hud.height / 720, j1 = Math.floor(t / tick), groups = new Map();
  // 同一个人连续挨打（两枪间隔 < 0.4 秒）合成一个累加数字，跟着最后一枪刷新；停火 0.9 秒后淡出（加特林刮痧不再刷一串 4 4 4）
  const cur = new Map();
  for (let j = Math.max(0, j1 - 120); j <= j1; j++) for (const e of r.evAt?.[j] || []) {
    if (e.e !== 'damage' || t < e.t || !(e.dmg > 0)) continue;
    let g = cur.get(e.to);
    if (!g || e.t - g.last > 0.4) { g = { to: e.to, by: e.by, t: e.t, last: e.t, dmg: 0, head: false }; cur.set(e.to, g); groups.set(`${e.to}:${e.t}`, g); }
    g.dmg += e.dmg; g.head ||= e.part === 'head'; g.last = e.t; g.hit = e.t;
  }
  for (const g of groups.values()) {
    if (t - g.last > 0.9) continue;
    g.t = Math.max(g.t, g.last - 0.12);
    const k = Math.min(1, (t - g.last) / 0.9), sc = scNow(r, g.to), p = unitAt(r, g.to, g.t);
    const h = (Math.sin(g.t * 37.1 + g.to) * 0.5) * 0.5;
    _dv.set(p.x + h * Math.sin(p.yaw), 1.85 * sc + k * 0.75, p.z - h * Math.cos(p.yaw));
    const dist = camera.position.distanceTo(_dv); if (dist > 40) continue;
    const pc = unitAt(r, g.to, t), body = new THREE.Vector3(pc.x, 1.15 * sc, pc.z), bd = camera.position.distanceTo(body);
    if (clearBetween(camera.position, body) < bd - 0.45) continue;   // 人被墙 / 门挡着就不画
    _dv.project(camera); if (_dv.z > 1 || Math.abs(_dv.x) > 1.1 || Math.abs(_dv.y) > 1.1) continue;
    const x = (_dv.x + 1) / 2 * hud.width, y = Math.max(78 * S, (1 - _dv.y) / 2 * hud.height);   // 别压住顶部比分条
    const pop = k < 0.08 ? 1 + (1 - k / 0.08) * 0.45 : 1, size = (g.head ? 26 : 20) * S * pop * Math.max(0.6, Math.min(1.25, 9 / dist));
    ctx.globalAlpha = Math.min(1, (1 - k) * 1.6);
    ctx.font = `900 ${size}px -apple-system, "PingFang SC", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5 * S; ctx.strokeStyle = 'rgba(0,0,0,.75)';
    const s = String(Math.round(g.dmg)) + (g.head ? '!' : '');
    ctx.strokeText(s, x, y); ctx.fillStyle = g.head ? '#ff4a4a' : g.dmg >= 50 ? '#ffb23e' : '#ffffff'; ctx.fillText(s, x, y);
    ctx.globalAlpha = 1;
  }
}

// 观战：T → 画面
let prevT = T, prevRound = null, prevSeg = null, prevSegT = 0;
// 回合开始「咔-嘀嘀」、回合结束的和弦、海克斯翻卡 / 选中（按段内时间触发，拖进度条不会补放）
function segSounds(L) {
  const seg = L.seg, st = L.segT, same = prevSeg === seg && st >= prevSegT && st - prevSegT < 0.5;
  const at = (x) => same ? prevSegT < x && st >= x : false;
  const cx = camera.position.x, cz = camera.position.z;
  sndNow = 0;
  if (seg.kind === 'play' && prevSeg && prevSeg.kind === 'intro' && prevSeg.ri === seg.ri) play(SND.rstart, cx, cz, 0.55);
  if (seg.kind === 'outro' && prevSeg && prevSeg.kind === 'play' && prevSeg.ri === seg.ri) play(SND.rend, cx, cz, 0.5);
  if (seg.kind === 'intro' && L.r.hex?.offers) {
    if (at(0.35)) play(SND.swish, cx, cz, 0.5, 1.3);
    for (let id = 0; id < 2 * NT; id++) if (at(2.5 + id * 0.32)) play(SND.card, cx, cz, 0.35, 1 + id * 0.03);
  }
  prevSeg = seg; prevSegT = st;
}
function frameWatch(dt) {
  if (!paused) T = Math.min(TL.total, T + dt * speed);
  const L = locate(T);
  renderAt(L.r, L.t, { kind: L.seg.kind, segT: L.segT, dur: L.seg.dur, win: L.win }, () => directedCam(L.r, L.t, L.seg.kind, L.segT, L.win));
  const sg = L.seg; sndMap = tt => sg.kind === 'play' ? sg.t0 + unwarpT(sg, tt) : T;
  sndRate = L.win ? 0.72 : 1;
  if (prevRound === L.r && L.seg.kind === 'play') soundsBetween(L.r, prevT, L.t);
  segSounds(L);
  prevT = L.t; prevRound = L.r;
  if (!REC) {
    seek.value = Math.round(T / TL.total * 1000); clock.textContent = `${T.toFixed(1)} / ${TL.total.toFixed(0)}s`;
  }
}

// 真人：实时 20 tick
let acc = 0, pauseUntil = 0, shownRound = null, lastRoundT = 0;
function framePlay(dt) {
  if (!human.paused && human.started && !sim.over && !pickWait) {
    acc += Math.min(dt, 0.1);
    while (acc >= tick) {
      acc -= tick;
      if (performance.now() < pauseUntil) break;
      const before = sim.round;
      const acts = [0, 1].map(t => bots[t](sim.observe(t)));
      const ha = humanAction();
      acts[0].units = acts[0].units.filter(a => a.id !== 0);
      if (ha) acts[0].units.push(ha);
      sim.step(acts);
      if (pickWait) break;
      if (sim.round !== before) { pauseUntil = performance.now() + 2600; shownRound = match.rounds[match.rounds.length - 2]; human.scope = false; }
    }
  }
  // 选卡回合：回合结束先停住（显示本回合结果 1.6 秒），再弹出三张卡
  if (pickWait && !pickWait.first && !pickWait.queued) { pickWait.queued = true; shownRound = sim.cur; pauseUntil = Infinity; human.scope = false; setTimeout(showPick, 1600); }
  // 两回合之间：停在上一回合最后一帧，显示结果
  let r = sim.cur, seg = { kind: 'play', segT: 0 };
  if (performance.now() < pauseUntil && shownRound) { r = shownRound; seg = { kind: 'outro', segT: pauseUntil === Infinity ? 2.6 : 2.6 - (pauseUntil - performance.now()) / 1000 }; }
  else if (sim.over) { r = match.rounds[match.rounds.length - 1]; seg = { kind: 'final', segT: 1 }; if (!human.overShown) { human.overShown = true; try { document.exitPointerLock?.(); } catch {} } }
  prep(r);
  const last = (r.frames.length - 1) * tick;
  const t = seg.kind === 'play' ? Math.max(0, last - tick + Math.min(acc, tick)) : last;
  // 自己死了 → 看队友（导播）
  const camFn = () => sim.units[0].alive && seg.kind === 'play' ? humanCam(camState) : directedCam(r, t, seg.kind === 'final' ? 'final' : 'play', seg.segT);
  renderAt(r, t, seg, camFn);
  if (seg.kind === 'play') {
    soundsBetween(r, lastRoundT, t); lastRoundT = t;
    if (!sim.units[0].alive) { const S = hud.height / 720; text('你阵亡了 · 正在看队友', hud.width / 2, hud.height - 90 * S, 16 * S, '#ff8080', 'center', 700); }
    else drawCrosshair(hud.height / 720);
    if (human.keys.Tab) finalBoard(hud.height / 720);
  } else lastRoundT = 0;
  if (sim.over) { const S = hud.height / 720; text('按 Enter 换个种子再来一局', hud.width / 2, hud.height - 40 * S, 18 * S, '#ffd25e', 'center', 800); }
}

if (REC) {
  // 录屏：逐帧确定地渲染，POST 给本机服务
  const name = Q.get('name') || 'cs';
  const from = +(Q.get('from') || 0), to = Math.min(TL.total, +(Q.get('to') || TL.total));
  const n = Math.ceil((to - from) * FPS);
  for (let k = 0; k < n; k++) {
    T = from + k / FPS;
    frameWatch(0);
    // HUD 和 3D 画面合成到一张图
    const out = document.createElement('canvas'); out.width = RW; out.height = RH;
    const o = out.getContext('2d'); o.drawImage(glCanvas, 0, 0, RW, RH); o.drawImage(hud, 0, 0, RW, RH);
    const blob = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.92));
    await fetch(`/frames/${name}/${String(k + 1).padStart(5, '0')}.jpg`, { method: 'POST', body: blob });
    if (k % 30 === 0) document.title = `录制 ${k}/${n}`;
  }
  await fetch(`/done/${name}`, { method: 'POST', body: JSON.stringify({ frames: n, fps: FPS, from, to, amb: AMB, sounds: recSounds.map(x => ({ ...x, t: +(x.t - from).toFixed(3) })).filter(x => x.t >= 0) }) });
  document.title = '录制完成';
} else {
  const loop = (now) => {
    const dt = Math.min(0.1, (now - lastNow) / 1000); lastNow = now;
    if (PLAY) framePlay(dt); else frameWatch(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
window.__cs = { match, get sim() { return sim; }, get pickWait() { return pickWait; }, get bots() { return bots; }, units, human, TL: () => TL, Tof: (a, b) => Tof(a, b), unitAt: (r, i, t) => unitAt(r, i, t), locate: (x) => locate(x), camera, MAP, renderer, composer, scene, growCam, seek: (t) => { T = t; paused = true; frameWatch(0); return locate(T).seg; } };
