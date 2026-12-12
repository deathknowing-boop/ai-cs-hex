// 海克斯大乱斗模式（参考 CS2 创意工坊「海克斯大乱GO」和 GitHub 上的 CS2 回合修改器插件，卡名、数值是自己定的）
// 规则：第 1、2、4、6、8 回合开始前，每人从 3 张随机强化里选 1 张，效果整场永久叠加。
// 稀有度：1 白银 / 2 黄金 / 3 棱彩；越往后越容易出高稀有度，数字越来越离谱。
// 打开方式：new Sim({ config: { econ: true, hex: true } })（先赢 5 回合）
import { makeRng, hashSeed } from './sim.mjs';

export const PICK_ROUNDS = [1, 2, 4, 6, 8];
// 每个选卡回合：三种稀有度的权重
const TIER_W = { 1: [1, 0, 0], 2: [0.65, 0.35, 0], 4: [0.2, 0.6, 0.2], 6: [0, 0.55, 0.45], 8: [0, 0.4, 0.6] };

// fx：在 modsOf 里怎么改属性
export const AUGS = {
  // —— 白银 ——
  tank: { tier: 1, name: '肉体强化', tag: '血量 +100', icon: '❤️', desc: '生命上限 +100' },
  swift: { tier: 1, name: '疾风步', tag: '跑得更快', icon: '👟', desc: '移动速度 +20%' },
  mag: { tier: 1, name: '子弹管够', tag: '弹匣加大', icon: '🔋', desc: '弹匣容量 +50%' },
  foot: { tier: 1, name: '修脚师傅', tag: '专打腿', icon: '🦶', desc: '打中腿每发额外 +20 伤害' },
  steady: { tier: 1, name: '稳如老狗', tag: '枪更准', icon: '🎯', desc: '子弹散布 -35%' },
  leech: { tier: 1, name: '吸血鬼', tag: '打人回血', icon: '🧛', desc: '造成伤害的 25% 转成自己的血' },
  regen: { tier: 1, name: '再生', tag: '脱战回血', icon: '🌿', desc: '3 秒没挨打，每秒回 8 血' },
  reload: { tier: 1, name: '快手换弹', tag: '秒换弹', icon: '⚡', desc: '换弹时间 -50%' },
  nade2: { tier: 1, name: '雷神之锤', tag: '多两颗雷', icon: '💣', desc: '每回合多 2 颗高爆雷，雷伤 +30%' },
  // —— 黄金 ——
  headhunter: { tier: 2, name: '爆头专家', tag: '爆头 ×6', icon: '💀', desc: '爆头伤害倍率 ×4 → ×6' },
  rof: { tier: 2, name: '狂暴扳机', tag: '射速 +45%', icon: '🔥', desc: '射速 +45%' },
  streak: { tier: 2, name: '连斩', tag: '越杀越疼', icon: '⚔️', desc: '每次击杀伤害 +8%，最多 8 层，整场保留' },
  link: { tier: 2, name: '生命链接', tag: '和队友叠血', icon: '🔗', desc: '自己和最近的队友每 10 秒 +30 生命上限' },
  chicken: { tier: 2, name: '爆破小鸡', tag: '放自爆小鸡', icon: '🐔', desc: '每回合放出 3 只小鸡，分头冲到敌人脚下自爆（每只 38 伤害）' },
  cluster: { tier: 2, name: '子母雷', tag: '雷会分裂', icon: '🎆', desc: '多 1 颗雷；手雷炸开后再分裂成 3 颗小雷' },
  revive: { tier: 2, name: '复活甲', tag: '倒地复活', icon: '👼', desc: '每回合第一次倒下，3 秒后原地复活（60 血）' },
  wall: { tier: 2, name: '透视眼', tag: '穿墙透视', icon: '👁️', desc: '每回合前 12 秒看穿墙壁，全队共享' },
  shrink: { tier: 2, name: '缩小术', tag: '变小难打', icon: '🐜', desc: '身体缩小 35%（更难打中），生命上限 -30' },
  last: { tier: 2, name: '背水一战', tag: '残血暴走', icon: '🩸', desc: '血量低于 35% 时伤害 ×1.5、移速 ×1.3' },
  // —— 棱彩 ——
  basics: { tier: 3, name: '回归基本功', tag: '只拿刀·狂暴', icon: '🔪', desc: '只能用刀；生命上限 +250，移速 +45%，刀伤 ×2' },
  titan: { tier: 3, name: '泰坦巨人', tag: '变成巨人', icon: '🗿', desc: '体型 ×1.35，生命上限 +350，移速 -12%' },
  buddha: { tier: 3, name: '不动明王', tag: '只怕爆头', icon: '🛕', desc: '只有爆头能真正打疼你：其他部位伤害 -85%' },
  boom: { tier: 3, name: '同归于尽', tag: '死了就自爆', icon: '💥', desc: '倒下时原地爆炸：半径 6 米，180 伤害' },
  all: { tier: 3, name: '我全都要', tag: '再抽两张', icon: '🎁', desc: '立刻再拿两张随机黄金强化' },
  copy: { tier: 3, name: '抄袭大师', tag: '抄对面一张', icon: '🪞', desc: '复制对面一张强化（自己没有的）' },
};
// 卡面说明：开了夸张体型（bigSize）时，泰坦 / 缩小术的数字跟着改
export const descOf = (k, big) => !big ? AUGS[k].desc : k === 'titan' ? AUGS[k].desc.replace('×1.35', '×1.6') : k === 'shrink' ? AUGS[k].desc.replace('35%', '50%') : AUGS[k].desc;
export const TIER_CN = { 1: '白银', 2: '黄金', 3: '棱彩' };

// 一个人身上所有强化合起来的属性
// big=true：5v5 起用的夸张体型（泰坦 ×1.6、缩小 ×0.5），老对局不传、保持 1.35 / 0.65，回放可复现
export function modsOf(list, bonusHp = 0, big = false) {
  const has = (k) => list.includes(k);
  const m = {
    hp: 100 + bonusHp, spd: 1, mag: 1, foot: 0, spread: 1, leech: 0, regen: 0, reload: 1, nades: 0, nadeDmg: 1, head: 4, rof: 1,
    streak: has('streak'), link: has('link'), chicken: has('chicken') ? 3 : 0, cluster: has('cluster'), revive: has('revive'), wall: has('wall'),
    scale: 1, last: has('last'), knifeOnly: has('basics'), knifeMul: 1, buddha: has('buddha'), boom: has('boom'),
  };
  if (has('tank')) m.hp += 100;
  if (has('swift')) m.spd *= 1.2;
  if (has('mag')) m.mag = 1.5;
  if (has('foot')) m.foot = 20;
  if (has('steady')) m.spread = 0.65;
  if (has('leech')) m.leech = 0.25;
  if (has('regen')) m.regen = 8;
  if (has('reload')) m.reload = 0.5;
  if (has('nade2')) { m.nades += 2; m.nadeDmg = 1.3; }
  if (has('cluster')) m.nades += 1;
  if (has('headhunter')) m.head = 6;
  if (has('rof')) m.rof = 1.45;
  if (has('shrink')) { m.scale *= big ? 0.5 : 0.65; m.hp -= 30; }
  if (has('basics')) { m.hp += 250; m.spd *= 1.45; m.knifeMul = 2; }
  if (has('titan')) { m.scale *= big ? 1.6 : 1.35; m.hp += 350; m.spd *= 0.88; }
  return m;
}

// 每个角色偏好的强化（bot 选卡用；真实 AI 接进来以后换成模型自己选）
const LIKE = {
  sniper: ['headhunter', 'steady', 'wall', 'revive', 'buddha'],
  shotgun: ['swift', 'basics', 'titan', 'leech', 'last', 'rof'],
  smg: ['swift', 'leech', 'rof', 'mag', 'streak'],
  minigun: ['mag', 'reload', 'titan', 'leech', 'tank'],
  deagle: ['headhunter', 'steady', 'rof', 'streak'],
  ar: ['rof', 'headhunter', 'streak', 'steady', 'mag'],
};
const pickRng = (seed, round, id) => makeRng(hashSeed(seed, 'hex', round, id));

// 发 3 张卡：按本回合稀有度权重，各抽一张不重复、自己没有的
export function dealOffer(seed, round, id, owned) {
  const rng = pickRng(seed, round, id), W = TIER_W[round] || TIER_W[8];
  const out = [];
  for (let k = 0; k < 3; k++) {
    let r = rng() * (W[0] + W[1] + W[2]), tier = r < W[0] ? 1 : r < W[0] + W[1] ? 2 : 3;
    let pool = Object.keys(AUGS).filter(a => AUGS[a].tier === tier && !owned.includes(a) && !out.includes(a));
    if (!pool.length) pool = Object.keys(AUGS).filter(a => !owned.includes(a) && !out.includes(a));
    out.push(pool[Math.floor(rng() * pool.length)]);
  }
  return out;
}
// 规则 bot 选卡：稀有度 + 和自己枪的搭配 + 一点随机；回归基本功只给霰弹 / 冲锋枪这种近战角色高分
export function botPick(seed, round, id, gun, offer, owned) {
  const rng = pickRng(seed, round, id + 100);
  let best = offer[0], bs = -1e9;
  for (const a of offer) {
    let s = AUGS[a].tier * 3 + rng() * 3;
    if ((LIKE[gun] || []).includes(a)) s += 3;
    if (a === 'basics' && !['shotgun', 'smg'].includes(gun)) s -= 4;
    if (a === 'shrink' && gun === 'minigun') s -= 2;
    if (a === 'buddha' && owned.includes('shrink')) s += 2;
    if (s > bs) { bs = s; best = a; }
  }
  return best;
}
