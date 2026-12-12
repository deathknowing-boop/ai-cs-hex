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
  tank: { tier: 1, name: '肉体强化', tag: '血量加厚', icon: '❤️', desc: '生命上限 +100' },
  swift: { tier: 1, name: '疾风步', tag: '跑得更快', icon: '👟', desc: '移动速度 +20%' },
  mag: { tier: 1, name: '子弹管够', tag: '弹匣加大', icon: '🔋', desc: '弹匣容量 +50%' },
  foot: { tier: 1, name: '修脚师傅', tag: '专打腿', icon: '🦶', desc: '打中腿每发额外 +20 伤害' },
  steady: { tier: 1, name: '稳如老狗', tag: '枪更准', icon: '🎯', desc: '子弹散布 -35%' },
  leech: { tier: 1, name: '吸血鬼', tag: '打人回血', icon: '🧛', desc: '造成伤害的 25% 转成自己的血' },
  regen: { tier: 1, name: '再生', tag: '脱战回血', icon: '🌿', desc: '3 秒没挨打，每秒回 8 血' },
  reload: { tier: 1, name: '快手换弹', tag: '秒换弹', icon: '⚡', desc: '换弹时间 -50%' },
  nade2: { tier: 1, name: '雷神之锤', tag: '多两颗雷', icon: '💣', desc: '每回合多 2 颗高爆雷，雷伤 +30%' },
  // —— 黄金 ——
  headhunter: { tier: 2, name: '爆头专家', tag: '爆头加倍', icon: '💀', desc: '爆头伤害倍率 ×4 → ×6' },
  rof: { tier: 2, name: '狂暴扳机', tag: '射速飙升', icon: '🔥', desc: '射速 +45%' },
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
  // —— 第二批（12-13，对照参考视频补的；只在 config.hex2 打开时进卡池，老对局不变）——
  adren: { tier: 1, v2: true, name: '肾上腺素', tag: '残血加速', icon: '💉', desc: '血量低于 50 时移速 +35%' },
  nadegen: { tier: 1, v2: true, name: '军火补给', tag: '每 10 秒一颗雷', icon: '📦', desc: '每 10 秒白送一颗高爆雷（最多攒 3 颗）' },
  rabbit: { tier: 1, v2: true, name: '狡兔', tag: '越杀越快', icon: '🐇', desc: '每次击杀移速 +6%，没有上限，整场保留' },
  sonar: { tier: 1, v2: true, name: '声呐脉冲', tag: '定时报点', icon: '📡', desc: '每 6 秒标出离你最近的敌人 1.5 秒（全队看得见）' },
  recycle: { tier: 2, v2: true, name: '战地回收', tag: '杀人加血上限', icon: '♻️', desc: '每次击杀回 35 血，并且生命上限 +35（整场保留）' },
  tankeng: { tier: 2, v2: true, name: '坦克引擎', tag: '变大变猛', icon: '🚂', desc: '生命上限 +160、体型 ×1.3；伤害 +25%，移速 -10%' },
  gravity: { tier: 2, v2: true, name: '重力井', tag: '雷把人吸过来', icon: '🌀', desc: '多 1 颗雷；手雷炸开后 1.2 秒内把 8 米内的敌人吸向中心' },
  magic: { tier: 2, v2: true, name: '魔法子弹', tag: '子弹会拐弯', icon: '🪄', desc: '每第 2 发子弹自动追踪看得见的最近敌人' },
  phoenix: { tier: 3, v2: true, name: '凤凰核心', tag: '浴火重生', icon: '🔥', desc: '第一次倒下 2 秒后原地满血复活，起身火浪烧 9 米内敌人 45，脚下火圈再烧 3 秒' },
  octo: { tier: 3, v2: true, name: '八门遁甲', tag: '爆种 6 秒', icon: '🈴', desc: '每回合第一次看见敌人时爆种 6 秒：移速 ×1.5、射速 ×1.6、+100 临时血；之后虚弱 5 秒（移速 ×0.7、受伤 ×1.4）' },
  sonic: { tier: 3, v2: true, name: '音速', tag: '移速拉满', icon: '💨', desc: '移速 ×1.8' },
  invis: { tier: 3, v2: true, name: '隐身', tag: '看不见我', icon: '👻', desc: '不开枪时隐身：5 米外的敌人看不见你；开枪后现形 1.2 秒' },
  // —— 第三批（12-13，参考视频里还缺的几张；只在 config.hex3 打开时进卡池）——
  march: { tier: 1, v3: true, name: '强行军', tag: '越跑越快', icon: '🥾', desc: '每跑 40 米移速 +4%（最多 +60%），整场保留' },
  flashchain: { tier: 2, v3: true, name: '闪光连锁', tag: '打中就致盲', icon: '💫', desc: '子弹打中敌人时闪光致盲 1.5 秒（枪乱飘），并传给 7 米内另一个敌人；每 3 秒一次' },
  leap: { tier: 2, v3: true, name: '腾空', tag: '空中无敌', icon: '🦘', desc: '人在空中时不受伤害；挨打时自动起跳（冷却 2.5 秒）' },
  twineng: { tier: 3, v3: true, name: '双引擎过载', tag: '坦克 + 缩小', icon: '⚙️', desc: '立刻获得坦克引擎和缩小术：血厚伤害高，身体反而变小' },
  jjk: { tier: 3, v3: true, name: '咒灵操术', tag: '杀谁吸谁', icon: '👹', desc: '每击杀一个敌人，立刻吸收他身上一张你没有的海克斯（每回合最多 2 张）' },
};
// 每人整场能刷新几次卡（第三批起）
export const REROLLS = 2;
// 卡面说明：开了夸张体型（bigSize）时，泰坦 / 缩小术的数字跟着改
const DESC3 = {
  headhunter: '爆头伤害倍率 ×4 → ×7，枪也更稳（散布 -25%）', rof: '射速 +60%', shrink: '身体缩小 38%（更难打中），生命上限 -50',
  basics: '只能用刀；生命上限 +500，移速 +75%，刀伤 ×3',
  tank: '生命上限 +60', wall: '每回合前 18 秒看穿墙壁，全队共享', cluster: '多 2 颗雷；手雷炸开后再分裂成 3 颗小雷', titan: '体型 ×1.6，生命上限 +220，移速 -12%',
  twineng: '立刻获得坦克引擎和缩小术，并额外 +80 血、伤害 +10%：血厚伤害高，身体反而变小',
  chicken: '每回合放出 3 只小鸡，分头冲到敌人脚下自爆（每只 28 伤害）', invis: '不开枪时隐身：4 米外的敌人看不见你；开枪后只现形 0.8 秒', tankeng: '生命上限 +130、体型 ×1.3；伤害 +15%，移速 -10%',
  gravity: '多 2 颗雷、雷伤 +40%；手雷炸开后 1.2 秒内把 8 米内的敌人狠狠吸向中心', sonic: '移速 ×1.8，生命上限 +80，跑动开枪更准',
  link: '自己和最近的队友每 10 秒 +8 生命上限', sonar: '每 4 秒标出离你最近的敌人 2 秒（全队看得见），被标记的人挨全队的打 +20%',
  phoenix: '第一次倒下 2 秒后原地满血复活，起身火浪烧 12 米内敌人 80，脚下火圈再烧 4 秒',
  octo: '每回合第一次看见敌人时爆种 8 秒：移速 ×1.5、射速 ×1.6、+200 临时血；之后虚弱 3 秒',
  boom: '倒下时原地爆炸：半径 7.5 米，300 伤害', copy: '复制对面两张强化（自己没有的）', streak: '每次击杀伤害 +10%，最多 8 层，整场保留',
  leap: '人在空中时不受伤害；挨打时自动高高跳起（冷却 1.6 秒）', march: '每跑 30 米移速 +5%（最多 +60%），整场保留',
};
export const descOf = (k, big, lv = 1) => lv >= 3 && DESC3[k] ? DESC3[k] : !big ? AUGS[k].desc : k === 'titan' ? AUGS[k].desc.replace('×1.35', '×1.6') : k === 'shrink' ? AUGS[k].desc.replace('35%', '50%') : AUGS[k].desc;
export const TIER_CN = { 1: '白银', 2: '黄金', 3: '棱彩' };

// 一个人身上所有强化合起来的属性
// big=true：5v5 起用的夸张体型（泰坦 ×1.6、缩小 ×0.5），老对局不传、保持 1.35 / 0.65，回放可复现
// lv>=3：12-13 平衡调整后的数值（300 局统计：缩小术 / 坦克引擎偏强，回归基本功 / 爆头 / 射速 / 音速偏弱），老对局不变
export function modsOf(list, bonusHp = 0, big = false, lv = 1) {
  const V3 = lv >= 3;
  const has = (k) => list.includes(k);
  const m = {
    hp: 100 + bonusHp, spd: 1, mag: 1, foot: 0, spread: 1, leech: 0, regen: 0, reload: 1, nades: 0, nadeDmg: 1, head: 4, rof: 1,
    streak: has('streak'), link: has('link'), chicken: has('chicken') ? 3 : 0, cluster: has('cluster'), revive: has('revive'), wall: has('wall'),
    scale: 1, last: has('last'), knifeOnly: has('basics'), knifeMul: 1, buddha: has('buddha'), boom: has('boom'),
    adren: has('adren'), nadegen: has('nadegen'), rabbit: has('rabbit'), sonar: has('sonar'), recycle: has('recycle'), dmg: 1,
    gravity: has('gravity'), magic: has('magic'), phoenix: has('phoenix'), octo: has('octo'), invis: has('invis'),
    march: has('march'), flashchain: has('flashchain'), leap: has('leap'), jjk: has('jjk'),
  };
  if (has('tank')) m.hp += V3 ? 60 : 100;
  if (has('swift')) m.spd *= 1.2;
  if (has('mag')) m.mag = 1.5;
  if (has('foot')) m.foot = 20;
  if (has('steady')) m.spread = 0.65;
  if (has('leech')) m.leech = 0.25;
  if (has('regen')) m.regen = 8;
  if (has('reload')) m.reload = 0.5;
  if (has('nade2')) { m.nades += 2; m.nadeDmg = 1.3; }
  if (has('cluster')) m.nades += V3 ? 2 : 1;
  if (has('headhunter')) { m.head = V3 ? 7 : 6; if (V3) m.spread *= 0.75; }
  if (has('rof')) m.rof = V3 ? 1.6 : 1.45;
  if (has('shrink')) { m.scale *= big ? (V3 ? 0.62 : 0.5) : 0.65; m.hp -= V3 ? 50 : 30; }
  if (has('basics')) { m.hp += V3 ? 500 : 250; m.spd *= V3 ? 1.75 : 1.45; m.knifeMul = V3 ? 3 : 2; }
  if (has('titan')) { m.scale *= big ? 1.6 : 1.35; m.hp += V3 ? 220 : 350; m.spd *= 0.88; }
  if (has('tankeng')) { m.hp += V3 ? 130 : 160; m.scale *= 1.3; m.dmg *= V3 ? 1.15 : 1.25; m.spd *= 0.9; }
  if (has('gravity')) { m.nades += V3 ? 2 : 1; if (V3) m.nadeDmg *= 1.4; }
  if (has('twineng') && V3) { m.hp += 80; m.dmg *= 1.1; }
  if (has('sonic')) { m.spd *= 1.8; if (V3) { m.hp += 80; m.spread *= 0.8; } }
  return m;
}

// 每个角色偏好的强化（bot 选卡用；真实 AI 接进来以后换成模型自己选）
const LIKE = {
  sniper: ['headhunter', 'steady', 'wall', 'revive', 'buddha', 'magic', 'invis', 'sonar', 'leap'],
  shotgun: ['swift', 'basics', 'titan', 'leech', 'last', 'rof', 'sonic', 'octo', 'adren', 'rabbit', 'march', 'leap'],
  smg: ['swift', 'leech', 'rof', 'mag', 'streak', 'rabbit', 'sonic', 'invis', 'octo', 'march', 'flashchain', 'jjk'],
  minigun: ['mag', 'reload', 'titan', 'leech', 'tank', 'tankeng', 'recycle', 'phoenix', 'twineng', 'flashchain'],
  deagle: ['headhunter', 'steady', 'rof', 'streak', 'magic', 'jjk'],
  ar: ['rof', 'headhunter', 'streak', 'steady', 'mag', 'magic', 'recycle', 'gravity', 'flashchain', 'jjk'],
};
const pickRng = (seed, round, id) => makeRng(hashSeed(seed, 'hex', round, id));

// 发 3 张卡：按本回合稀有度权重，各抽一张不重复、自己没有的
// v2=true：第二批卡也进池子（config.hex2）
// v：卡池版本（false/1 老卡；true/2 加第二批；3 再加第三批）
export const augKeys = (v) => { const lv = v === true ? 2 : v || 1; return Object.keys(AUGS).filter(a => AUGS[a].v3 ? lv >= 3 : AUGS[a].v2 ? lv >= 2 : true); };
// reroll：第几次刷新（0 = 原始发牌）；刷新后的牌换一个随机种子
export function dealOffer(seed, round, id, owned, v2 = false, reroll = 0) {
  const rng = reroll ? makeRng(hashSeed(seed, 'hexre', round, id, reroll)) : pickRng(seed, round, id), W = TIER_W[round] || TIER_W[8];
  const out = [], KEYS = augKeys(v2);
  for (let k = 0; k < 3; k++) {
    let r = rng() * (W[0] + W[1] + W[2]), tier = r < W[0] ? 1 : r < W[0] + W[1] ? 2 : 3;
    let pool = KEYS.filter(a => AUGS[a].tier === tier && !owned.includes(a) && !out.includes(a));
    if (!pool.length) pool = KEYS.filter(a => !owned.includes(a) && !out.includes(a));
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
    if (a === 'invis' && owned.includes('basics')) s += 3;
    if (a === 'sonic' && owned.includes('basics')) s += 2;
    if (s > bs) { bs = s; best = a; }
  }
  return best;
}
// 规则 bot 要不要刷新：手里还有刷新次数，而且这三张里既没有本回合能出的最高稀有度、也没有和自己枪搭的
export function botReroll(seed, round, id, gun, offer, left) {
  if (left <= 0) return false;
  const W = TIER_W[round] || TIER_W[8], top = W[2] > 0 ? 3 : W[1] > 0 ? 2 : 1;
  const good = offer.some(a => AUGS[a].tier >= top || (LIKE[gun] || []).includes(a));
  return !good && pickRng(seed, round, id + 300)() < 0.85;
}
// 卡面分类（照参考视频「稀有度 / 分类」的写法）
export const CAT = {
  tank: '生存', regen: '生存', leech: '生存', revive: '生存', phoenix: '生存', recycle: '生存', link: '生存', buddha: '生存', titan: '生存', tankeng: '生存', twineng: '生存',
  swift: '机动', rabbit: '机动', adren: '机动', sonic: '机动', march: '机动', leap: '机动', shrink: '机动',
  mag: '火力', foot: '火力', steady: '火力', reload: '火力', headhunter: '火力', rof: '火力', streak: '火力', last: '火力', magic: '火力', basics: '火力', octo: '火力',
  nade2: '投掷', cluster: '投掷', chicken: '投掷', gravity: '投掷', nadegen: '投掷', boom: '投掷',
  wall: '情报', sonar: '情报', invis: '情报', flashchain: '控制',
  all: '特殊', copy: '特殊', jjk: '特殊',
};
