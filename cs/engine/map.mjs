// CS 模式地图（两张，同样 64×40 米）：tokyo「新东京·十字街口」（默认）/ dust「沙城」（明亮的沙漠小镇，经典三路比赛图）
// 换图：useMap('dust')（Sim 构造时按 config.map 自动调用）。BOXES / SPOTS / TAC 是同一个对象原地改，别的模块拿到的引用一直有效。
// 下面是 tokyo 的说明——「新东京·十字街口」：64×40 米，x 向东、z 向南，原点在场地中心，y 向上。
// 西半场手摆，东半场按中心点对称 (x,z)→(-x,-z) 生成，两边完全公平。
// 每个盒子有高度 h：子弹 / 视线是 3D 射线，矮掩体只挡下半身（站着露头、露胸）。
// vis 只给画面用：building 楼 / container 集装箱 / car 车 / truck 卡车 / crate 货箱 / barrier 水马 / sandbag 沙袋 / kiosk 售货亭 / pillar 柱子
export const W = 64, H = 40;
export const BOUNDS = { x0: -32, x1: 32, z0: -20, z1: 20 };

const HALF_TOKYO = [
  // —— 楼（分隔三条路，高 7 米）——
  { x: -23, z: 7.5, w: 6, d: 5, h: 7, vis: 'building' },      // 北隔断（-26..-20）
  { x: -9.5, z: 7.5, w: 9, d: 5, h: 7, vis: 'building' },     // 北隔断（-14..-5）
  { x: -22, z: -7.5, w: 8, d: 5, h: 7, vis: 'building' },     // 南隔断（-26..-18）
  { x: -7, z: -7.5, w: 6, d: 5, h: 7, vis: 'building' },      // 南隔断（-10..-4）
  // —— 出生区前的沙袋 ——
  { x: -24, z: 0, w: 2.6, d: 5, h: 3.2, vis: 'bus' },          // 出生区前的报废巴士：挡住两家出生点对视
  { x: -27.5, z: -12, w: 1, d: 2.6, h: 1.05, vis: 'sandbag' },
  { x: -27.5, z: 12.5, w: 1, d: 2.4, h: 1.05, vis: 'sandbag' },
  // —— 北路：集装箱堆场 ——
  { x: -17.5, z: 15, w: 6, d: 2.5, h: 2.6, vis: 'container' },
  { x: -10.5, z: 12.4, w: 2.5, d: 4.8, h: 2.6, vis: 'container' },
  { x: -6.2, z: 17.6, w: 1.4, d: 1.4, h: 1.1, vis: 'crate' },
  { x: -2.8, z: 15.2, w: 2.5, d: 5.2, h: 5.2, vis: 'container2' }, // 两层摞起来
  { x: -22.5, z: 18.3, w: 1.4, d: 1.4, h: 1.1, vis: 'crate' },
  // —— 中路：大街 ——
  { x: -17, z: -1.9, w: 4.2, d: 1.9, h: 1.5, vis: 'car' },
  { x: -11, z: 2.4, w: 3, d: 0.6, h: 1.0, vis: 'barrier' },
  { x: -6.2, z: -3.7, w: 3.2, d: 2.6, h: 2.4, vis: 'kiosk' },  // 贴着楼：中路南侧那条直线被截断
  { x: -2.2, z: 3.8, w: 1.2, d: 1.2, h: 1.1, vis: 'crate' },
  // —— 南路：商店街（窄、拐角多，霰弹的地盘）——
  { x: -20.5, z: -13.2, w: 2, d: 4, h: 3.2, vis: 'kiosk' },
  { x: -14.5, z: -16.8, w: 3, d: 1.2, h: 1.0, vis: 'crate' },
  { x: -9, z: -12.6, w: 1.6, d: 1.6, h: 4, vis: 'pillar' },
  { x: -4.5, z: -17.2, w: 2, d: 1, h: 1.1, vis: 'barrier' },
  { x: -3.4, z: -12.2, w: 1.2, d: 2.4, h: 2.6, vis: 'kiosk' },
];
// 正中间：一辆横着的卡车（自身中心对称）
const CENTER_TOKYO = [{ x: 0, z: 0, w: 6.2, d: 2.4, h: 3.0, vis: 'truck' }];

// ———— 沙城（dust）：原创布局。北路「长门」、中路「中门」、南路「拐巷」，中间一口井 ————
// vis：house 沙土房（高）/ wall 土墙 / door 木门框墙 / lowwall 矮墙 / crate 木箱 / crates 箱子堆 / barrel 油桶 / cart 推车 / well 井
const HALF_DUST = [
  // 三路之间的房子（高 6 米）；北隔断留一个 3 米的小门通中路，南隔断也留一个
  { x: -21.5, z: 7.5, w: 9, d: 3, h: 6, vis: 'house' },     // 北隔断 -26..-17
  { x: -8.5, z: 7.5, w: 11, d: 3, h: 6, vis: 'house' },     // 北隔断 -14..-3
  { x: -22.5, z: -7.5, w: 7, d: 3, h: 6, vis: 'house' },    // 南隔断 -26..-19
  { x: -10.25, z: -7.5, w: 10.5, d: 3, h: 6, vis: 'house' },// 南隔断 -15.5..-5
  // 出生区
  { x: -24, z: 0, w: 1, d: 5, h: 2.4, vis: 'wall' },        // 出生区前的土墙：挡住两家出生点对视
  { x: -27.5, z: -12, w: 1, d: 2.6, h: 1.05, vis: 'lowwall' },
  { x: -27.5, z: 12.5, w: 1, d: 2.4, h: 1.05, vis: 'lowwall' },
  // 中路：中门（两扇门框墙，中间 3.5 米口子）+ 推车 + 箱子
  { x: -11, z: 3.75, w: 1, d: 4.5, h: 4.2, vis: 'door' },
  { x: -11, z: -4, w: 1, d: 4, h: 4.2, vis: 'door' },
  { x: -17, z: 3.2, w: 3, d: 1.6, h: 1.4, vis: 'cart' },
  { x: -6, z: -3.2, w: 1.4, d: 1.4, h: 1.2, vis: 'crate' },
  { x: -4.6, z: 3.8, w: 1.6, d: 1.6, h: 2.3, vis: 'crates' },
  // 北路：长门（x=-7 一堵墙，中间 3 米门洞）
  { x: -7, z: 10.75, w: 1.2, d: 3.5, h: 5, vis: 'door' },
  { x: -7, z: 17.75, w: 1.2, d: 4.5, h: 5, vis: 'door' },
  { x: -9.6, z: 11, w: 1.4, d: 1.4, h: 1.2, vis: 'crate' },
  { x: -21.5, z: 14.5, w: 4, d: 0.9, h: 1.1, vis: 'lowwall' },
  { x: -15.5, z: 18.6, w: 1, d: 1, h: 1.25, vis: 'barrel' },
  { x: -14.3, z: 18.7, w: 1, d: 1, h: 1.25, vis: 'barrel' },
  { x: -2.6, z: 13.6, w: 2, d: 2, h: 2.4, vis: 'crates' },
  { x: -1.4, z: 18.4, w: 3, d: 0.8, h: 1.1, vis: 'lowwall' },
  // 南路：两栋小房子错开，走成 S 形拐巷
  { x: -19, z: -11.5, w: 4, d: 5, h: 5, vis: 'house' },     // 贴着南隔断，只能从南边绕
  { x: -11, z: -17, w: 4, d: 6, h: 5, vis: 'house' },       // 贴着南墙，只能从北边绕
  { x: -15, z: -16.6, w: 1.4, d: 1.4, h: 1.2, vis: 'crate' },
  { x: -6, z: -12.2, w: 1.2, d: 2.4, h: 1.1, vis: 'lowwall' },
  { x: -3.2, z: -17.2, w: 1, d: 1, h: 1.25, vis: 'barrel' },
];
const CENTER_DUST = [{ x: 0, z: 0, w: 2.6, d: 2.6, h: 1.1, vis: 'well' }];

const MAPS = {
  tokyo: {
    name: '新东京·十字街口', half: HALF_TOKYO, center: CENTER_TOKYO,
    spawn: [{ x: -29.5, z: -4 }, { x: -30, z: 0 }, { x: -29.5, z: 4 }, { x: -28, z: -7.5 }, { x: -28, z: 7.5 }],   // 后两个只在 5v5 用
    spots: {
      north_yard: [-14, 17.5], north_gap: [-17, 11.5], north_mid: [0, 11.8], north_conn: [-17, 8],
      mid_car: [-17, -3.8], mid_barrier: [-11, 3.4], mid_kiosk: [-8.3, -3.6], mid_truck: [-4.2, 1.2],
      south_kiosk: [-18.6, -13.5], south_crate: [-14.5, -18.2], south_pillar: [-9, -14.5], south_mid: [0, -11.6], south_conn: [-14, -7.5],
    },
    // 样例 bot 的路线（西边视角，东边点对称）
    lanes: {
      north: [[-24, 15], [-15, 17.8], [-8, 17], [-1, 11.8], [8, 17], [16, 13], [26, 15]],
      mid: [[-24, 0.5], [-19.5, 1.2], [-13.5, 0.2], [-7.5, 1.2], [-3.6, 2.6], [5, -1.6], [12, 0.5], [26, 0]],
      south: [[-24, -15], [-17.5, -16], [-11.5, -16], [-6.5, -15], [0, -11.8], [8, -15], [14, -16], [26, -15]],
    },
    ambush: { north: [-10, 15], mid: [-15, 5.5], south: [-12, -13.5] },
    search: [[24, 12], [27, -10], [13, -14], [12, 4], [18, 16], [22, -4]],
  },
  dust: {
    name: '沙城', half: HALF_DUST, center: CENTER_DUST,
    spawn: [{ x: -29.5, z: -4 }, { x: -30, z: 0 }, { x: -29.5, z: 4 }, { x: -28, z: -7.5 }, { x: -28, z: 7.5 }],   // 后两个只在 5v5 用
    spots: {
      long_doors: [-7, 14], long_yard: [-15, 16], mid_doors: [-11, 0], mid_cart: [-17, 1.5], well: [-2.5, -1.5],
      alley_a: [-19, -16.5], alley_b: [-11, -11.5], north_conn: [-15.5, 7.5], south_conn: [-17.2, -7.5],
    },
    lanes: {
      north: [[-24, 16.5], [-15, 16.2], [-9, 14], [-4, 15.8], [3, 11.5], [11, 11.5], [15, 14.5], [19, 16.8], [26, 15]],
      mid: [[-23, 4.2], [-19, 0.5], [-13, -0.2], [-8, 0], [-2.6, -2.2], [5, 1], [12.5, 0.3], [19, 0.5], [26, 3.5]],
      south: [[-24, -15.5], [-18.5, -17], [-15.5, -13.5], [-11, -11.5], [-5, -14.5], [0, -13.5], [6, -14], [13, -16], [26, -15]],
    },
    ambush: { north: [-8.4, 17], mid: [-12.2, 3.2], south: [-14.2, -14.5] },
    search: [[24, 12], [27, -10], [14, -14], [13, 4.2], [18, 17], [22, -4]],
    // —— 经典竞技（爆破）：T 永远从西边出生，两个包点都在东半场；坐标都是实际坐标（不对称翻转）——
    // A 点：东北角，从「A 小道」（北路尽头的 S 形窄巷）或「A 连接」（中路北侧门洞）进；B 点：东南角，从「B 长门」或「B 连接」进
    bomb: {
      sites: { A: { x: 21.5, z: 16.5, r: 3.6, name: 'A 点' }, B: { x: 21.5, z: -17, r: 3.6, name: 'B 点' } },
      // T 的路线（从出生点出发的途经点）
      routes: {
        A: [[-24, 16.5], [-15, 16.2], [-9, 14], [-4, 15.8], [2, 11.5], [4, 8.3], [11, 11.5], [15, 14.5], [20, 16.5]],
        B: [[-24, -15.5], [-18.5, -17], [-15.5, -13.5], [-11, -11.5], [-5, -14.5], [0, -12.5], [5, -10], [7, -14], [13, -16], [20, -17]],
        midA: [[-23, 4.2], [-19, 0.5], [-13, -0.2], [-8, 0], [-2.6, -2.2], [5, 0.5], [11, 0.2], [14, 0.5], [17.2, 7.5], [16.2, 11], [20, 15.5]],
        midB: [[-23, -4.2], [-19, -0.5], [-13, 0.2], [-8, 0], [-2.6, -2.2], [5, 0.5], [11, 0.2], [14, -1], [15.5, -7.5], [16, -11], [20, -16.5]],
      },
      // 每条路线「集合等队友」的点（离包点还有一段、对面 CT 默认站位看不见），路线下标
      stage: { A: 4, B: 6, midA: 6, midB: 6 },
      // CT 默认站位：位置 + 预瞄方向
      ct: {
        A1: { at: [24.5, 18.5], look: [15, 14.5], name: 'A 点包后' }, A2: { at: [16.2, 12.5], look: [5, 12], name: 'A 小道口' },
        M: { at: [14, 3.5], look: [0, 0], name: '中门后' },
        B1: { at: [23, -18.5], look: [7, -14], name: 'B 点包后' }, B2: { at: [15, -17.5], look: [7, -14], name: 'B 长门' },
        AM: { at: [17.2, 9.5], look: [14, 0.5], name: 'A 连接' }, BM: { at: [15.5, -9.5], look: [14, 0.5], name: 'B 连接' },
      },
      retake: { A: [28.5, 9], B: [28.5, -9] },
      // 下包后 T 的守包点（藏好，等 CT 来拆）
      post: { A: [[16.2, 11], [13.5, 15], [24, 19.2], [20, 18.8]], B: [[18, -17.8], [13.5, -16], [23, -13.2], [19, -19.2]] },
      // 路线中文名（播报用）
      routeName: { A: 'A 小道', B: 'B 长门', midA: '中路转 A 连接', midB: '中路转 B 连接' },
    },
  },
};

export const BOXES = [];
const SPAWN_W = [];
export const SPOTS = {};
export const TAC = { lanes: null, ambush: null, search: null, bomb: null };   // tactic.mjs 读这里
export let MAP_NAME = 'tokyo';
export const MAP_LIST = Object.fromEntries(Object.entries(MAPS).map(([k, m]) => [k, m.name]));

export const spawnFor = (side, i) => side === 0 ? { ...SPAWN_W[i] } : { x: -SPAWN_W[i].x, z: -SPAWN_W[i].z };

// —— 3D 射线 ——
// 射线 o + d·t（d 不必单位化），t∈[0,tmax]，与盒子（y 0..h）相交：返回进入 t 或 -1
export function rayBox(ox, oy, oz, dx, dy, dz, b, tmax) {
  let t0 = 0, t1 = tmax;
  const lo = [b.x - b.w / 2, 0, b.z - b.d / 2], hi = [b.x + b.w / 2, b.h, b.z + b.d / 2], o = [ox, oy, oz], d = [dx, dy, dz];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(d[k]) < 1e-12) { if (o[k] < lo[k] || o[k] > hi[k]) return -1; continue; }
    let a = (lo[k] - o[k]) / d[k], c = (hi[k] - o[k]) / d[k];
    if (a > c) { const s = a; a = c; c = s; }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return -1;
  }
  return t0;
}
// 第一个挡住的东西：返回 { t, box } 或 null；地面（y=0）也算
export function rayWorld(ox, oy, oz, dx, dy, dz, tmax) {
  let best = tmax, hit = null;
  for (const b of BOXES) {
    const t = rayBox(ox, oy, oz, dx, dy, dz, b, best);
    if (t >= 0 && t < best) { best = t; hit = b; }
  }
  if (dy < -1e-9) { const tg = -oy / dy; if (tg >= 0 && tg < best) { best = tg; hit = 'ground'; } }
  // 场地边缘的楼墙（高 12 米）
  const B = BOUNDS;
  for (const [k, v] of [[0, B.x0], [0, B.x1], [2, B.z0], [2, B.z1]]) {
    const dk = k === 0 ? dx : dz, ok = k === 0 ? ox : oz;
    if (Math.abs(dk) < 1e-12) continue;
    const t = (v - ok) / dk;
    if (t > 0 && t < best && oy + dy * t < 12) { best = t; hit = 'wall'; }
  }
  return hit ? { t: best, box: hit } : null;
}
export function clearLine(ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  for (const b of BOXES) if (rayBox(ax, ay, az, dx, dy, dz, b, 1) >= 0) return false;
  return true;
}

// —— 碰撞（所有盒子都挡人，没有翻越）——
export function pushOut(u, r) {
  for (const b of BOXES) {
    const cx = Math.max(b.x - b.w / 2, Math.min(u.x, b.x + b.w / 2));
    const cz = Math.max(b.z - b.d / 2, Math.min(u.z, b.z + b.d / 2));
    const dx = u.x - cx, dz = u.z - cz, d = Math.hypot(dx, dz);
    if (d < r) {
      if (d < 1e-6) {
        const opts = [[b.x - b.w / 2 - r - u.x, 0], [b.x + b.w / 2 + r - u.x, 0], [0, b.z - b.d / 2 - r - u.z], [0, b.z + b.d / 2 + r - u.z]]
          .sort((a, c) => Math.abs(a[0] + a[1]) - Math.abs(c[0] + c[1]));
        u.x += opts[0][0]; u.z += opts[0][1];
      } else { u.x = cx + dx / d * r; u.z = cz + dz / d * r; }
    }
  }
  u.x = Math.max(BOUNDS.x0 + r, Math.min(BOUNDS.x1 - r, u.x));
  u.z = Math.max(BOUNDS.z0 + r, Math.min(BOUNDS.z1 - r, u.z));
}

// —— 寻路：0.5 米格子 A* ——
const CELL = 0.5, GW = W / CELL, GH = H / CELL;
const BLOCK = new Uint8Array(GW * GH);
function buildGrid() {
  const pad = 0.42;
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const x = BOUNDS.x0 + (i + 0.5) * CELL, z = BOUNDS.z0 + (j + 0.5) * CELL;
    let b = x < BOUNDS.x0 + pad || x > BOUNDS.x1 - pad || z < BOUNDS.z0 + pad || z > BOUNDS.z1 - pad;
    for (const o of BOXES) if (Math.abs(x - o.x) < o.w / 2 + pad && Math.abs(z - o.z) < o.d / 2 + pad) b = true;
    BLOCK[j * GW + i] = b ? 1 : 0;
  }
}
// 换图：原地改 BOXES / SPAWN_W / SPOTS / TAC，重建寻路格子
export function useMap(name = 'tokyo') {
  if (!MAPS[name]) name = 'tokyo';
  if (name === MAP_NAME && BOXES.length) return MAP_NAME;
  const M = MAPS[name];
  BOXES.length = 0;
  for (const b of M.half) { BOXES.push({ ...b, side: 0 }); BOXES.push({ ...b, x: -b.x, z: -b.z, side: 1 }); }
  for (const b of M.center) BOXES.push({ ...b, side: -1 });
  BOXES.forEach((b, i) => { b.id = i; });
  SPAWN_W.length = 0; SPAWN_W.push(...M.spawn.map(p => ({ ...p })));
  for (const k of Object.keys(SPOTS)) delete SPOTS[k];
  Object.assign(SPOTS, M.spots);
  TAC.lanes = M.lanes; TAC.ambush = M.ambush; TAC.search = M.search; TAC.bomb = M.bomb || null;
  MAP_NAME = name;
  buildGrid();
  return name;
}
export function walkable(x0, z0, x1, z1, pad = 0.4) {
  const dx = x1 - x0, dz = z1 - z0;
  for (const b of BOXES) {
    const e = { x: b.x, z: b.z, w: b.w + pad * 2, d: b.d + pad * 2, h: 99 };
    if (rayBox(x0, 1, z0, dx, 0, dz, e, 1) >= 0) return false;
  }
  return true;
}
const cellOf = (x, z) => [Math.max(0, Math.min(GW - 1, Math.floor((x - BOUNDS.x0) / CELL))), Math.max(0, Math.min(GH - 1, Math.floor((z - BOUNDS.z0) / CELL)))];
function nearestFree(i, j) {
  if (!BLOCK[j * GW + i]) return [i, j];
  for (let r = 1; r < 16; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
    const a = i + di, b = j + dj;
    if (a >= 0 && b >= 0 && a < GW && b < GH && !BLOCK[b * GW + a]) return [a, b];
  }
  return [i, j];
}
const G = new Float32Array(GW * GH), FROM = new Int32Array(GW * GH), STAMP = new Uint32Array(GW * GH), CLOSED = new Uint32Array(GW * GH);
let stamp = 0;
export function findPath(x0, z0, x1, z1) {
  if (walkable(x0, z0, x1, z1)) return [[x1, z1]];
  stamp++;
  const [si, sj] = nearestFree(...cellOf(x0, z0)), [ti, tj] = nearestFree(...cellOf(x1, z1));
  const s = sj * GW + si, goal = tj * GW + ti;
  const heap = [];
  const push = (f, n) => { heap.push([f, n]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const l = 2 * k + 1, r = l + 1; let m = k; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
  const h = (n) => { const dx = Math.abs(n % GW - ti), dz = Math.abs(((n / GW) | 0) - tj); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  G[s] = 0; STAMP[s] = stamp; FROM[s] = -1; push(h(s), s);
  let found = false, iter = 0;
  while (heap.length && iter++ < 12000) {
    const [, n] = pop();
    if (CLOSED[n] === stamp) continue;
    CLOSED[n] = stamp;
    if (n === goal) { found = true; break; }
    const ni = n % GW, nj = (n / GW) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const a = ni + di, b = nj + dj;
      if (a < 0 || b < 0 || a >= GW || b >= GH) continue;
      const m = b * GW + a;
      if (BLOCK[m] || CLOSED[m] === stamp) continue;
      if (di && dj && (BLOCK[nj * GW + a] || BLOCK[b * GW + ni])) continue;
      const g = G[n] + (di && dj ? 1.414 : 1);
      if (STAMP[m] !== stamp || g < G[m]) { STAMP[m] = stamp; G[m] = g; FROM[m] = n; push(g + h(m), m); }
    }
  }
  if (!found) return [[x1, z1]];
  const cells = [];
  for (let n = goal; n !== -1 && n !== s; n = FROM[n]) cells.push(n);
  cells.reverse();
  const pts = cells.map(n => [BOUNDS.x0 + (n % GW + 0.5) * CELL, BOUNDS.z0 + (((n / GW) | 0) + 0.5) * CELL]);
  if (!pts.length) return [[x1, z1]];
  pts[pts.length - 1] = [x1, z1];
  const out = [];
  let cx = x0, cz = z0, k = 0;
  while (k < pts.length) {
    let far = k;
    for (let q = Math.min(pts.length - 1, k + 40); q > k; q--) if (walkable(cx, cz, pts[q][0], pts[q][1])) { far = q; break; }
    out.push(pts[far]); [cx, cz] = pts[far]; k = far + 1;
  }
  return out;
}
export const isFree = (x, z) => { const [i, j] = cellOf(x, z); return !BLOCK[j * GW + i]; };

export function mapInfo() {
  return { name: MAP_NAME, title: MAPS[MAP_NAME].name, w: W, h: H, bounds: BOUNDS, boxes: BOXES.map(b => ({ id: b.id, x: b.x, z: b.z, w: b.w, d: b.d, h: b.h, vis: b.vis })), spots: SPOTS };
}

// 调试：字符画
export function ascii() {
  const rows = [];
  for (let j = 0; j < GH; j += 2) {
    let s = '';
    for (let i = 0; i < GW; i += 1) {
      const x = BOUNDS.x0 + (i + 0.5) * CELL, z = BOUNDS.z0 + (j + 0.5) * CELL;
      const b = BOXES.find(o => Math.abs(x - o.x) < o.w / 2 && Math.abs(z - o.z) < o.d / 2);
      s += b ? (b.h > 4 ? '#' : b.h > 2 ? 'H' : b.h > 1.2 ? 'c' : 'l') : '.';
    }
    rows.push(s);
  }
  return rows.join('\n');
}

useMap('tokyo');
