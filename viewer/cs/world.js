// CS 模式布景「新东京·十字街口」：碰撞盒来自 cs/engine/map.mjs，这里只负责把每个盒子换成看得见的东西。
// 模型、贴图、音效来自 neo-tokyo-outbreak（Meshy 官方 demo，cdn.meshy.cn/landing-assets/3d-games/）。
// 原则：看得见的轮廓 = 碰撞盒（不多不少），这样「看得见就打得到、躲在后面就安全」。
import * as THREE from 'three';

const NTD = './models/ntd/';
const TEX = './tex/';

export const SCENE_MODELS = [
  'container-blue', 'container-red', 'prop-taxi', 'police-car', 'wrecked-car', 'prop-truck', 'wrecked-bus', 'prop-jersey-barrier',
  'prop-supply-crates', 'sandbag-wall', 'street-lamp', 'shop-konbini', 'shop-ramen', 'shop-arcade', 'shop-karaoke', 'shop-drug',
  'shop-n-bento', 'shop-n-pawn', 'shop-n-tobacco', 'shop-shutter', 'neon-bar', 'neon-hotel-arrow', 'neon-pachinko', 'neon-ramen',
  'sign-hotel', 'sign-izakaya', 'sign-karaoke', 'lightbox-clinic', 'lightbox-laundry', 'lightbox-mahjong', 'lightbox-realestate',
  'ac-cluster', 'prop-vending-machine', 'prop-scooters', 'fire-barrel', 'ped-signal', 'cctv-floodlight', 'utility-meters',
  'transformer-cabinet', 'roof-billboard', 'wall-water-tank', 'exhaust-duct', 'awning-striped',
  'gun-plasma', 'gun-rail', 'gun-shock', 'gun-arc',
];

export async function loadModels(loader, names = SCENE_MODELS, onProgress) {
  const out = {}; let done = 0;
  await Promise.all(names.map(async n => {
    try { out[n] = (await loader.loadAsync(NTD + n + '.glb')).scene; } catch (e) { console.warn('模型没加载上', n, e); }
    onProgress?.(++done / names.length);
  }));
  return out;
}

const texLoader = new THREE.TextureLoader();
const texCache = {};
function tex(name, srgb = true) {
  if (texCache[name]) return texCache[name];
  const t = texLoader.load(TEX + name + '.webp');
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return (texCache[name] = t);
}
// 同一张贴图按不同重复次数用：克隆贴图对象（共用图片）
function texRep(name, rx, ry, srgb = true, ox = 0) {
  const t = tex(name, srgb).clone();
  t.repeat.set(rx, ry); t.offset.set(ox, 0); t.needsUpdate = true;
  return t;
}

// 模型归一：底面中心对齐原点，按 高 / 长 缩放
function fitModel(src, { height, length, width }) {
  const obj = src.clone(true);
  obj.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(obj), sz = bb.getSize(new THREE.Vector3());
  let s = 1;
  if (height) s = height / sz.y; else if (length) s = length / Math.max(sz.x, sz.z); else if (width) s = width / sz.x;
  obj.scale.multiplyScalar(s);
  obj.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(obj), c = b2.getCenter(new THREE.Vector3());
  obj.position.x -= c.x; obj.position.z -= c.z; obj.position.y -= b2.min.y;
  const g = new THREE.Group(); g.add(obj);
  return g;
}
// 把模型非等比塞进碰撞盒 w×h×d（长边对长边）
function fillBox(src, b, h = b.h, flip = false) {
  const m = src.clone(true);
  m.updateMatrixWorld(true);
  let bb = new THREE.Box3().setFromObject(m), sz = bb.getSize(new THREE.Vector3());
  const modelLongX = sz.x >= sz.z, boxLongX = b.w >= b.d;
  if (modelLongX !== boxLongX) m.rotation.y = Math.PI / 2;
  if (flip) m.rotation.y += Math.PI;
  m.updateMatrixWorld(true);
  bb = new THREE.Box3().setFromObject(m); sz = bb.getSize(new THREE.Vector3());
  const c = bb.getCenter(new THREE.Vector3());
  m.position.set(-c.x, -bb.min.y, -c.z);
  const inner = new THREE.Group(); inner.add(m);
  inner.scale.set(b.w / sz.x, h / sz.y, b.d / sz.z);
  const g = new THREE.Group(); g.add(inner);
  g.position.set(b.x, 0, b.z);
  return g;
}

function shadowAll(o, cast = true, recv = true) {
  o.traverse(n => { if (n.isMesh) { n.castShadow = cast; n.receiveShadow = recv; } });
  return o;
}

// 霓虹招牌（原创文字，不用真实品牌）
const SIGN_TXT = ['電脳', '24H', '駅前', '夜市', '電気', '肥魚', '弾薬', '修理', '麺', '喫茶', '質', '湯'];
function signTex(i, col) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96;
  const x = c.getContext('2d');
  x.fillStyle = '#06070c'; x.fillRect(0, 0, 256, 96);
  x.strokeStyle = col; x.lineWidth = 5; x.strokeRect(6, 6, 244, 84);
  x.font = 'bold 56px "PingFang SC", "Hiragino Sans", sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.shadowColor = col; x.shadowBlur = 16; x.fillStyle = '#fff';
  x.fillText(SIGN_TXT[i % SIGN_TXT.length], 128, 50);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const NEON = ['#ff3d8b', '#38e8ff', '#ffb02e', '#9d6bff', '#4dff9a'];

// 一栋楼：四面贴立面（每层 3 米、每 3 米一开间），窗户在夜里亮；楼顶放空调外机、水箱
const FACADES = ['a1', 'a2', 'b1', 'b2', 'c1', 'd1', 'd2', 'e1'];
function building(parent, b, k, M, opts = {}) {
  const g = new THREE.Group(); g.position.set(b.x, 0, b.z); parent.add(g);
  const f = FACADES[k % FACADES.length];
  const faces = [
    { w: b.w, nx: 0, nz: 1, px: 0, pz: b.d / 2, ry: 0 }, { w: b.w, nx: 0, nz: -1, px: 0, pz: -b.d / 2, ry: Math.PI },
    { w: b.d, nx: 1, nz: 0, px: b.w / 2, pz: 0, ry: Math.PI / 2 }, { w: b.d, nx: -1, nz: 0, px: -b.w / 2, pz: 0, ry: -Math.PI / 2 },
  ];
  const tilesW = 9, tilesH = 18.2;  // 贴图一张 ≈ 9 米宽 × 18 米高
  faces.forEach((fc, i) => {
    const rx = fc.w / tilesW, ry = b.h / tilesH, ox = ((k * 0.37 + i * 0.21) % 1);
    const mat = new THREE.MeshStandardMaterial({
      map: texRep(`facade-${f}-base`, rx, ry, true, ox), normalMap: texRep(`facade-${f}-normal`, rx, ry, false, ox),
      emissiveMap: texRep(`facade-${f}-windows`, rx, ry, true, ox), emissive: new THREE.Color(opts.dark ? 0x8a7c6c : 0x9a8c7a), emissiveIntensity: opts.dark ? 0.2 : 0.09,
      roughness: 0.85, metalness: 0.05, color: 0xb4b8c2,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(fc.w, b.h), mat);
    m.position.set(fc.px, b.h / 2, fc.pz); m.rotation.y = fc.ry; m.receiveShadow = true; m.castShadow = true;
    g.add(m);
  });
  const roof = new THREE.Mesh(new THREE.BoxGeometry(b.w, 0.3, b.d), M.roof); roof.position.y = b.h - 0.12; roof.castShadow = true; g.add(roof);
  // 楼顶一圈女儿墙
  const lip = M.trim;
  for (const [w, d, x, z] of [[b.w, 0.25, 0, b.d / 2 - 0.12], [b.w, 0.25, 0, -b.d / 2 + 0.12], [0.25, b.d, b.w / 2 - 0.12, 0], [0.25, b.d, -b.w / 2 + 0.12, 0]]) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(w, 0.6, d), lip); p.position.set(x, b.h + 0.18, z); g.add(p);
  }
  return g;
}

export function buildWorld(scene, map, MD, { quality = 1 } = {}) {
  const root = new THREE.Group(); scene.add(root);
  const B = map.bounds;
  const M = {
    roof: new THREE.MeshStandardMaterial({ color: 0x2b2f38, roughness: 0.9 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x4a4f5a, roughness: 0.8 }),
    asphalt: new THREE.MeshStandardMaterial({ map: texRep('tex-concrete', 18, 12), color: 0x3a3d47, roughness: 0.92, metalness: 0.0 }),
    walk: new THREE.MeshStandardMaterial({ map: texRep('tex-concrete', 6, 6), color: 0x6c6f78, roughness: 0.95 }),
    paint: new THREE.MeshStandardMaterial({ color: 0xcfd2d6, roughness: 0.7, emissive: 0x202020 }),
    yellow: new THREE.MeshStandardMaterial({ color: 0xd9a52b, roughness: 0.7, emissive: 0x1a1200 }),
    steel: new THREE.MeshStandardMaterial({ map: texRep('tex-steel-paint', 1, 1), color: 0x8a9098, roughness: 0.6, metalness: 0.4 }),
    concrete: new THREE.MeshStandardMaterial({ map: texRep('tex-concrete', 1, 2), color: 0x9a9ca4, roughness: 0.9 }),
  };

  // —— 地面：整块沥青 + 斑马线 + 车道线 ——
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(B.x1 - B.x0 + 60, B.z1 - B.z0 + 60), M.asphalt);
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; root.add(ground);
  const deco = new THREE.Group(); root.add(deco);
  const flat = (mat, x, z, w, d, ry = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat); m.rotation.x = -Math.PI / 2; m.rotation.z = ry; m.position.set(x, 0.012, z); m.receiveShadow = true; deco.add(m); return m; };
  // 中路的车道虚线（避开障碍物，画面用）
  for (let x = -27; x <= 27; x += 3) flat(M.paint, x, 0, 1.4, 0.12);
  // 十字路口斑马线（x=±12 附近两条，正中一条南北向）
  for (const cx of [-13.5, 13.5]) for (let z = -4.2; z <= 4.2; z += 0.9) flat(M.paint, cx, z, 2.6, 0.45);
  for (const cz of [-12.5, 12.5]) for (let x = -1.8; x <= 1.8; x += 0.9) flat(M.paint, x, cz, 0.45, 2.6);
  // 停车格（北路集装箱堆场里的黄线）
  for (let x = -26; x <= 26; x += 4) { flat(M.yellow, x, 18.6, 0.1, 2.2); flat(M.yellow, -x, -18.6, 0.1, 2.2); }

  // —— 场内的盒子 ——
  const sideOf = (b) => b.x < 0 ? 0 : 1;
  let kb = 0;
  for (const b of map.boxes) {
    let o = null;
    const flip = b.x > 0 || (b.x === 0 && b.z > 0);
    switch (b.vis) {
      case 'building': o = building(root, b, kb++, M); break;
      case 'container': o = fillBox(MD[(Math.round(b.x * 3 + b.z) & 1) ? 'container-red' : 'container-blue'], b); break;
      case 'container2': {
        o = new THREE.Group();
        const lo = fillBox(MD['container-blue'], { ...b, x: 0, z: 0 }, b.h / 2), hi = fillBox(MD['container-red'], { ...b, x: 0, z: 0 }, b.h / 2);
        hi.position.y = b.h / 2; hi.rotation.y = 0.02; o.add(lo, hi); o.position.set(b.x, 0, b.z);
        break;
      }
      case 'car': o = fillBox(MD[sideOf(b) ? 'police-car' : 'prop-taxi'], b, b.h, flip); break;
      case 'truck': o = fillBox(MD['prop-truck'], b, b.h); break;
      case 'bus': o = fillBox(MD['wrecked-bus'], b, b.h, flip); break;
      case 'crate': o = fillBox(MD['prop-supply-crates'], b); break;
      case 'barrier': o = fillBox(MD['prop-jersey-barrier'], b); break;
      case 'sandbag': o = fillBox(MD['sandbag-wall'], b); break;
      case 'kiosk': {
        // 售货亭：钢板箱体 + 顶上灯箱招牌
        o = new THREE.Group(); o.position.set(b.x, 0, b.z);
        const body = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), M.steel); body.position.y = b.h / 2; o.add(body);
        const sg = new THREE.Mesh(new THREE.BoxGeometry(b.w * 0.98, 0.5, b.d * 0.98), new THREE.MeshBasicMaterial({ map: signTex(kb, NEON[kb % NEON.length]) }));
        sg.position.y = b.h - 0.3; o.add(sg);
        if (MD['prop-vending-machine']) {
          const vm = fitModel(MD['prop-vending-machine'], { height: Math.min(1.9, b.h - 0.1) });
          const longX = b.w >= b.d, nrm = b.x < 0 ? 1 : -1;
          // 自动贩卖机贴在箱体的一侧（模型不超出碰撞盒太多：只贴 0.05 米）
          vm.scale.multiplyScalar(0.98);
          vm.position.set(longX ? 0 : nrm * (b.w / 2 - 0.4), 0, longX ? nrm * (b.d / 2 - 0.4) : 0);
          vm.rotation.y = longX ? (nrm > 0 ? 0 : Math.PI) : (nrm > 0 ? Math.PI / 2 : -Math.PI / 2);
          o.add(vm);
        }
        kb++;
        break;
      }
      case 'pillar': {
        o = new THREE.Group(); o.position.set(b.x, 0, b.z);
        const body = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), M.concrete); body.position.y = b.h / 2; o.add(body);
        if (MD['cctv-floodlight']) { const c = fitModel(MD['cctv-floodlight'], { height: 1.2 }); c.position.y = b.h; o.add(c); }
        break;
      }
      default: {
        o = new THREE.Mesh(new THREE.BoxGeometry(b.w, b.h, b.d), M.concrete); o.position.set(b.x, b.h / 2, b.z);
      }
    }
    if (o) { if (!o.parent) root.add(o); shadowAll(o); }
  }

  // —— 场地外圈：一圈高楼（看得见，走不出去），底层是店面 ——
  const ring = [];
  const segW = 8;
  for (let x = B.x0 - 4; x < B.x1 + 4; x += segW) { ring.push({ x: x + segW / 2, z: B.z1 + 4, w: segW, d: 8, face: 'S' }); ring.push({ x: x + segW / 2, z: B.z0 - 4, w: segW, d: 8, face: 'N' }); }
  for (let z = B.z0; z < B.z1; z += segW) { ring.push({ x: B.x1 + 4, z: z + segW / 2, w: 8, d: segW, face: 'W' }); ring.push({ x: B.x0 - 4, z: z + segW / 2, w: 8, d: segW, face: 'E' }); }
  const SHOPS = ['shop-konbini', 'shop-ramen', 'shop-arcade', 'shop-karaoke', 'shop-drug', 'shop-n-bento', 'shop-n-pawn', 'shop-n-tobacco', 'shop-shutter'];
  const SIGNS = ['neon-bar', 'neon-hotel-arrow', 'neon-pachinko', 'neon-ramen', 'sign-hotel', 'sign-izakaya', 'sign-karaoke', 'lightbox-clinic', 'lightbox-laundry', 'lightbox-mahjong', 'lightbox-realestate'];
  ring.forEach((r, i) => {
    const h = 14 + ((i * 7919) % 11);
    building(root, { x: r.x, z: r.z, w: r.w, d: r.d, h }, i + 3, M, { dark: true });
    // 朝场内那一面的店面
    const ry = { S: Math.PI, N: 0, W: -Math.PI / 2, E: Math.PI / 2 }[r.face];
    const inward = { S: [0, -1], N: [0, 1], W: [-1, 0], E: [1, 0] }[r.face];
    const shop = MD[SHOPS[i % SHOPS.length]];
    if (shop && i % 2 === 0) {
      const s = fitModel(shop, { width: 6.4 });
      s.rotation.y = ry;
      const half = (r.face === 'S' || r.face === 'N') ? r.d / 2 : r.w / 2;
      s.position.set(r.x, 0, r.z); s.updateMatrixWorld(true);
      // 店面最朝场内的那一面贴着场地边界（不伸进场地）
      const bb = new THREE.Box3().setFromObject(s);
      if (r.face === 'S') s.position.z += (B.z1 + 0.05) - bb.min.z;
      if (r.face === 'N') s.position.z += (B.z0 - 0.05) - bb.max.z;
      if (r.face === 'W') s.position.x += (B.x1 + 0.05) - bb.min.x;
      if (r.face === 'E') s.position.x += (B.x0 - 0.05) - bb.max.x;
      // 店面最多只伸出楼外 0.6 米（场地边缘之外，不挡路）
      shadowAll(s, false, true); root.add(s);
    }
    const sg = MD[SIGNS[i % SIGNS.length]];
    if (sg && i % 3 !== 1) {
      const s = fitModel(sg, { height: 2.4 + (i % 3) });
      s.rotation.y = ry;
      const half = (r.face === 'S' || r.face === 'N') ? r.d / 2 : r.w / 2;
      s.position.set(r.x + inward[0] * (half + 0.15) + (r.face === 'S' || r.face === 'N' ? 2.2 : 0), 5 + (i % 4) * 1.6, r.z + inward[1] * (half + 0.15) + (r.face === 'W' || r.face === 'E' ? 2.2 : 0));
      root.add(s);
    }
    if (MD['roof-billboard'] && i % 5 === 2) { const s = fitModel(MD['roof-billboard'], { width: 6 }); s.rotation.y = ry; s.position.set(r.x, h, r.z); root.add(s); }
    if (MD['ac-cluster'] && i % 4 === 1) { const s = fitModel(MD['ac-cluster'], { height: 1.2 }); s.position.set(r.x, h, r.z); root.add(s); }
  });

  // —— 路灯：沿三条路，真光源只开少数几个（其余靠发光材质）——
  const lights = [];
  const lampAt = [[-20, 10.6], [-4, 10.6], [20, -10.6], [4, -10.6], [-26, -4.6], [26, 4.6], [-12, -4.6], [12, 4.6], [-12, 19.2], [12, -19.2], [-26, 19.2], [26, -19.2], [0, 19.2], [0, -19.2]];
  lampAt.forEach(([x, z], i) => {
    if (MD['street-lamp']) { const l = fitModel(MD['street-lamp'], { height: 5.2 }); l.position.set(x, 0, z); l.rotation.y = z > 0 ? Math.PI : 0; shadowAll(l, true, false); root.add(l); }
    if (i < 8 * quality) {
      const p = new THREE.PointLight(i % 2 ? 0xffc890 : 0xa8c8ff, 22, 18, 1.6); p.position.set(x, 4.8, z); root.add(p); lights.push(p);
    }
  });
  // 霓虹的彩色补光（低矮的点光，给地面一点颜色）
  [[-16, 13, '#ff3d8b'], [16, -13, '#38e8ff'], [-8, -15, '#9d6bff'], [8, 15, '#ffb02e'], [0, 4, '#38e8ff'], [0, -4, '#ff3d8b']].forEach(([x, z, c]) => {
    const p = new THREE.PointLight(new THREE.Color(c), 10, 12, 1.8); p.position.set(x, 2.6, z); root.add(p); lights.push(p);
  });
  // 一些不挡路的小物件（都放在场地边缘 0.6 米以内）
  const props = [['prop-scooters', -31.2, 9, 1.4, Math.PI / 2], ['fire-barrel', -31.3, -18.6, 1.0, 0], ['utility-meters', 31.3, 12, 1.6, -Math.PI / 2], ['transformer-cabinet', 31.2, -16, 1.6, -Math.PI / 2], ['ped-signal', -14.2, 19.4, 3, Math.PI], ['ped-signal', 14.2, -19.4, 3, 0], ['wall-water-tank', -31.4, 3, 1.7, Math.PI / 2], ['exhaust-duct', 31.4, -3, 1.6, -Math.PI / 2]];
  for (const [n, x, z, h, ry] of props) if (MD[n]) { const o = fitModel(MD[n], { height: h }); o.position.set(x, 0, z); o.rotation.y = ry; shadowAll(o); root.add(o); }
  return { root, lights };
}
