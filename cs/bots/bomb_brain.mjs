// 经典竞技（爆破）指挥层：每回合定战术（T：rush / 爆弹 / 控图转点 / 假打；CT：站位 / 堆点 / 前压），
// 局内按信息调整（转点、回防、捡包、守包、回防拆包、保枪），每条决定都喊成一句「口令」（call 事件，进回放）。
// 只用观测里的信息。坐标是绝对坐标：爆破模式 T 永远从西边出生。
// 外部指挥（真实 AI 当 IGL）：opts.plan(round, role, info) 返回 { plan, text } 就用它的战术，不返回就按规则选。
import { TAC, isFree } from '../engine/map.mjs';

const T_PLANS = ['rushA', 'rushB', 'execA', 'execB', 'default', 'fakeA', 'fakeB'];
const CT_SETUPS = ['std', 'stackA', 'stackB', 'aggroMid'];
export const PLAN_NAME = {
  rushA: 'A 点 rush', rushB: 'B 点 rush', execA: 'A 点爆弹', execB: 'B 点爆弹', default: '控图再转点', fakeA: '假打 A 真打 B', fakeB: '假打 B 真打 A', eco: '经济局抱团',
  std: '标准 2-1-2', stackA: '堆 A（4 人看 A）', stackB: '堆 B（4 人看 B）', aggroMid: '前压中路抢先手',
};
const other = (s) => s === 'A' ? 'B' : 'A';

export function createBrain(start, opts = {}) {
  const B = TAC.bomb, names = {};
  for (const u of start.my_units) names[u.id] = start.chars[u.char]?.name || u.char;
  const nm = (ids) => ids.map(i => names[i]).join('、');
  const hist = { tSite: [], ctSeen: { A: 0, B: 0 }, lost: { A: 0, B: 0 }, won: { A: 0, B: 0 } };
  let S = null, rnd = Math.random;
  const mkRng = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const d2 = (u, p) => Math.hypot(u.x - p[0], u.z - p[1]);
  const freeNear = (p) => { for (let r = 0; r < 3; r += 0.25) for (let k = 0; k < 12; k++) { const x = p[0] + Math.cos(k * 0.52) * r, z = p[1] + Math.sin(k * 0.52) * r; if (isFree(x, z)) return [x, z]; } return p; };
  const plantSpot = { A: freeNear([B.sites.A.x, B.sites.A.z]), B: freeNear([B.sites.B.x, B.sites.B.z]) };
  const siteOf = (x, z) => (z > 0 ? 'A' : 'B');
  const nearSite = (p, s) => p.x < 25 && (Math.hypot(p.x - B.sites[s].x, p.z - B.sites[s].z) < 12 || (p.x > 4 && p.x < 18 && siteOf(p.x, p.z) === s && Math.abs(p.z) > 7));
  // 跟路线：path 一串路点，i 当前目标，stop 不越过的下标（集合点）
  const follow = (u, r) => {
    while (r.i < r.path.length - 1 && (r.stop == null || r.i < r.stop) && d2(u, r.path[r.i]) < 1.6) r.i++;
    return r.path[r.i];
  };
  const pathFrom = (key, u) => { const p = B.routes[key]; let bi = 0, bd = 1e9; p.forEach((q, i) => { const d = d2(u, q); if (d < bd) { bd = d; bi = i; } }); return p.slice(Math.min(bi + (bd < 2 ? 1 : 0), p.length - 1)); };
  const say = (text, kind = 'adjust', extra = {}) => { S.calls.push({ plan: S.plan, text, kind, src: kind === 'plan' ? S.src : 'rule', ...extra }); };

  function newRound(obs) {
    rnd = mkRng((obs.round || 1) * 104729 + (obs.role === 'T' ? 3 : 7) + (opts.seed || 0) * 7919 + (obs.bomb.carrier ?? 0) * 31 + obs.me.reduce((a, u) => a + u.gun.length * (u.id + 1), 0));
    const ids = obs.me.filter(u => u.alive).map(u => u.id);
    S = { role: obs.role, phase: 'setup', roles: {}, calls: [], seen: {}, spotT: {}, flags: {}, src: 'rule' };
    // 经济局：一半以上拿手枪（不是手枪局）
    const pistols = obs.me.filter(u => u.gun === 'pistol' || u.gun === 'deagle').length;
    const eco = pistols >= 3 && obs.round !== 1 && obs.round !== (start.rules.half || 4) + 1;
    const ext = opts.plan?.(obs.round, obs.role, { eco, hist, me: obs.me.map(u => ({ id: u.id, name: names[u.id], gun: u.gun })) });
    if (obs.role === 'T') {
      let plan = ext && T_PLANS.includes(ext.plan) ? ext.plan : null;
      if (!plan) {
        if (eco) plan = rnd() < 0.5 ? 'rushA' : 'rushB';
        else {
          // 上回合哪个点被打穿了就继续打；在哪个点死得多就换一边
          const w = { rushA: 1, rushB: 1, execA: 2.2, execB: 2.2, default: 2, fakeA: 1.2, fakeB: 1.2 };
          for (const s of ['A', 'B']) { const k = hist.won[s] - hist.lost[s] * 0.8; w['exec' + s] *= Math.max(0.4, 1 + k * 0.5); w['rush' + s] *= Math.max(0.4, 1 + k * 0.3); w['fake' + other(s)] *= Math.max(0.4, 1 + k * 0.3); }
          let tot = Object.values(w).reduce((a, b) => a + b, 0), r = rnd() * tot;
          for (const [k, v] of Object.entries(w)) { r -= v; if (r <= 0) { plan = k; break; } }
          plan ||= 'default';
        }
      }
      S.plan = plan; S.src = ext?.plan === plan ? 'ai' : 'rule';
      setupT(obs, ids, plan, eco);
      say(ext?.text && S.src === 'ai' ? ext.text : S.text, 'plan', { ...(S.src === 'ai' && ext.think ? { think: ext.think } : {}), site: S.site, eco, arrows: ids.filter(i => S.roles[i]).map(i => [i, S.roles[i].key, S.roles[i].fake ? 1 : 0]) });
    } else {
      let setup = ext && CT_SETUPS.includes(ext.plan) ? ext.plan : null;
      if (!setup) {
        const w = { std: 3, stackA: 1 + hist.ctSeen.A * 0.4, stackB: 1 + hist.ctSeen.B * 0.4, aggroMid: 1.2 };
        let tot = Object.values(w).reduce((a, b) => a + b, 0), r = rnd() * tot;
        for (const [k, v] of Object.entries(w)) { r -= v; if (r <= 0) { setup = k; break; } }
        setup ||= 'std';
      }
      S.plan = setup; S.src = ext?.plan === setup ? 'ai' : 'rule';
      setupCT(obs, ids, setup);
      say(ext?.text && S.src === 'ai' ? ext.text : S.text, 'plan', { ...(S.src === 'ai' && ext.think ? { think: ext.think } : {}), arrows: ids.filter(i => S.roles[i]).map(i => [i, S.roles[i].spot, S.roles[i].peek ? 1 : 0]) });
    }
  }

  function setupT(obs, ids, plan, eco) {
    const carrier = obs.bomb.carrier;
    const order = [carrier, ...ids.filter(i => i !== carrier)];
    const site = plan.endsWith('A') ? (plan.startsWith('fake') ? 'B' : 'A') : plan.endsWith('B') ? (plan.startsWith('fake') ? 'A' : 'B') : null;
    S.site = site; S.goT = 0;
    const R = (id, key, stop) => { S.roles[id] = { key, path: B.routes[key].slice(), i: 0, stop }; };
    if (plan.startsWith('rush')) {
      order.forEach((id, k) => R(id, k < 3 ? site : 'mid' + site, null));
      S.phase = 'go'; S.goT = 0;
      S.text = eco ? `经济局，钱不够起枪，五个人抱团 rush ${site}，赌一把！` : `${site} 点 rush！${nm(order.slice(0, 3))} 走${B.routeName[site]}，${nm(order.slice(3))} 中路包过去，别停！`;
    } else if (plan.startsWith('exec')) {
      order.forEach((id, k) => R(id, k < 3 ? site : 'mid' + site, B.stage[k < 3 ? site : 'mid' + site]));
      S.execAt = 14 + rnd() * 10;
      S.text = `${site} 点爆弹：${nm(order.slice(0, 3))} 走${B.routeName[site]}，${nm(order.slice(3))} ${B.routeName['mid' + site]}，集合好一起进`;
    } else if (plan.startsWith('fake')) {
      const fs = other(site);
      // 两个人去假点弄出动静，带包的三个人去真点集合
      const real = order.slice(0, 3), fake = order.slice(3);
      real.forEach(id => R(id, site, B.stage[site]));
      fake.forEach(id => R(id, fs, null));
      fake.forEach(id => { S.roles[id].fake = true; });
      S.fakeSite = fs; S.execAt = 18 + rnd() * 6;
      S.text = `${nm(fake)} 去 ${fs} 点假打，枪响得越大越好；${nm(real)} 带包摸 ${site}，听到 ${fs} 那边响了就打 ${site}`;
    } else {
      // 控图：1 A、2 中、2 B，看信息再决定
      const keys = ['A', 'midA', 'midB', 'B', 'B'];
      order.forEach((id, k) => R(id, keys[k], keys[k] === 'midA' || keys[k] === 'midB' ? 4 : B.stage[keys[k]] - 1));
      S.execAt = 26 + rnd() * 10;
      S.text = `先控图：${names[order[0]]} 看 A，${nm(order.slice(1, 3))} 拿中路，${nm(order.slice(3))} 摸 B，有信息再转`;
    }
  }

  function setupCT(obs, ids, setup) {
    const spots = { std: ['A1', 'A2', 'M', 'B2', 'B1'], stackA: ['A1', 'A2', 'AM', 'M', 'B2'], stackB: ['B1', 'B2', 'BM', 'M', 'A2'], aggroMid: ['A2', 'M', 'M', 'B2', 'B1'] }[setup];
    // 狙击手去中路或点上最远的位置
    const sn = obs.me.find(u => u.alive && u.gun === 'sniper');
    const list = ids.slice();
    if (sn) { list.splice(list.indexOf(sn.id), 1); list.splice(spots.indexOf('M'), 0, sn.id); }
    list.forEach((id, k) => { const key = spots[k] || 'M'; S.roles[id] = { spot: key, home: key }; });
    if (setup === 'aggroMid') { const ms = list.filter((id, k) => spots[k] === 'M'); ms.forEach((id, k) => { S.roles[id].peek = k === 0 ? [5, 0.5] : [11, 0.2]; }); S.peekUntil = 13 + rnd() * 4; }
    const who = (k) => nm(list.filter((id, i) => spots[i][0] === k));
    S.text = { std: `标准站位：A 点 ${who('A')}，中路 ${who('M')}，B 点 ${who('B')}，看到人先报点`, stackA: `我赌他们打 A：四个人看 A，B 点就 ${who('B')} 一个人拖时间`, stackB: `我赌他们打 B：四个人看 B，A 点就 ${who('A')} 一个人拖时间`, aggroMid: `${who('M')} 开局前压中路抢先手，打一枪就退回来` }[setup];
  }

  // 每 tick：更新信息 → 局内调整 → 每人一条指令
  function update(obs, known) {
    for (const ev of obs.events) {
      if (ev.e === 'round_end' && S && S.role === 'T' && S.site) { if (ev.winner === start.team) hist.won[S.site]++; else hist.lost[S.site] += 0.5; }
      if (ev.e === 'plant' && obs.role === 'CT') hist.ctSeen[ev.site]++;
    }
    if (obs.new_round || !S) newRound(obs);
    const alive = obs.me.filter(u => u.alive), dir = {};
    const t = obs.time, b = obs.bomb;
    // 看见的敌人分到 A / B / 中
    const recent = known.filter(k => t - k.time < 4 && t > 6);
    const at = { A: recent.filter(k => nearSite(k, 'A')).length, B: recent.filter(k => nearSite(k, 'B')).length };
    if (S.role === 'T') tTick(obs, alive, dir, at, recent); else ctTick(obs, alive, dir, at, recent);
    const call = S.calls.shift();
    return { dir, call, state: S };
  }

  function tTick(obs, alive, dir, at, recent) {
    const t = obs.time, b = obs.bomb;
    if (b.state === 'planted') {
      if (S.phase !== 'post') {
        S.phase = 'post'; hist.tSite.push(b.site);
        const posts = B.post[b.site].slice(), taken = new Set();
        for (const u of alive) { let bi = -1, bd = 1e9; posts.forEach((p, i) => { if (!taken.has(i) && d2(u, p) < bd) { bd = d2(u, p); bi = i; } }); if (bi >= 0) { taken.add(bi); S.roles[u.id] = { post: posts[bi] }; } else S.roles[u.id] = { post: [b.x, b.z] }; }
        say(`包下了！${b.site} 点${alive.length >= 3 ? '散开架好' : '躲好'}，别往前送，让他们来拆`, 'plant');
      }
      // 听到拆包：全员压上
      if (b.defuser != null && alive.length && !S.flags.defHeard) { S.flags.defHeard = 1; say('他在拆包！冲出去打断他！', 'alert'); }
      // 快炸了、没人拆：撤出爆炸范围（顺着来时的路往回跑）
      if (b.defuser == null && b.left != null && b.left < 6.5) {
        if (!S.flags.flee) { S.flags.flee = 1; say('要炸了，都撤出来！', 'adjust'); }
        const rt = B.routes[b.site], esc = rt.slice().reverse().find(p => Math.hypot(p[0] - b.x, p[1] - b.z) > 16) || rt[0];
        for (const u of alive) dir[u.id] = { goal: esc, look: [b.x, 1.4, b.z] };
        return;
      }
      for (const u of alive) {
        const r = S.roles[u.id] || { post: [b.x, b.z] };
        if (b.defuser != null) dir[u.id] = { goal: [b.x, b.z], look: [b.x, 1.4, b.z], free: true };
        else dir[u.id] = { goal: r.post, look: B.retake[b.site], crouch: true, walk: d2(u, r.post) < 4 };
      }
      return;
    }
    // 包掉了：最近的人去捡
    if (b.state === 'dropped') {
      const g = alive.slice().sort((p, q) => d2(p, [b.x, b.z]) - d2(q, [b.x, b.z]))[0];
      if (g && S.picker !== g.id) { S.picker = g.id; say(`包掉了！${names[g.id]} 去捡`, 'drop'); }
    } else if (S.picker != null && b.carrier != null) { if (S.picker === b.carrier && S.flags.pickSaid !== b.carrier) { S.flags.pickSaid = b.carrier; } S.picker = null; }
    // 时间不够：硬上
    if (obs.time_left < 24 && !S.flags.late) {
      S.flags.late = 1; S.site ||= at.A <= at.B ? 'A' : 'B';
      for (const u of alive) { const r = S.roles[u.id]; if (r) { r.stop = null; if (r.fake || (r.key && r.key.slice(-1) !== S.site)) Object.assign(r, { key: 'mid' + S.site, path: pathFrom('mid' + S.site, u), i: 0, fake: false }); } }
      S.phase = 'go';
      say(`只剩 ${Math.round(obs.time_left)} 秒了！全体 ${S.site} 点，硬上！`, 'time');
    }
    // 控图转点：看到 CT 在哪个点多，就打另一个；没信息就到点了随便挑一边
    if (S.plan === 'default' && S.phase === 'setup') {
      const tot = at.A + at.B;
      if ((tot >= 2 && Math.abs(at.A - at.B) >= 1) || t > S.execAt) {
        S.site = at.A > at.B ? 'B' : at.B > at.A ? 'A' : (rnd() < 0.5 ? 'A' : 'B');
        retarget(alive, S.site);
        say(tot ? `${at.A > at.B ? 'A' : 'B'} 点看到 ${Math.max(at.A, at.B)} 个，全体转 ${S.site}！` : `没信息，赌 ${S.site}，全体压过去！`, 'collapse');
        S.phase = 'go';
      }
    }
    // 爆弹 / 假打：集合好了一起进
    if ((S.plan.startsWith('exec') || S.plan.startsWith('fake')) && S.phase === 'setup') {
      const grp = alive.filter(u => S.roles[u.id] && !S.roles[u.id].fake);
      const ready = grp.every(u => { const r = S.roles[u.id]; return r.stop == null || d2(u, r.path[r.stop]) < 2.2; });
      const fakeLoud = S.plan.startsWith('fake') && recent.some(k => nearSite(k, S.fakeSite));
      if ((ready && t > S.execAt) || t > S.execAt + 12 || (fakeLoud && ready && t > 16)) {
        for (const u of alive) { const r = S.roles[u.id]; if (r) r.stop = null; }
        S.phase = 'go'; S.goT = t;
        say(S.plan.startsWith('fake') ? `${S.fakeSite} 那边响了，CT 在转点——${S.site} 点，现在进！` : `人齐了，3、2、1，进 ${S.site}！`, 'go');
      }
    }
    // 打不进去：进攻途中死了两个、没换到人，转另一个点
    if (S.phase === 'go' && S.site && !S.flags.rotated && obs.time_left > 34) {
      S.lostSinceGo ??= 0; S.killsSinceGo ??= 0;
      for (const ev of obs.events) if (ev.e === 'kill') { if (obs.me.some(m => m.id === ev.id)) S.lostSinceGo++; else S.killsSinceGo++; }
      if (S.lostSinceGo >= 2 && S.killsSinceGo === 0 && alive.length >= 2) {
        S.flags.rotated = 1; hist.lost[S.site]++;
        const ns = other(S.site); S.site = ns; retarget(alive, ns);
        say(`${other(ns)} 点打不进去，活着的全体转 ${ns}！`, 'rotate');
      }
    }
    for (const u of alive) {
      const r = S.roles[u.id];
      if (b.state === 'dropped' && S.picker === u.id) { dir[u.id] = { goal: [b.x, b.z] }; continue; }
      if (!r) { dir[u.id] = { goal: plantSpot[S.site || 'A'], free: true }; continue; }
      const carrier = b.carrier === u.id;
      // 带包的人进了点：去下包点，到了就下
      if (carrier && S.site && S.phase === 'go' && Math.hypot(u.x - B.sites[S.site].x, u.z - B.sites[S.site].z) < B.sites[S.site].r + 4) {
        const ps = plantSpot[S.site];
        dir[u.id] = d2(u, ps) < 0.7 ? { goal: null, plant: true, look: B.retake[S.site] } : { goal: ps };
        continue;
      }
      // 进了点、没带包：去守包位，等包下
      if (!carrier && S.site && S.phase === 'go' && Math.hypot(u.x - B.sites[S.site].x, u.z - B.sites[S.site].z) < B.sites[S.site].r + 2) {
        const p = B.post[S.site][u.id % B.post[S.site].length];
        dir[u.id] = { goal: p, look: B.retake[S.site], walk: false };
        continue;
      }
      const g = follow(u, r);
      const staging = r.stop != null && r.i >= r.stop - 1;
      const look = r.path[Math.min(r.i + 1, r.path.length - 1)];
      dir[u.id] = { goal: g, look: staging ? r.path[Math.min(r.stop + 2, r.path.length - 1)] : look, walk: staging && d2(u, r.path[r.stop]) < 6, crouch: staging && d2(u, r.path[r.stop]) < 1.2, fake: r.fake, rush: S.plan.startsWith('rush') };
      // 假打的人到了位置就往点里扔雷、开枪弄动静
      if (r.fake && r.i >= r.path.length - 3) { dir[u.id].nade = [B.sites[S.fakeSite].x, B.sites[S.fakeSite].z]; dir[u.id].free = true; }
      if (!S.site && S.plan === 'default') dir[u.id].free = false;
      // 进点前往点里的 CT 常用位丢雷清点
      if (S.phase === 'go' && S.site && !r.fake) {
        const sp = B.ct[S.site + (u.id % 2 ? '1' : '2')].at, dn = d2(u, sp);
        if (dn > 8 && dn < 19) dir[u.id].nade = sp;
      }
    }
  }
  function retarget(alive, site) {
    for (const u of alive) {
      const r = S.roles[u.id]; if (!r) continue;
      const key = r.key === site ? site : 'mid' + site;
      Object.assign(r, { key, path: r.key === site ? r.path : pathFrom(key, u), i: r.key === site ? r.i : 0, stop: null, fake: false });
    }
  }

  function ctTick(obs, alive, dir, at, recent) {
    const t = obs.time, b = obs.bomb, P = B.ct;
    if (b.state === 'planted') {
      const s = b.site, need = (alive.some(u => obs.kits?.includes(u.id)) ? 5 : 10);
      if (S.phase !== 'retake') {
        S.phase = 'retake'; S.retakeGo = false;
        say(alive.length >= 2 ? `包下在 ${s} 了！先到 ${s} 点外面集合，人齐了一起回防` : `包下在 ${s}，就剩我了……`, 'plant');
      }
      const tAlive = obs.enemies_alive;
      const dist = (u) => d2(u, [b.x, b.z]);
      const closest = alive.slice().sort((p, q) => dist(p) - dist(q))[0];
      const eta = closest ? dist(closest) / 5.5 : 99;
      // 保枪：人少、时间不够
      const hopeless = tAlive >= 2 && (alive.length === 1 || alive.length <= tAlive - 2) && b.def_progress === 0;
      if (hopeless && S.flags.saveR == null) S.flags.saveR = rnd();
      if (!S.flags.save && alive.length >= 1 && ((hopeless && S.flags.saveR < 0.55) || b.left < eta + (closest && obs.kits?.includes(closest.id) ? 5 : 10) - 0.5) && b.defuser == null) {
        S.flags.save = 1; say(hopeless ? `${alive.length} 打 ${tAlive}，回防不了，保枪！` : tAlive ? '拆不掉了，保枪！' : '来不及了……', 'save');
      }
      if (S.flags.save) { for (const u of alive) dir[u.id] = { goal: [29, b.z > 0 ? -5 : 5], look: [b.x, 1.4, b.z], free: false }; return; }
      // 集合：在回防点等队友（时间够、对面人还多时）
      const rp = B.retake[s];
      const gathered = alive.every(u => d2(u, rp) < 5) || alive.length === 1 || tAlive === 0 || b.left < 22 || tAlive < alive.length - 1;
      if (!S.retakeGo && gathered) { S.retakeGo = true; if (alive.length > 1 && tAlive > 0) say(`人齐了，一起打进 ${s}！`, 'go'); }
      const clear = tAlive === 0 || !recent.some(k => t - k.time < 1.5 && Math.hypot(k.x - b.x, k.z - b.z) < 12);
      const gamble = b.left < need + 1.5;
      if (clear && !S.flags.defCall && closest && dist(closest) < 3) { S.flags.defCall = 1; say(tAlive === 0 ? `${names[closest.id]} 去拆，没人了` : gamble ? `只剩 ${Math.round(b.left)} 秒，${names[closest.id]} 赌一把直接拆！` : `${names[closest.id]} 拆包，其他人架枪！`, 'defuse'); }
      for (const u of alive) {
        if (!S.retakeGo) { dir[u.id] = { goal: rp, look: [b.x, 1.4, b.z], walk: d2(u, rp) < 5 }; continue; }
        if (u === closest && (clear || gamble)) dir[u.id] = dist(u) < 0.9 ? { goal: null, defuse: true, stick: gamble || b.def_progress > 0.55 || tAlive === 0, look: [b.x, 0.2, b.z] } : { goal: [b.x, b.z] };
        else dir[u.id] = { goal: u === closest ? [b.x, b.z] : B.post[s][u.id % 4], look: [b.x, 1.4, b.z], free: true };
      }
      return;
    }
    // 回防：某个点看到 ≥2 个 T，另一边除了一个人全部过去
    for (const s of ['A', 'B']) {
      if (at[s] >= 2 && S.rotTo !== s && t > 5) {
        S.rotTo = s;
        const mine = alive.filter(u => S.roles[u.id] && S.roles[u.id].home[0] === s);
        const away = alive.filter(u => S.roles[u.id] && S.roles[u.id].home[0] !== s);
        const anchor = away.filter(u => S.roles[u.id].home[0] === other(s)).sort((p, q) => d2(q, [B.sites[other(s)].x, B.sites[other(s)].z]) - d2(p, [B.sites[other(s)].x, B.sites[other(s)].z]))[0];
        const go = away.filter(u => u !== anchor);
        const slots = [s + 'M', s + '1', s + '2', s + 'M'];
        go.forEach((u, k) => { S.roles[u.id].spot = slots[k % slots.length]; S.roles[u.id].rot = true; });
        if (go.length) say(`${s} 点来了 ${at[s]} 个！${nm(go.map(u => u.id))} 回防 ${s}${anchor ? `，${names[anchor.id]} 一个人看 ${other(s)}` : ''}`, 'rotate');
      }
    }
    for (const u of alive) {
      const r = S.roles[u.id] || { spot: 'M' };
      const pk = r.peek && t < S.peekUntil;
      const sp = P[r.spot] || P.M;
      const goal = pk ? r.peek : sp.at;
      const there = d2(u, goal) < 0.9;
      dir[u.id] = { goal, look: pk ? [-10, 0] : sp.look, crouch: there && !pk, walk: !r.rot && d2(u, goal) < 5 };
    }
    if (S.peekUntil && t >= S.peekUntil && !S.flags.peekBack) { S.flags.peekBack = 1; say('中路拿到信息了，退回来', 'adjust'); }
  }

  return { update, names, get state() { return S; } };
}
