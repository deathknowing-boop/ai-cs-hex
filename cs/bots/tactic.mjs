// CS 模式样例 bot：一份程序指挥本队 3 人，只用观测里的信息。
// 打法：三人分走北 / 中 / 南三条路，先占点卡角度，再按时间往前压；
// 看见人：急停 → 瞄头 → 远点打、近了扫（会压枪），打完一梭子侧移再出；残血退到掩体后换弹；
// 没看见人时，准星放在最可能出人的方向（预瞄），靠近敌人时静步。
// 用法：import { create } from './tactic.mjs'; const act = create(startInfo, { style: 'hold' })
import { BOXES, clearLine, isFree, TAC } from '../engine/map.mjs';
import { createBrain } from './bomb_brain.mjs';

// 路线 / 霰弹蹲点 / 搜索点跟着地图走（map.mjs 的 TAC，西边视角，东边点对称）
const LANES = new Proxy({}, { get: (_, k) => TAC.lanes[k] });
const AMBUSH = new Proxy({}, { get: (_, k) => TAC.ambush[k] });
const STYLES = {
  hold: { push: 22, pushStep: 9, aggro: 0.35, burstFar: 3, walkNear: 14 },
  push: { push: 6, pushStep: 5, aggro: 0.8, burstFar: 4, walkNear: 8 },
  mixed: { push: 13, pushStep: 7, aggro: 0.55, burstFar: 3, walkNear: 11 },
};

export function create(start, opts = {}) {
  const S = STYLES[opts.style || 'mixed'];
  const R = start.rules, W = start.weapons, HB = start.hitbox;
  const mem = {};            // 敌人 id → { x, z, time }
  const hpMem = {};          // 敌人 id → 自己队打出来后知道的剩余血量
  const noise = [];          // 听到的声音 { x, z, time }
  const unitState = {};      // 自己人：{ lane, step, strafeT, strafeDir, burst, peekT }
  let side = 1, jit = 0, rnd = Math.random, brain = null;
  const mkRng = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const flip = ([x, z]) => side === 1 ? [x, z] : [-x, -z];
  const ang = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  const dist = (a, b) => Math.hypot(a.x - b[0], a.z - b[1]);

  // 掩体点：贴着盒子四周的格点，预先算好
  const COVER = [];
  for (const b of BOXES) {
    if (b.h < 1) continue;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const x = b.x + ox * (b.w / 2 + 0.75), z = b.z + oz * (b.d / 2 + 0.75);
      if (isFree(x, z)) COVER.push({ x, z, h: b.h });
    }
  }
  const hiddenFrom = (p, threat) => !clearLine(threat[0], R.eye, threat[1], p.x, 1.15, p.z) && !clearLine(threat[0], R.eye, threat[1], p.x, 1.6, p.z);

  return function act(obs) {
    side = obs.side === 'west' ? 1 : -1;
    if (obs.new_round) { rnd = mkRng((obs.round || 1) * 7919 + (obs.side === 'west' ? 1 : 2)); jit = rnd() * 8 - 3; for (const k of Object.keys(mem)) delete mem[k]; for (const k of Object.keys(hpMem)) delete hpMem[k]; noise.length = 0; for (const k of Object.keys(unitState)) delete unitState[k]; }
    for (const e of obs.enemies) mem[e.id] = { x: e.x, z: e.z, time: obs.time, gun: e.gun };
    for (const ev of obs.events) { if (ev.e === 'kill') delete mem[ev.id]; if (ev.e === 'damage' && ev.hp != null && ev.to != null) hpMem[ev.to] = ev.hp; }
    for (const h of obs.heard) noise.push({ x: h.x, z: h.z, time: obs.time, kind: h.kind });
    while (noise.length && obs.time - noise[0].time > 4) noise.shift();
    const known = Object.entries(mem).filter(([, m]) => obs.time - m.time < 5).map(([id, m]) => ({ id: +id, ...m }));
    const aliveMine = obs.me.filter(u => u.alive);
    const lanesAlive = aliveMine.length;
    const out = [];
    // 经典竞技：指挥层给每人一条指令（去哪、看哪、下包 / 拆包），交火还是下面的枪法
    const BR = obs.mode === 'bomb' ? (brain ??= createBrain(start, opts)).update(obs, known.slice()) : null;

    obs.me.forEach((u, idx) => {
      if (!u.alive) return;
      const w = W[u.gun];
      const st = unitState[u.id] ??= { lane: ['north', 'mid', 'south', 'north', 'south'][idx] || 'mid', step: 1, strafeT: 0, strafeDir: idx % 2 ? 1 : -1, burst: 0, wait: 0 };
      // 少人时并路：剩两个人以下都走中路附近
      if (lanesAlive === 1 && obs.time > 25) st.lane = 'mid';
      const route = LANES[st.lane].map(flip);
      const a = { id: u.id };

      // —— 选目标：准星附近、近的优先 ——
      let tgt = null, best = 1e9;
      for (const e of obs.enemies) {
        const d = Math.hypot(e.x - u.x, e.z - u.z);
        const off = Math.abs(ang(Math.atan2(e.z - u.z, e.x - u.x), u.yaw));
        // 自己看不见的（队友报点、隔着墙）排在后面
        const eh = (h) => h * (1 - 0.3 * (e.crouch || 0)) + (e.y || 0);   // 对方蹲着躲在矮掩体后，按真实高度判断看不看得见
        const score = off * 9 + d * 0.15 + (clearLine(u.x, u.eye ?? R.eye, u.z, e.x, eh(1.3), e.z) || clearLine(u.x, u.eye ?? R.eye, u.z, e.x, eh(HB.head.y), e.z) ? 0 : 40);
        if (score < best) { best = score; tgt = e; }
      }

      const D = BR?.dir[u.id];
      // 包快下好 / 拆包赌一把：看见人也不松手
      if (tgt && D && ((D.plant && obs.bomb.plant_progress > 0.45) || (D.defuse && D.stick))) {
        if (D.plant) a.plant = true; else a.defuse = true;
        a.aim = [tgt.x, 1.4, tgt.z]; a.crouch = true; out.push(a); return;
      }
      if (tgt) {
        const d = Math.hypot(tgt.x - u.x, tgt.z - u.z);
        const tgtTall = (h) => h * (1 - 0.3 * (tgt.crouch || 0)) + (tgt.y || 0);   // 对方蹲着 / 跳着时瞄的高度
        // 海克斯·回归基本功：只有刀，看见人就直接冲脸，偶尔跳一下躲子弹
        if (u.knife_only) {
          a.aim = [tgt.x, tgtTall(1.2), tgt.z]; a.goto = [tgt.x, tgt.z]; a.knife_out = true;
          if (d < 1.6) a.knife = tgt.id;
          else if (d < 9 && u.speed > 3 && rnd() < 0.06) a.jump = true;
          out.push(a); return;
        }
        // —— 匕首：贴脸时没子弹、狙击枪、加特林没转起来，或者对方背对着自己，就直接捅 ——
        const away = Math.abs(ang(tgt.yaw, Math.atan2(tgt.z - u.z, tgt.x - u.x))) < 0.9;
        if (st.stabFor !== tgt.id) { st.stabFor = tgt.id; st.stabR = rnd(); }
        // 摸到背后捅：对方背对、近、自己血多，偷偷静步摸过去
        // 补刀：对方残血（一刀能死）又在 4 米内，冲上去用匕首收
        const finish = d < 4 && (hpMem[tgt.id] ?? 100) <= 55 && st.stabR < 0.6 && u.hp > 30;
        const sneak = (away && d < 9 && u.hp > 40 && st.stabR < 0.55 && u.gun !== 'minigun') || finish;
        if (d < 1.6 && (u.reloading > 0 || u.ammo === 0 || u.gun === 'sniper' || away || finish || (u.gun === 'minigun' && u.spin < 0.3) || st.stabR < 0.15)) {
          a.aim = [tgt.x, tgtTall(1.2), tgt.z]; a.knife = tgt.id;
          if (d > 0.9) a.move = [tgt.x - u.x, tgt.z - u.z];
          out.push(a); return;
        }
        if (sneak || (d < 5 && tgt.reloading && (u.reloading > 0 || u.ammo === 0))) {
          a.aim = [tgt.x, tgtTall(1.2), tgt.z]; a.goto = [tgt.x, tgt.z]; a.walk = sneak && !finish; a.knife_out = true;
          out.push(a); return;
        }
        // 瞄哪儿：像真人一样大多瞄胸口到脖子之间（准星放在「头线」附近），后坐力把子弹往上带，偶尔才直接点头
        // 每次换目标重新抽一次，所以同一个 bot 有时稳有时飘
        if (st.aimFor !== tgt.id) { st.aimFor = tgt.id; st.aimR = rnd(); }
        const part = u.gun === 'sniper' || u.gun === 'shotgun' ? 'body' : (d < 22 && st.aimR < (u.gun === 'deagle' || u.gun === 'pistol' ? 0.7 : 0.3) ? 'head' : 'body');
        const ty = tgtTall(u.gun === 'sniper' ? 1.2 : u.gun === 'shotgun' ? 1.15 : part === 'head' ? HB.head.y : d < 22 ? 1.3 + st.aimR * 0.14 : 1.2);
        const eye = u.eye ?? R.eye;
        // 压枪：按后坐力表把准星往下拉一点（压不完全）
        const rec = w.recoil[Math.min(u.spray, w.recoil.length - 1)];
        const comp = u.since_shot < w.recoilReset ? (u.gun === 'ar' ? 0.8 : 0.75) : 0;
        const yawT = Math.atan2(tgt.z - u.z, tgt.x - u.x) - rec[0] * comp;
        const pitchT = Math.atan2(ty - eye, d) - rec[1] * comp;
        a.aim = [u.x + Math.cos(yawT) * d, eye + Math.tan(pitchT) * d, u.z + Math.sin(yawT) * d];
        // 准星离目标多远（角度）
        const errYaw = Math.abs(ang(yawT, u.yaw)), errPitch = Math.abs(pitchT - u.pitch);
        const off = Math.hypot(errYaw, errPitch) + u.aim_err;
        const tol = Math.max(0.012, (part === 'head' ? 0.16 : 0.3) / Math.max(d, 1));
        // 步枪扫射中：扳机不松，边压边扫，左右没偏出人、上下只偏了压不住的那点后坐，就继续打，直到打满这一串或换弹（CS 的压枪扫射）
        const climb = rec[1] * (1 - comp) + 0.01;   // 这一串压不住的那点上飘，算在容差里
        const spraying = u.gun === 'ar' && st.burst > 0 && u.since_shot < w.recoilReset && errYaw < Math.max(tol * 3, 0.06) && errPitch < Math.max(tol * 2, 0.03) + climb;
        // 扫射转移：刚打死一个、旁边还有人（准星 20° 以内），扳机不松，一路扫过去
        const transfer = u.gun === 'ar' && st.burst > 0 && st.sprayTgt != null && st.sprayTgt !== tgt.id && u.since_shot < 0.45 && errYaw < 0.35 && errPitch < 0.06;
        // 远距离点射 / 中距离短连发 / 近距离扫射
        const burstMax = u.gun === 'minigun' ? 60 : u.gun === 'deagle' ? (d > 18 ? 1 : 2) : u.gun === 'pistol' ? (d > 16 ? 2 : d > 8 ? 4 : 10) : d > 18 ? S.burstFar : d > 9 ? (u.gun === 'ar' ? 10 : 6) : 30;
        // 远处对枪：步枪 / 狙 / 加特林有一半人会蹲下来打（CS 的蹲扫）
        if (st.crouchFor !== tgt.id) { st.crouchFor = tgt.id; st.crouchR = rnd(); }
        const crouchFight = d > 10 && st.crouchR < 0.55 && ['ar', 'sniper', 'minigun'].includes(u.gun);
        const lowHp = u.hp < 35 && obs.enemies.length >= 1 && d > 6;

        if (u.reloading > 0 || u.ammo === 0) {
          // 换弹中：退到掩体
          const c = coverNear(u, [tgt.x, tgt.z]);
          if (c) a.goto = [c.x, c.z];
        } else if (lowHp && u.gun !== 'shotgun' && st.retreat !== false) {
          const c = coverNear(u, [tgt.x, tgt.z]);
          if (c && dist(u, [c.x, c.z]) > 0.6) a.goto = [c.x, c.z];
          if (off < tol * 1.5 && u.speed < 1.2) a.fire = true;
        } else if (u.gun === 'shotgun') {
          // 霰弹：远了不硬冲——退到掩体后蹲拐角，等人过来；近了（≤9 米）贴脸边冲边打
          if (d > 9) {
            const c = coverNear(u, [tgt.x, tgt.z]);
            if (c && dist(u, [c.x, c.z]) > 0.6) a.goto = [c.x, c.z];
            else if (!c) a.goto = [tgt.x, tgt.z];
            a.walk = !!c;
            st.ambushT = 4;
          } else {
            if (d > 3.5) a.goto = [tgt.x, tgt.z];
            else { a.move = [-(tgt.z - u.z) * st.strafeDir, (tgt.x - u.x) * st.strafeDir]; a.walk = true; }
          }
          if (d < 12 && off < Math.max(tol * 2, 0.05) && u.fire_cd <= 0) a.fire = true;
        } else if (u.gun === 'minigun') {
          // 加特林：停下就扫，边转边压；走着也能打（只是散）
          if (u.speed > 2.2) a.move = [-u.vx, -u.vz];
          if (off < Math.max(tol * 2.5, 0.04) || (u.spin < 0.55 && off < 0.4)) a.fire = true;
          if (crouchFight && u.speed < 1) a.crouch = true;
        } else if (u.gun === 'smg' && d < 14) {
          // 冲锋枪：近了不急停，左右横跳着扫；子弹打光就换弹
          st.strafeT -= R.tick;
          if (st.strafeT <= 0) { st.strafeT = 0.35 + rnd() * 0.3; st.strafeDir *= -1; }
          const sx = -(tgt.z - u.z) / d * st.strafeDir, sz = (tgt.x - u.x) / d * st.strafeDir;
          a.move = d > 6 ? [sx + (tgt.x - u.x) / d * 0.8, sz + (tgt.z - u.z) / d * 0.8] : [sx, sz];
          if (d < 9) a.walk = true;           // 近了慢慢横移，不然自己也瞄不住
          if (d > 5 && u.speed > 3 && rnd() < 0.03) a.jump = true;   // 偶尔跳一下躲子弹
          if (off < Math.max(tol * 1.6, 0.03)) a.fire = true;
        } else {
          // 步枪 / 狙：先急停再开枪；打完一轮侧移再出
          if (st.strafeT > 0) {
            st.strafeT -= R.tick;
            const sx = -Math.sin(u.yaw) * st.strafeDir, sz = Math.cos(u.yaw) * st.strafeDir;
            a.move = [sx, sz];
            if (st.strafeT <= 0) st.strafeDir *= -1;
          } else {
            const stopped = u.speed < (u.gun === 'sniper' ? 0.2 : w.speed * 0.22);
            if (u.speed > 1.6) a.move = [-u.vx, -u.vz];          // 反向键急停（慢下来后松手，摩擦停稳；阈值 >1.52 才不会来回过冲）
            const ready = u.gun === 'sniper' ? stopped && u.fire_cd <= 0 && (u.steady >= 1 || d < 7) : stopped;
            if (crouchFight && stopped) a.crouch = true;
            // 等后坐力回正时不开枪（先判断等待，免得刚扣的这一枪被取消）；沙鹰只在能开枪的那一帧扣扳机，点射才数得准
            if (st.wait > 0) st.wait -= R.tick;
            else if (ready && (off < tol || spraying || transfer) && st.burst < burstMax && (u.gun !== 'deagle' || u.fire_cd <= 0)) { a.fire = true; st.burst++; st.sprayTgt = tgt.id; }
            if (st.burst >= burstMax) {
              st.burst = 0;
              if (u.gun !== 'deagle' && d > 9 && Math.abs(Math.sin(u.id * 7.3 + obs.time)) < S.aggro) st.strafeT = 0.28;
              else st.wait = w.recoilReset + 0.03;
            }
            if (u.gun === 'sniper' && u.fire_cd > 0.3 && d < 14) {
              // 狙开完一枪就挪位置
              const c = coverNear(u, [tgt.x, tgt.z]);
              if (c) a.goto = [c.x, c.z];
            }
          }
        }
        // 隔着墙不开枪（只有队友看得见时，转过去预瞄等他出来）
        if (a.fire && !clearLine(u.x, eye, u.z, tgt.x, tgtTall(1.3), tgt.z) && !clearLine(u.x, eye, u.z, tgt.x, tgtTall(HB.head.y), tgt.z)) a.fire = false;
        out.push(a);
        return;
      }

      // —— 没看见人 ——
      st.burst = 0;
      if (u.ammo < w.mag * 0.4 && u.reloading === 0) a.reload = true;
      if (D) { bombMove(u, a, D, st); out.push(a); return; }
      // 推进：开局先占点，之后按时间往前一格一格压
      const hunt = obs.enemies_alive <= 1 || obs.time > 40;
      const pushAt = S.push + jit + (st.step - 1) * S.pushStep * (hunt ? 0.5 : 1) - Math.max(0, 3 - lanesAlive) * 3 - (hunt ? 8 : 0);
      if (obs.time > pushAt && st.step < route.length - 1) {
        const p = route[st.step];
        if (dist(u, p) < 1.5) st.step++;
      } else if (st.step === 1 && dist(u, route[1]) < 1.2 && obs.time > S.push) st.step = 2;
      let goal = route[Math.min(st.step, route.length - 1)];
      // 有最近的情报：往最后看见的位置摸（狙不去，原地架）
      const lastSeen = known.sort((p, q) => q.time - p.time)[0];
      const heardNear = noise.filter(n => n.kind === 'step' && dist(u, [n.x, n.z]) < 16).sort((p, q) => q.time - p.time)[0];
      if (lastSeen && obs.time - lastSeen.time < 3 && u.gun !== 'sniper' && S.aggro > 0.5) goal = [lastSeen.x, lastSeen.z];
      if (obs.enemies_alive === 1 && lastSeen) goal = [lastSeen.x, lastSeen.z];
      if (obs.time_left < 18 && lastSeen) goal = [lastSeen.x, lastSeen.z];
      // 听到的枪声 / 脚步：没看见人时往声音那边摸（狙除外）
      const heardAny = noise.filter(n => obs.time - n.time < 3 && dist(u, [n.x, n.z]) < 26).sort((p, q) => q.time - p.time)[0];
      if (!lastSeen && heardAny && u.gun !== 'sniper' && (hunt || S.aggro > 0.5)) goal = [heardAny.x, heardAny.z];
      // 走到路线尽头还没人：在对面半场的几个点之间轮流搜
      if (!lastSeen && (st.search != null || (st.step >= route.length - 1 && dist(u, route[route.length - 1]) < 2))) {
        st.search ??= idx * 2;
        const spots = TAC.search.map(flip);
        if (dist(u, spots[st.search % spots.length]) < 1.5) st.search++;
        goal = spots[st.search % spots.length];
      }
      // 霰弹：前 40 秒蹲拐角，静步不出声，等人送上门
      let ambush = false;
      if (u.gun === 'shotgun' && !hunt && !(lastSeen && obs.time - lastSeen.time < 2 && dist(u, [lastSeen.x, lastSeen.z]) < 11)) { goal = flip(AMBUSH[st.lane] || AMBUSH.south); ambush = true; }
      const atGoal = dist(u, goal) < 0.8;
      if (!atGoal) a.goto = goal;
      // 靠近敌人（听到 / 看到过）就静步
      const threat = lastSeen ? [lastSeen.x, lastSeen.z] : heardNear ? [heardNear.x, heardNear.z] : null;
      if (threat && dist(u, threat) < S.walkNear) a.walk = true;
      if (ambush && dist(u, goal) < 6) a.walk = true;
      // 预瞄：有情报就瞄情报方向；否则瞄路线前方（头的高度）
      let look = threat;
      if (!look) {
        const nxt = route[Math.min(st.step + 1, route.length - 1)];
        look = atGoal ? nxt : goal;
        if (dist(u, look) < 3) look = route[route.length - 1];
      }
      if (ambush && atGoal && !threat) look = route[Math.min(route.length - 1, st.step + 2)];
      a.aim = [look[0], HB.head.y, look[1]];
      // 伏击：蹲在矮掩体后面（或霰弹的拐角）等人，不出声
      const lowCover = BOXES.some(b => b.h >= 0.9 && b.h <= 1.7 && Math.abs(u.x - b.x) < b.w / 2 + 1.1 && Math.abs(u.z - b.z) < b.d / 2 + 1.1);
      if (atGoal && (ambush || lowCover) && u.reloading === 0) a.crouch = true;
      // 手雷：刚看见 / 听见人躲在 7～21 米外，队友不在附近，就扔一颗过去（每回合一颗）
      const nadeAt = lastSeen && obs.time - lastSeen.time < 2.5 ? [lastSeen.x, lastSeen.z] : heardNear && hunt ? [heardNear.x, heardNear.z] : null;
      if (u.nades > 0 && nadeAt && obs.time > 6 && u.reloading === 0) {
        const dn = dist(u, nadeAt);
        const mateNear = aliveMine.some(m => m.id !== u.id && Math.hypot(m.x - nadeAt[0], m.z - nadeAt[1]) < 5);
        st.nadeR ??= rnd();
        if (dn > 7 && dn < 21 && !mateNear && st.nadeR < 0.5) { a.throw = nadeAt; a.aim = [nadeAt[0], (u.eye ?? R.eye) + dn * 0.35, nadeAt[1]]; delete a.crouch; }
      }
      // 加特林：知道人在附近就先把枪管转起来
      if (u.gun === 'minigun' && lastSeen && obs.time - lastSeen.time < 1.5 && dist(u, [lastSeen.x, lastSeen.z]) < 20 && u.spin < 0.5 && !a.throw) a.fire = true;
      // 开局跑图：切刀跑（快 15%），知道附近有人就切回枪
      if (obs.time < 12 && !threat && !lastSeen && !a.throw && !a.fire && u.gun !== 'sniper' && a.goto && !a.walk) a.knife_out = true;
      // 跑图时偶尔跳一下（不在静步 / 伏击时）
      if (a.goto && !a.walk && !ambush && u.speed > 3 && obs.time > 3 && rnd() < 0.008) a.jump = true;
      out.push(a);
    });
    return BR?.call ? { units: out, call: BR.call } : { units: out };

    function bombMove(u, a, D, st) {
      const L3 = (p) => p.length === 3 ? p : [p[0], HB.head.y, p[1]];
      if (D.plant || D.defuse) { if (D.plant) a.plant = true; else a.defuse = true; a.crouch = true; a.aim = L3(D.look || [u.x + 1, u.z]); delete a.reload; return; }
      const lastSeen = known.filter(k => obs.time - k.time < 3).sort((p, q) => q.time - p.time)[0];
      let goal = D.goal;
      if (D.free && lastSeen && u.gun !== 'sniper') goal = [lastSeen.x, lastSeen.z];
      if (goal && dist(u, goal) > 0.6) a.goto = goal;
      if (D.walk) a.walk = true;
      if (D.crouch && !a.goto && u.reloading === 0) a.crouch = true;
      const threat = lastSeen && dist(u, [lastSeen.x, lastSeen.z]) < 30 ? [lastSeen.x, lastSeen.z] : null;
      a.aim = threat ? L3(threat) : D.look ? L3(D.look) : goal ? L3(goal) : [u.x + Math.cos(u.yaw), HB.head.y, u.z + Math.sin(u.yaw)];
      if (threat && dist(u, threat) < S.walkNear && !D.rush) a.walk = true;
      // 手雷：假打的人往点里扔；看到人躲在 7～21 米外也扔
      const nadeAt = D.nade || (lastSeen && obs.time - lastSeen.time < 2.5 ? [lastSeen.x, lastSeen.z] : null);
      if (u.nades > 0 && nadeAt && obs.time > 5 && u.reloading === 0) {
        const dn = dist(u, nadeAt);
        st.nadeR ??= rnd();
        if (dn > 7 && dn < 21 && (D.nade || st.nadeR < 0.5) && !obs.me.some(m => m.alive && m.id !== u.id && Math.hypot(m.x - nadeAt[0], m.z - nadeAt[1]) < 5)) { a.throw = nadeAt; a.aim = [nadeAt[0], (u.eye ?? R.eye) + dn * 0.35, nadeAt[1]]; delete a.crouch; }
      }
      if (u.gun === 'minigun' && threat && u.spin < 0.5 && !a.throw) a.fire = true;
      if (obs.time < 14 && !threat && !a.throw && u.gun !== 'sniper' && a.goto && !a.walk) a.knife_out = true;
    }
  };

  function coverNear(u, threat) {
    let best = null, bd = 1e9;
    for (const c of COVER) {
      const d = Math.hypot(c.x - u.x, c.z - u.z);
      if (d > 9 || c.h < 1.4) continue;
      if (!hiddenFrom(c, threat)) continue;
      // 不往敌人那边跑
      const toward = (c.x - u.x) * (threat[0] - u.x) + (c.z - u.z) * (threat[1] - u.z);
      const score = d + (toward > 0 ? 4 : 0);
      if (score < bd) { bd = score; best = c; }
    }
    return best;
  }
}
