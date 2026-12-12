// 经典枪械（程序化建模，不用外部素材）：AK-47、M4A1、AWP 式栓动狙、沙漠之鹰、泵动霰弹、MP5、手持加特林；另有匕首、高爆手雷
// 坐标：侧视轮廓 u=向前（枪托 → 枪口）、v=向上，单位米；最后统一转成枪管朝 +z
// 每把枪带两个空节点：muzzle（枪口）、eject（抛壳口）
import * as THREE from 'three';

const M = {
  wood: new THREE.MeshStandardMaterial({ color: 0x84461f, roughness: 0.55, metalness: 0.05 }),
  woodDark: new THREE.MeshStandardMaterial({ color: 0x5a2e14, roughness: 0.6, metalness: 0.05 }),
  steel: new THREE.MeshStandardMaterial({ color: 0x34363a, roughness: 0.38, metalness: 0.55 }),
  black: new THREE.MeshStandardMaterial({ color: 0x1d1e20, roughness: 0.62, metalness: 0.25 }),
  poly: new THREE.MeshStandardMaterial({ color: 0x151516, roughness: 0.8, metalness: 0.05 }),
  olive: new THREE.MeshStandardMaterial({ color: 0x56633d, roughness: 0.62, metalness: 0.1 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xa9adb2, roughness: 0.22, metalness: 0.85 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x2b4a66, roughness: 0.05, metalness: 0.4, emissive: 0x0a1a2a }),
  brass: new THREE.MeshStandardMaterial({ color: 0xc89a3c, roughness: 0.3, metalness: 0.8 }),
};
export const GUN_MATS = M;

// 侧视多边形挤出成板（宽 w），可带洞
function prof(g, pts, w, mat, holes = []) {
  const s = new THREE.Shape(pts.map(([u, v]) => new THREE.Vector2(u, v)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([u, v]) => new THREE.Vector2(u, v))));
  const b = Math.min(0.006, w * 0.18);
  const geo = new THREE.ExtrudeGeometry(s, { depth: w - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 1, curveSegments: 4 });
  geo.translate(0, 0, -(w - 2 * b) / 2);
  geo.rotateY(-Math.PI / 2);
  const m = new THREE.Mesh(geo, mat); g.add(m); return m;
}
// 沿 u 方向的圆柱：从 u0 到 u1，中心高度 v，横向偏移 x
function tube(g, r, u0, u1, v, mat, x = 0, seg = 14, r2 = r) {
  const geo = new THREE.CylinderGeometry(r2, r, u1 - u0, seg); geo.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(geo, mat); m.position.set(x, v, (u0 + u1) / 2); g.add(m); return m;
}
function box(g, w, h, u0, u1, v0, mat, x = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, u1 - u0), mat); m.position.set(x, v0 + h / 2, (u0 + u1) / 2); g.add(m); return m;
}
function mark(g, name, u, v, x = 0) { const o = new THREE.Object3D(); o.name = name; o.position.set(x, v, u); g.add(o); return o; }

function ak47() {
  const g = new THREE.Group();
  // 木枪托
  prof(g, [[0, -0.085], [0, 0.04], [0.02, 0.048], [0.25, 0.05], [0.25, 0.0], [0.17, -0.012], [0.05, -0.07]], 0.042, M.wood);
  box(g, 0.046, 0.125, -0.006, 0.004, -0.085, M.steel);   // 枪托底板
  // 机匣 + 防尘盖（上沿略圆）
  box(g, 0.048, 0.058, 0.25, 0.56, 0.0, M.steel);
  tube(g, 0.022, 0.255, 0.53, 0.058, M.steel, 0, 12);
  // 握把（棕色胶木）
  prof(g, [[0.29, 0.002], [0.335, 0.002], [0.305, -0.115], [0.262, -0.112]], 0.032, M.woodDark);
  // 扳机护圈
  prof(g, [[0.335, -0.005], [0.405, -0.005], [0.405, -0.045], [0.395, -0.045], [0.395, -0.015], [0.335, -0.015]], 0.01, M.steel);
  // 弯弹匣（30 发）
  prof(g, [[0.405, 0.0], [0.475, 0.0], [0.49, -0.07], [0.535, -0.16], [0.555, -0.205], [0.5, -0.225], [0.475, -0.17], [0.44, -0.09], [0.41, -0.035]], 0.03, M.steel);
  // 下护木（木）+ 导气管护木
  prof(g, [[0.555, 0.0], [0.745, 0.008], [0.745, 0.05], [0.555, 0.055]], 0.046, M.wood);
  prof(g, [[0.565, 0.058], [0.72, 0.058], [0.72, 0.086], [0.575, 0.088]], 0.036, M.wood);
  tube(g, 0.008, 0.72, 0.8, 0.072, M.steel);         // 导气管
  // 表尺、枪管、准星座、斜切枪口
  box(g, 0.02, 0.018, 0.53, 0.56, 0.085, M.steel);
  tube(g, 0.0105, 0.745, 0.93, 0.032, M.steel);
  box(g, 0.022, 0.03, 0.85, 0.875, 0.03, M.steel);
  box(g, 0.004, 0.028, 0.86, 0.866, 0.06, M.steel);
  tube(g, 0.0135, 0.905, 0.95, 0.032, M.steel);
    tube(g, 0.006, 0.47, 0.5, 0.05, M.steel, 0.038, 8);
  mark(g, 'muzzle', 0.955, 0.032); mark(g, 'eject', 0.45, 0.06, 0.03);
  return g;
}
function m4a1() {
  const g = new THREE.Group();
  // 伸缩枪托 + 缓冲管
  prof(g, [[0, -0.07], [0, 0.04], [0.04, 0.045], [0.14, 0.04], [0.14, 0.0], [0.05, -0.02], [0.02, -0.07]], 0.04, M.poly);
  tube(g, 0.016, 0.1, 0.27, 0.03, M.black);
  // 下机匣 + 上机匣 + 皮卡汀尼导轨
  box(g, 0.044, 0.05, 0.25, 0.5, -0.005, M.black);
  box(g, 0.042, 0.045, 0.25, 0.53, 0.045, M.black);
  for (let k = 0; k < 9; k++) box(g, 0.03, 0.008, 0.27 + k * 0.028, 0.285 + k * 0.028, 0.09, M.black);
  // 握把
  prof(g, [[0.3, -0.004], [0.345, -0.004], [0.318, -0.11], [0.275, -0.106]], 0.032, M.poly);
  prof(g, [[0.345, -0.005], [0.41, -0.005], [0.41, -0.035], [0.4, -0.035], [0.4, -0.014], [0.345, -0.014]], 0.01, M.black);
  // 直弹匣（略弯）
  prof(g, [[0.41, 0.0], [0.47, 0.0], [0.48, -0.1], [0.495, -0.175], [0.44, -0.18], [0.425, -0.1]], 0.026, M.steel);
  // 圆护木（带散热孔效果：两层）
  tube(g, 0.026, 0.53, 0.72, 0.04, M.poly, 0, 10);
  for (let k = 0; k < 5; k++) tube(g, 0.0275, 0.55 + k * 0.034, 0.56 + k * 0.034, 0.04, M.black, 0, 10);
  // 枪管、三角准星、消焰器
  tube(g, 0.0095, 0.72, 0.89, 0.04, M.black);
  prof(g, [[0.72, 0.045], [0.745, 0.045], [0.745, 0.11], [0.735, 0.11]], 0.012, M.black);
  tube(g, 0.012, 0.87, 0.92, 0.04, M.black, 0, 8);
  // 提把式后照门
  box(g, 0.02, 0.025, 0.46, 0.5, 0.098, M.black);
  tube(g, 0.006, 0.42, 0.45, 0.06, M.black, 0.03, 8);
  mark(g, 'muzzle', 0.925, 0.04); mark(g, 'eject', 0.42, 0.06, 0.03);
  return g;
}
function awp() {
  const g = new THREE.Group();
  // 拇指孔枪托（橄榄绿）
  prof(g, [[0, -0.1], [0, 0.05], [0.06, 0.06], [0.2, 0.05], [0.38, 0.045], [0.6, 0.04], [0.6, -0.01], [0.42, -0.02], [0.36, -0.12], [0.31, -0.125], [0.27, -0.04], [0.12, -0.05], [0.04, -0.1]],
    0.05, M.olive, [[[0.2, 0.025], [0.3, 0.02], [0.3, -0.03], [0.26, -0.035], [0.2, -0.01]]]);
  box(g, 0.054, 0.16, -0.012, 0.004, -0.105, M.poly);    // 托底板
  // 机匣 + 枪栓
  box(g, 0.04, 0.045, 0.32, 0.6, 0.035, M.black);
  tube(g, 0.009, 0.36, 0.44, 0.07, M.chrome, 0, 8);
  const bolt = tube(g, 0.006, 0, 0.05, 0, M.chrome, 0, 8); bolt.rotation.set(0, Math.PI / 2, 0); bolt.position.set(0.045, 0.06, 0.38);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8), M.black); knob.position.set(0.07, 0.06, 0.38); g.add(knob);
  // 弹匣
  box(g, 0.034, 0.06, 0.45, 0.53, -0.06, M.black);
  // 长枪管 + 制退器
  tube(g, 0.014, 0.6, 1.13, 0.055, M.black, 0, 14, 0.011);
  tube(g, 0.019, 1.13, 1.2, 0.055, M.black, 0, 8);
  // 瞄准镜 + 镜座
  tube(g, 0.019, 0.37, 0.65, 0.13, M.black);
  tube(g, 0.03, 0.62, 0.72, 0.13, M.black, 0, 16, 0.02);
  tube(g, 0.026, 0.3, 0.38, 0.13, M.black, 0, 16, 0.019);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.026, 16), M.glass); lens.position.set(0, 0.13, 0.7205); g.add(lens);
  box(g, 0.02, 0.03, 0.4, 0.43, 0.08, M.black); box(g, 0.02, 0.03, 0.56, 0.59, 0.08, M.black);
  box(g, 0.012, 0.022, 0.49, 0.52, 0.145, M.black);   // 调节旋钮
  box(g, 0.022, 0.012, 0.49, 0.52, 0.12, M.black, 0.025);
  mark(g, 'muzzle', 1.205, 0.055); mark(g, 'eject', 0.42, 0.07, 0.03);
  return g;
}
function deagle() {
  const g = new THREE.Group();
  // 套筒（亮银）+ 三角形枪管
  box(g, 0.034, 0.042, 0.0, 0.27, 0.035, M.chrome);
  prof(g, [[0.03, 0.077], [0.27, 0.077], [0.27, 0.088], [0.04, 0.088]], 0.024, M.chrome);
  for (let k = 0; k < 6; k++) box(g, 0.036, 0.03, 0.01 + k * 0.011, 0.015 + k * 0.011, 0.042, M.steel);  // 防滑纹
  // 枪身 + 扳机护圈
  box(g, 0.03, 0.025, 0.02, 0.25, 0.01, M.steel);
  prof(g, [[0.075, 0.012], [0.16, 0.012], [0.16, -0.012], [0.15, -0.045], [0.095, -0.05], [0.09, -0.04], [0.145, -0.036], [0.15, -0.012], [0.085, -0.002]], 0.01, M.steel);
  // 握把（黑色橡胶）
  prof(g, [[0.0, 0.012], [0.08, 0.012], [0.06, -0.12], [0.0, -0.125], [-0.018, -0.11]], 0.036, M.poly);
  box(g, 0.012, 0.014, 0.27, 0.28, 0.06, M.steel);    // 枪口
  box(g, 0.006, 0.012, 0.25, 0.26, 0.088, M.steel);   // 准星
  box(g, 0.02, 0.01, 0.0, 0.02, 0.088, M.steel);      // 照门
  tube(g, 0.008, -0.02, 0.0, 0.06, M.steel, 0, 8);    // 击锤
  mark(g, 'muzzle', 0.28, 0.058); mark(g, 'eject', 0.12, 0.07, 0.02);
  return g;
}
// 格洛克（T 方开局手枪）：黑色聚合物方正套筒
function glock() {
  const g = new THREE.Group();
  box(g, 0.03, 0.036, 0.0, 0.19, 0.04, M.black);
  for (let k = 0; k < 5; k++) box(g, 0.032, 0.026, 0.008 + k * 0.009, 0.012 + k * 0.009, 0.045, M.steel);
  box(g, 0.028, 0.022, 0.015, 0.18, 0.016, M.poly);
  prof(g, [[0.06, 0.016], [0.12, 0.016], [0.12, -0.008], [0.11, -0.035], [0.075, -0.038], [0.07, -0.03], [0.105, -0.028], [0.11, -0.008], [0.068, 0.004]], 0.009, M.poly);
  prof(g, [[0.0, 0.016], [0.065, 0.016], [0.05, -0.1], [0.002, -0.104], [-0.012, -0.09]], 0.032, M.poly);
  box(g, 0.006, 0.008, 0.175, 0.185, 0.076, M.steel);
  mark(g, 'muzzle', 0.195, 0.058); mark(g, 'eject', 0.1, 0.07, 0.018);
  return g;
}
// USP 消音版（CT 方开局手枪）：灰色套筒 + 长消音器
function usp() {
  const g = new THREE.Group();
  box(g, 0.03, 0.036, 0.0, 0.19, 0.04, M.steel);
  for (let k = 0; k < 5; k++) box(g, 0.032, 0.026, 0.008 + k * 0.009, 0.012 + k * 0.009, 0.045, M.black);
  box(g, 0.028, 0.022, 0.015, 0.18, 0.016, M.poly);
  prof(g, [[0.06, 0.016], [0.12, 0.016], [0.12, -0.008], [0.11, -0.035], [0.075, -0.038], [0.07, -0.03], [0.105, -0.028], [0.11, -0.008], [0.068, 0.004]], 0.009, M.poly);
  prof(g, [[0.0, 0.016], [0.065, 0.016], [0.05, -0.1], [0.002, -0.104], [-0.012, -0.09]], 0.032, M.poly);
  tube(g, 0.016, 0.19, 0.33, 0.056, M.black, 0, 14);
  mark(g, 'muzzle', 0.335, 0.056); mark(g, 'eject', 0.1, 0.07, 0.018);
  return g;
}
function shotgun() {
  const g = new THREE.Group();
  // 木枪托 + 握颈
  prof(g, [[0, -0.09], [0, 0.04], [0.04, 0.045], [0.26, 0.04], [0.29, 0.0], [0.26, -0.03], [0.18, -0.04], [0.04, -0.1]], 0.044, M.wood);
  // 机匣
  box(g, 0.046, 0.075, 0.27, 0.48, -0.02, M.black);
  prof(g, [[0.335, -0.02], [0.405, -0.02], [0.405, -0.05], [0.395, -0.05], [0.395, -0.03], [0.335, -0.03]], 0.01, M.black);
  // 枪管 + 管状弹仓 + 木泵把
  tube(g, 0.013, 0.48, 0.98, 0.038, M.steel);
  tube(g, 0.013, 0.48, 0.88, 0.0, M.black);
  tube(g, 0.024, 0.56, 0.76, 0.004, M.wood, 0, 10);
  for (let k = 0; k < 6; k++) tube(g, 0.0255, 0.58 + k * 0.03, 0.59 + k * 0.03, 0.004, M.woodDark, 0, 10);
  box(g, 0.012, 0.03, 0.86, 0.885, -0.005, M.black);    // 管卡
  const bead = new THREE.Mesh(new THREE.SphereGeometry(0.005, 8, 6), M.chrome); bead.position.set(0, 0.054, 0.97); g.add(bead);
  mark(g, 'muzzle', 0.985, 0.038); mark(g, 'eject', 0.39, 0.03, 0.03);
  return g;
}
function mp5() {
  const g = new THREE.Group();
  // 收缩枪托（金属框）
  prof(g, [[0, -0.06], [0, 0.03], [0.015, 0.03], [0.015, -0.06]], 0.04, M.black);
  tube(g, 0.006, 0.0, 0.15, 0.022, M.black, 0.016, 8); tube(g, 0.006, 0.0, 0.15, 0.022, M.black, -0.016, 8);
  // 机匣（圆管）+ 下机匣/握把
  tube(g, 0.024, 0.15, 0.47, 0.04, M.black, 0, 14);
  prof(g, [[0.15, 0.025], [0.28, 0.025], [0.29, 0.0], [0.265, -0.105], [0.225, -0.105], [0.235, -0.02], [0.15, -0.012]], 0.036, M.poly);
  // 细弯弹匣（在握把前方）
  prof(g, [[0.33, 0.02], [0.37, 0.02], [0.395, -0.08], [0.43, -0.16], [0.395, -0.168], [0.36, -0.09], [0.335, -0.02]], 0.022, M.steel);
  // 胖护木 + 枪管 + 环形准星 + 拉机柄管
  prof(g, [[0.43, 0.06], [0.57, 0.056], [0.585, 0.03], [0.57, -0.006], [0.43, -0.012]], 0.05, M.poly);
  tube(g, 0.009, 0.57, 0.65, 0.035, M.black);
  tube(g, 0.01, 0.47, 0.6, 0.068, M.black, 0, 8);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.015, 0.004, 6, 12), M.black); ring.position.set(0, 0.092, 0.59); g.add(ring);
  box(g, 0.02, 0.02, 0.17, 0.2, 0.062, M.black);
  mark(g, 'muzzle', 0.655, 0.035); mark(g, 'eject', 0.3, 0.06, 0.028);
  return g;
}

// 手持加特林（M134 式）：后握把 + 电机箱 + 六根转管（barrels 节点绕枪管轴转）+ 侧挂弹箱 + 前提把
function minigun() {
  const g = new THREE.Group();
  box(g, 0.1, 0.12, 0.0, 0.2, -0.02, M.black);                      // 电机 / 机匣
  tube(g, 0.05, 0.2, 0.3, 0.04, M.steel, 0, 16);                   // 转管基座
  prof(g, [[0.04, -0.02], [0.09, -0.02], [0.07, -0.14], [0.03, -0.14]], 0.03, M.poly);   // 后握把
  prof(g, [[0.03, 0.1], [0.17, 0.1], [0.17, 0.16], [0.15, 0.16], [0.15, 0.115], [0.05, 0.115], [0.05, 0.16], [0.03, 0.16]], 0.02, M.black);   // 上提把
  box(g, 0.13, 0.16, 0.05, 0.22, -0.17, M.olive, 0.1);              // 侧挂弹箱
  for (let k = 0; k < 7; k++) box(g, 0.012, 0.01, 0.22 + k * 0.012, 0.23 + k * 0.012, -0.03 + k * 0.006, M.brass, 0.06);   // 弹链
  const B = new THREE.Group(); B.name = 'barrels'; B.position.set(0, 0.04, 0); g.add(B);
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; tube(B, 0.0095, 0.3, 0.92, 0, M.steel, 0, 10).position.set(Math.cos(a) * 0.028, Math.sin(a) * 0.028, 0.61); }
  for (const u of [0.45, 0.88]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.025, 16), M.black); r.rotation.x = Math.PI / 2; r.position.set(0, 0, u); B.add(r); }
  prof(g, [[0.42, -0.03], [0.46, -0.03], [0.46, -0.13], [0.42, -0.13]], 0.028, M.poly);   // 前提把
  mark(g, 'muzzle', 0.93, 0.04); mark(g, 'eject', 0.18, -0.05, -0.05);
  return g;
}
// 匕首（CS 默认刀）：刀柄在原点，刀身朝 +z
export function makeKnife() {
  const g = new THREE.Group();
  prof(g, [[0, -0.014], [0.11, -0.012], [0.11, 0.014], [0, 0.016]], 0.024, M.poly);               // 刀柄
  box(g, 0.03, 0.05, 0.11, 0.12, -0.022, M.steel);                                                // 护手
  prof(g, [[0.12, -0.012], [0.27, -0.006], [0.31, 0.018], [0.12, 0.018]], 0.005, M.chrome);        // 刀身（刀尖略上挑）
  g.traverse(n => { if (n.isMesh) n.castShadow = true; });
  const w = new THREE.Group(); w.add(g); g.position.z = -0.05; return w;
}
// 高爆手雷：墨绿色的蛋形 + 握片 + 拉环
export function makeNade() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.034, 14, 10), M.olive); body.scale.set(1, 1.25, 1); g.add(body);
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.022, 10), M.steel); top.position.y = 0.048; g.add(top);
  const spoon = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.06, 0.004), M.steel); spoon.position.set(0, 0.03, 0.03); spoon.rotation.x = -0.25; g.add(spoon);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.011, 0.0022, 6, 12), M.chrome); ring.position.set(0.016, 0.056, 0); ring.rotation.y = Math.PI / 2; g.add(ring);
  g.traverse(n => { if (n.isMesh) n.castShadow = true; });
  return g;
}

const BUILD = { ak47, m4a1, awp, deagle, shotgun, mp5, minigun, glock, usp };
export const GUN_KIND = { ar: ['ak47', 'm4a1'], sniper: ['awp', 'awp'], deagle: ['deagle', 'deagle'], pistol: ['glock', 'usp'], shotgun: ['shotgun', 'shotgun'], smg: ['mp5', 'mp5'], minigun: ['minigun', 'minigun'] };
export const KIND_CN = { ak47: 'AK-47', m4a1: 'M4A1', awp: 'AWP', deagle: '沙漠之鹰', glock: '格洛克', usp: 'USP 消音', shotgun: '霰弹枪', mp5: 'MP5', minigun: '加特林', knife: '匕首', he: '高爆手雷' };
// 真实长度（米）：录像里角色 1.74 米，按这个比例
export const KIND_LEN = { ak47: 0.88, m4a1: 0.86, awp: 1.15, deagle: 0.27, glock: 0.2, usp: 0.34, shotgun: 0.95, mp5: 0.62, minigun: 1.0 };
// 握把在全长的哪个位置（手握的位置）
export const KIND_GRIP = { ak47: 0.33, m4a1: 0.35, awp: 0.3, deagle: 0.15, glock: 0.15, usp: 0.1, shotgun: 0.33, mp5: 0.4, minigun: 0.07 };
export function gunKind(gun, team) { return (GUN_KIND[gun] || GUN_KIND.ar)[team]; }

// 造一把枪：返回 Group（枪管 +z，握把在原点附近），并带 muzzle / eject 节点
export function makeGun(kind) {
  const g = BUILD[kind]();
  const bb = new THREE.Box3().setFromObject(g);
  const len = bb.max.z - bb.min.z, s = KIND_LEN[kind] / len;
  const wrap = new THREE.Group(); wrap.add(g);
  g.scale.setScalar(s);
  // 握把放到原点：手的位置
  const gripU = bb.min.z + len * KIND_GRIP[kind];
  g.position.set(0, 0, -gripU * s);
  g.traverse(n => { if (n.isMesh) { n.castShadow = true; } });
  wrap.userData.kind = kind;
  return wrap;
}
