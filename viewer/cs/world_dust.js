// CS 模式布景「沙城」：白天、明亮的沙漠小镇（原创布局，碰撞盒在 cs/engine/map.mjs 的 HALF_DUST）。
// 贴图全部用 canvas 现画（灰泥墙、石砖、沙地、铺路石、木板、木箱），不依赖外部素材。
// 原则同 world.js：看得见的轮廓 = 碰撞盒；装饰（檐口、木梁、门楣）只在盒子顶上或贴着表面，不伸进通道。
import * as THREE from 'three';

// ---------- 程序贴图 ----------
function rng(seed) { let a = seed | 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function canvasTex(size, draw, rep = 1) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.repeat.set(rep, rep);
  return t;
}
const noise = (x, s, r, a, col) => { for (let i = 0; i < s * s / 6; i++) { x.fillStyle = `rgba(${col},${r() * a})`; x.fillRect(r() * s, r() * s, 1 + r() * 3, 1 + r() * 3); } };
// 灰泥墙：底色 + 斑驳 + 细裂纹 + 底部的土渍
function plaster(base, seed) {
  return canvasTex(512, (x, s) => {
    const r = rng(seed);
    x.fillStyle = base; x.fillRect(0, 0, s, s);
    for (let i = 0; i < 90; i++) { const g = x.createRadialGradient(r() * s, r() * s, 0, r() * s, r() * s, 20 + r() * 70); const l = r() < 0.5; g.addColorStop(0, l ? 'rgba(255,248,230,.16)' : 'rgba(120,90,50,.10)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, s, s); }
    noise(x, s, r, 0.10, '90,70,40'); noise(x, s, r, 0.12, '255,250,235');
    x.strokeStyle = 'rgba(90,65,35,.28)'; x.lineWidth = 1;
    for (let i = 0; i < 10; i++) { let px = r() * s, py = r() * s; x.beginPath(); x.moveTo(px, py); for (let k = 0; k < 6; k++) { px += (r() - 0.5) * 30; py += r() * 22; x.lineTo(px, py); } x.stroke(); }
    // 掉漆露出的砖
    for (let i = 0; i < 4; i++) { const bx = r() * s, by = r() * s; x.fillStyle = 'rgba(170,120,80,.35)'; for (let k = 0; k < 6; k++) x.fillRect(bx + (k % 3) * 18 + (k > 2 ? 9 : 0), by + (k > 2 ? 9 : 0), 16, 7); }
  });
}
// 石砖：一层层错缝
function stone(seed, tint = [196, 170, 128]) {
  return canvasTex(512, (x, s) => {
    const r = rng(seed), rows = 8, bh = s / rows;
    x.fillStyle = `rgb(${tint.map(v => v - 40)})`; x.fillRect(0, 0, s, s);
    for (let j = 0; j < rows; j++) {
      let px = (j % 2) * -40;
      while (px < s) {
        const bw = 60 + r() * 50, d = (r() - 0.5) * 26;
        x.fillStyle = `rgb(${tint.map(v => Math.round(v + d))})`; x.fillRect(px + 2, j * bh + 2, bw - 4, bh - 4);
        x.fillStyle = 'rgba(255,245,220,.18)'; x.fillRect(px + 2, j * bh + 2, bw - 4, 3);
        px += bw;
      }
    }
    noise(x, s, r, 0.12, '80,60,35');
  });
}
// 沙地：细颗粒 + 大块明暗 + 车辙
const sandTex = () => canvasTex(512, (x, s) => {
  const r = rng(7);
  x.fillStyle = '#d9bf8c'; x.fillRect(0, 0, s, s);
  for (let i = 0; i < 60; i++) { const g = x.createRadialGradient(r() * s, r() * s, 0, r() * s, r() * s, 30 + r() * 90); g.addColorStop(0, r() < 0.5 ? 'rgba(240,222,180,.35)' : 'rgba(170,135,85,.22)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, s, s); }
  noise(x, s, r, 0.25, '150,115,70'); noise(x, s, r, 0.25, '250,238,205');
  for (let i = 0; i < 14; i++) { x.fillStyle = `rgba(120,95,60,${0.2 + r() * 0.2})`; x.beginPath(); x.arc(r() * s, r() * s, 1 + r() * 2.5, 0, 7); x.fill(); }
});
// 铺路石：大块方石，缝里有沙
const paveTex = () => canvasTex(512, (x, s) => {
  const r = rng(11), n = 6, c = s / n;
  x.fillStyle = '#b89a6a'; x.fillRect(0, 0, s, s);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const d = (r() - 0.5) * 30, o = (j % 2) * c / 2;
    x.fillStyle = `rgb(${212 + d},${190 + d},${150 + d})`;
    x.beginPath(); x.roundRect(i * c + o + 3, j * c + 3, c - 6, c - 6, 6); x.fill();
    x.fillRect((i * c + o + 3 + c) % s - c, j * c + 3, 0, 0);
  }
  noise(x, s, r, 0.14, '110,85,50');
});
// 木板（门、木箱）
function woodTex(base, seed, crate = false) {
  return canvasTex(256, (x, s) => {
    const r = rng(seed), n = 6, w = s / n;
    for (let i = 0; i < n; i++) {
      const d = (r() - 0.5) * 30; x.fillStyle = `rgb(${base.map(v => Math.round(v + d))})`; x.fillRect(i * w, 0, w, s);
      x.strokeStyle = 'rgba(40,25,10,.25)'; for (let k = 0; k < 5; k++) { x.beginPath(); x.moveTo(i * w + r() * w, 0); x.bezierCurveTo(i * w + r() * w, s / 3, i * w + r() * w, s * 2 / 3, i * w + r() * w, s); x.stroke(); }
      x.fillStyle = 'rgba(30,18,8,.55)'; x.fillRect(i * w, 0, 2, s);
    }
    if (crate) { x.strokeStyle = `rgb(${base.map(v => v - 45)})`; x.lineWidth = 22; x.strokeRect(11, 11, s - 22, s - 22); x.beginPath(); x.moveTo(16, 16); x.lineTo(s - 16, s - 16); x.stroke(); }
  });
}

// 按真实尺寸铺贴图：BoxGeometry 每个面的 uv 乘上该面的米数 / 贴图边长
function boxGeo(w, h, d, tile = 3) {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * dims[f][0] / tile, uv.getY(i) * dims[f][1] / tile); }
  return g;
}
function shadowAll(o, cast = true, recv = true) { o.traverse(m => { if (m.isMesh) { m.castShadow = cast; m.receiveShadow = recv; } }); return o; }

export function buildDust(scene, map, { quality = 1 } = {}) {
  const root = new THREE.Group(); scene.add(root);
  const B = map.bounds;
  const PL = [plaster('#e9d3a8', 1), plaster('#e2c38f', 2), plaster('#efdcbc', 3), plaster('#dcb685', 4), plaster('#ead0b0', 5)];
  const mat = (o) => new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, ...o });
  const M = {
    sand: mat({ map: sandTex() }),
    pave: mat({ map: paveTex() }),
    walls: PL.map(t => mat({ map: t })),
    stone: mat({ map: stone(21) }),
    stoneDark: mat({ map: stone(22, [170, 145, 105]) }),
    trim: mat({ color: 0xc9ab7c }),
    wood: mat({ map: woodTex([120, 78, 42], 31), roughness: 0.85 }),
    woodDark: mat({ color: 0x5a3a20, roughness: 0.85 }),
    door: mat({ map: woodTex([92, 108, 120], 33), roughness: 0.8 }),       // 刷了蓝灰漆的旧木门
    crate: mat({ map: woodTex([176, 132, 78], 35, true), roughness: 0.85 }),
    window: mat({ color: 0x2a2420, roughness: 0.6 }),
    shutter: mat({ color: 0x3f7c8a, roughness: 0.7 }),
    cloth: [0xc8463a, 0x2f7f9c, 0xe0a83a, 0x6b8f3a].map(c => mat({ color: c, side: THREE.DoubleSide, roughness: 0.95 })),
    barrel: [mat({ color: 0x9a3a2c, roughness: 0.6, metalness: 0.3 }), mat({ color: 0x356b8a, roughness: 0.6, metalness: 0.3 })],
    leaf: mat({ color: 0x5f8a3a, side: THREE.DoubleSide, roughness: 0.8 }),
    trunk: mat({ color: 0x8a6a44, roughness: 0.95 }),
  };
  M.sand.map.repeat.set(24, 16);

  // —— 地面：沙地 + 三条路铺石板 ——
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(B.x1 - B.x0 + 80, B.z1 - B.z0 + 80), M.sand);
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; root.add(ground);
  const flat = (m, x, z, w, d, y = 0.01) => { const g = new THREE.PlaneGeometry(w, d), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 4, uv.getY(i) * d / 4); const o = new THREE.Mesh(g, m); o.rotation.x = -Math.PI / 2; o.position.set(x, y, z); o.receiveShadow = true; root.add(o); return o; };
  flat(M.pave, 0, 0, 54, 9);           // 中路
  flat(M.pave, 0, 0, 7, 40, 0.008);    // 正中的南北向广场
  flat(M.pave, -14, 14.5, 18, 4.5);    // 北路一段
  flat(M.pave, 14, -14.5, 18, 4.5);

  // —— 场内的盒子 ——
  let kb = 0;
  const doors = [];
  for (const b of map.boxes) {
    let o = null;
    const k = kb++;
    switch (b.vis) {
      case 'house': o = house(b, k); break;
      case 'wall': case 'lowwall': {
        o = new THREE.Group();
        const m = new THREE.Mesh(boxGeo(b.w, b.h, b.d, 2), b.vis === 'wall' ? M.stone : M.stoneDark); m.position.y = b.h / 2; o.add(m);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.12, 0.12, b.d + 0.12), M.trim); cap.position.y = b.h - 0.02; o.add(cap);
        o.position.set(b.x, 0, b.z); break;
      }
      case 'door': o = doorWall(b, k); doors.push(b); break;
      case 'crate': o = crate(b.w, b.h, b.d); o.position.set(b.x, 0, b.z); o.rotation.y = 0; break;
      case 'crates': {   // 箱子堆：底下两个、上面一个（整体正好填满碰撞盒）
        o = new THREE.Group(); const hw = b.w / 2, hh = b.h / 2;
        const a = crate(hw, hh, b.d); a.position.x = -hw / 2; o.add(a);
        const c = crate(hw, hh, b.d); c.position.x = hw / 2; o.add(c);
        const t = crate(b.w * 0.92, hh, b.d * 0.92); t.position.y = hh; o.add(t);
        o.position.set(b.x, 0, b.z); break;
      }
      case 'barrel': {
        o = new THREE.Group(); const r = Math.min(b.w, b.d) / 2;
        const m = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.95, r * 0.95, b.h, 18), M.barrel[k % 2]); m.position.y = b.h / 2; o.add(m);
        for (const y of [0.25, 0.75]) { const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.96, 0.025, 6, 20), M.woodDark); ring.rotation.x = Math.PI / 2; ring.position.y = b.h * y; o.add(ring); }
        o.position.set(b.x, 0, b.z); break;
      }
      case 'cart': o = cart(b); break;
      case 'well': o = well(b); break;
      default: { o = new THREE.Mesh(boxGeo(b.w, b.h, b.d), M.walls[0]); o.position.set(b.x, b.h / 2, b.z); }
    }
    if (o) { root.add(o); shadowAll(o); }
  }
  // 门洞上的拱形门楣（同一 x 上两段门框墙之间）
  const byX = {};
  for (const b of doors) (byX[b.x] ??= []).push(b);
  for (const list of Object.values(byX)) {
    list.sort((a, b) => a.z - b.z);
    for (let i = 0; i + 1 < list.length; i++) {
      const a = list[i], c = list[i + 1], z0 = a.z + a.d / 2, z1 = c.z - c.d / 2, gap = z1 - z0;
      if (gap <= 0 || gap > 5) continue;
      const h = Math.min(a.h, c.h), lin = new THREE.Mesh(boxGeo(a.w + 0.2, 0.7, gap + 0.4, 2), M.stone);
      lin.position.set(a.x, h - 0.35, (z0 + z1) / 2); shadowAll(lin); root.add(lin);
      // 两扇木门向里打开，贴在门框墙的侧面
      for (const [z, s] of [[z0, 1], [z1, -1]]) {
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.08, h - 1.2, gap / 2 - 0.1), M.door);
        leaf.position.set(a.x + (a.x < 0 ? -1 : 1) * (a.w / 2 + 0.06), (h - 1.2) / 2, z + s * (gap / 4)); leaf.rotation.y = 0;
        // 门板贴墙放（不挡门洞）：转 90° 贴到墙面上
        leaf.geometry = new THREE.BoxGeometry(0.08, h - 1.2, Math.min(1.6, gap / 2));
        leaf.position.z = z - s * Math.min(1.6, gap / 2) / 2;
        shadowAll(leaf); root.add(leaf);
      }
    }
  }

  // —— 外圈：一圈高低错落的土房子（走不出去），有的带穹顶 ——
  const ring = [];
  const segW = 8;
  for (let x = B.x0 - 4; x < B.x1 + 4; x += segW) { ring.push({ x: x + segW / 2, z: B.z1 + 4, w: segW, d: 8 }); ring.push({ x: x + segW / 2, z: B.z0 - 4, w: segW, d: 8 }); }
  for (let z = B.z0; z < B.z1; z += segW) { ring.push({ x: B.x1 + 4, z: z + segW / 2, w: 8, d: segW }); ring.push({ x: B.x0 - 4, z: z + segW / 2, w: 8, d: segW }); }
  ring.forEach((r, i) => {
    const h = 6.5 + ((i * 7919) % 5) * 1.1;
    const o = house({ ...r, h }, i + 40, true); root.add(o); shadowAll(o, true, true);
    if (i % 5 === 1) { const dome = new THREE.Mesh(new THREE.SphereGeometry(2.4, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), mat({ color: i % 2 ? 0xf1e6d0 : 0x4f9ab0, roughness: 0.5 })); dome.position.set(r.x, h + 0.3, r.z); shadowAll(dome); root.add(dome); }
  });
  // 场外的棕榈树（只是背景）
  [[-20, 25], [6, 25], [26, 25], [22, -25], [-4, -25], [-26, -25]].forEach(([x, z], i) => root.add(palm(x, z, 7 + (i % 3) * 1.5, i)));
  // 两条路上空拉的遮阳布（高 5.5 米以上，不挡子弹的高度区域里只是装饰）
  [[-14, 12, 3.2], [14, -12, 3.2], [-19, -3.5, 2.2], [19, 3.5, 2.2]].forEach(([x, z, w], i) => {
    const c = new THREE.Mesh(new THREE.PlaneGeometry(w, 2.6), M.cloth[i % 4]); c.rotation.x = -Math.PI / 2 + 0.12; c.position.set(x, 6.2, z); shadowAll(c, true, false); root.add(c);
  });
  return { root, lights: [] };

  // ---------- 零件 ----------
  function house(b, k, outer = false) {
    const g = new THREE.Group(), wm = M.walls[k % M.walls.length];
    const body = new THREE.Mesh(boxGeo(b.w, b.h, b.d), wm); body.position.y = b.h / 2; g.add(body);
    // 顶上一圈矮檐口
    const cap = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.16, 0.22, b.d + 0.16), M.trim); cap.position.y = b.h + 0.06; g.add(cap);
    // 底部一圈土色墙裙
    const base = new THREE.Mesh(boxGeo(b.w + 0.04, 0.6, b.d + 0.04, 2), M.stoneDark); base.position.y = 0.3; g.add(base);
    // 窗户、木梁：贴在四个面上（凸出不超过 0.12 米）
    const r = rng(k * 31 + 7);
    const faces = [[0, 1, b.w, b.d], [0, -1, b.w, b.d], [1, 0, b.d, b.w], [-1, 0, b.d, b.w]];
    for (const [fx, fz, len, dep] of faces) {
      const nWin = Math.max(1, Math.floor(len / 3.2));
      for (let i = 0; i < nWin; i++) {
        if (r() < 0.3) continue;
        const u = (i + 0.5) / nWin * len - len / 2, y = b.h > 5.5 ? (r() < 0.5 ? 3.6 : 2.0) : 2.2;
        const win = new THREE.Mesh(new THREE.BoxGeometry(fx ? 0.06 : 0.9, 1.2, fx ? 0.9 : 0.06), M.window);
        const off = (fx ? b.w : b.d) / 2 + 0.03;
        win.position.set(fx ? fx * off : u, y, fz ? fz * off : u); g.add(win);
        if (r() < 0.6) for (const s of [-1, 1]) {   // 两扇百叶窗
          const sh = new THREE.Mesh(new THREE.BoxGeometry(fx ? 0.05 : 0.45, 1.25, fx ? 0.45 : 0.05), M.shutter);
          sh.position.set(fx ? fx * (off + 0.04) : u + s * 0.68, y, fz ? fz * (off + 0.04) : u + s * 0.68); g.add(sh);
        }
      }
      if (b.h > 4.5) for (let i = 0; i < Math.floor(len / 1.6); i++) {   // 屋顶下伸出来的木梁头
        const u = (i + 0.5) * 1.6 - len / 2 + 0.2; if (Math.abs(u) > len / 2 - 0.3) continue;
        const beam = new THREE.Mesh(new THREE.BoxGeometry(fx ? 0.24 : 0.16, 0.16, fx ? 0.16 : 0.24), M.woodDark);
        const off = (fx ? b.w : b.d) / 2 + 0.1;
        beam.position.set(fx ? fx * off : u, b.h - 0.55, fz ? fz * off : u); g.add(beam);
      }
    }
    if (!outer && b.h >= 5 && r() < 0.7) {   // 侧面一扇关着的木门
      const d = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.2, 0.06), M.door); d.position.set((r() - 0.5) * (b.w - 1.6), 1.1, (b.d / 2 + 0.03) * (r() < 0.5 ? 1 : -1)); g.add(d);
    }
    g.position.set(b.x, 0, b.z);
    return g;
  }
  function doorWall(b, k) {
    const g = new THREE.Group();
    const m = new THREE.Mesh(boxGeo(b.w, b.h, b.d), M.walls[(k + 2) % M.walls.length]); m.position.y = b.h / 2; g.add(m);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(b.w + 0.16, 0.2, b.d + 0.16), M.trim); cap.position.y = b.h + 0.05; g.add(cap);
    const base = new THREE.Mesh(boxGeo(b.w + 0.04, 0.6, b.d + 0.04, 2), M.stoneDark); base.position.y = 0.3; g.add(base);
    g.position.set(b.x, 0, b.z);
    return g;
  }
  function crate(w, h, d) {
    const g = new THREE.Group(), m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M.crate); m.position.y = h / 2; g.add(m); return g;
  }
  function cart(b) {
    const g = new THREE.Group(), long = b.w >= b.d, L = long ? b.w : b.d, Wd = long ? b.d : b.w;
    const bed = new THREE.Mesh(new THREE.BoxGeometry(L * 0.78, 0.5, Wd * 0.9), M.wood); bed.position.y = 0.85; g.add(bed);
    for (const s of [-1, 1]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(L * 0.78, 0.45, 0.08), M.wood); side.position.set(0, 1.15, s * Wd * 0.43); g.add(side);
      const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.12, 16), M.woodDark); wh.rotation.x = Math.PI / 2; wh.position.set(-L * 0.1, 0.55, s * Wd * 0.47); g.add(wh);
    }
    const hay = new THREE.Mesh(new THREE.BoxGeometry(L * 0.7, 0.3, Wd * 0.78), mat({ color: 0xd8b860 })); hay.position.y = 1.2; g.add(hay);
    const pole = new THREE.Mesh(new THREE.BoxGeometry(L * 0.32, 0.08, 0.08), M.woodDark); pole.position.set(L * 0.45, 0.7, 0); pole.rotation.z = 0.25; g.add(pole);
    if (!long) g.rotation.y = Math.PI / 2;
    g.position.set(b.x, 0, b.z);
    return g;
  }
  function well(b) {
    const g = new THREE.Group(), r = Math.min(b.w, b.d) / 2;
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.05, b.h, 24, 1, true), M.stone); ring.position.y = b.h / 2; ring.material.side = THREE.DoubleSide; g.add(ring);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(r * 0.98, 0.1, 8, 28), M.trim); lip.rotation.x = Math.PI / 2; lip.position.y = b.h; g.add(lip);
    const water = new THREE.Mesh(new THREE.CircleGeometry(r * 0.95, 24), mat({ color: 0x2d5c6a, roughness: 0.2, metalness: 0.2 })); water.rotation.x = -Math.PI / 2; water.position.y = b.h * 0.6; g.add(water);
    // 井上的木架和小顶棚（细柱，站在井沿上）
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.6, 0.12), M.woodDark); p.position.set(s * r * 0.85, b.h + 0.8, 0); g.add(p); }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, r * 1.9, 8), M.woodDark); bar.rotation.z = Math.PI / 2; bar.position.y = b.h + 1.45; g.add(bar);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(r * 1.25, 0.7, 4), M.wood); roof.rotation.y = Math.PI / 4; roof.position.y = b.h + 1.95; g.add(roof);
    g.position.set(b.x, 0, b.z);
    return g;
  }
  function palm(x, z, h, i) {
    const g = new THREE.Group();
    const segs = 7;
    for (let k = 0; k < segs; k++) { const s = new THREE.Mesh(new THREE.CylinderGeometry(0.22 - k * 0.012, 0.25 - k * 0.012, h / segs, 8), M.trunk); s.position.set(Math.sin(k / segs * 1.2 + i) * 0.25 * k / segs, (k + 0.5) * h / segs, 0); g.add(s); }
    for (let k = 0; k < 9; k++) {
      const a = k / 9 * Math.PI * 2 + i, leaf = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 3.2), M.leaf);
      leaf.geometry.translate(0, 1.6, 0);
      leaf.position.set(0, h, 0); leaf.rotation.set(0, a, 0); leaf.rotateX(1.05 + (k % 3) * 0.15);
      g.add(leaf);
    }
    g.position.set(x, 0, z); shadowAll(g, true, false);
    return g;
  }
}
