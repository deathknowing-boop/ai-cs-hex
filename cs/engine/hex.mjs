// 海克斯大乱斗模式（参考 CS2 创意工坊「海克斯大乱GO」和 GitHub 上的 CS2 回合修改器插件，卡名、数值是自己定的）
// 规则：第 1、2、4、6、8 回合开始前，每人从 3 张随机强化里选 1 张，效果整场永久叠加。
// 稀有度：1 白银 / 2 黄金 / 3 棱彩；越往后越容易出高稀有度，数字越来越离谱。
// 打开方式：new Sim({ config: { econ: true, hex: true } })（先赢 5 回合）
import { makeRng, hashSeed } from './sim.mjs';

export const PICK_ROUNDS = [1, 2, 4, 6, 8];
// 第四版（12-13，对照参考视频「同一张卡能升 I→II→III、数字越滚越大」）：前 5 回合每回合选、之后隔一回合选，一共 7 次
export const PICK_ROUNDS4 = [1, 2, 3, 4, 5, 7, 9];
export const pickRounds = (lv) => lv >= 4 ? PICK_ROUNDS4 : PICK_ROUNDS;
// 每个选卡回合：三种稀有度的权重
const TIER_W = { 1: [1, 0, 0], 2: [0.65, 0.35, 0], 4: [0.2, 0.6, 0.2], 6: [0, 0.55, 0.45], 8: [0, 0.4, 0.6] };
const TIER_W4 = { 1: [1, 0, 0], 2: [0.6, 0.4, 0], 3: [0.35, 0.55, 0.1], 4: [0.15, 0.6, 0.25], 5: [0.05, 0.55, 0.4], 7: [0, 0.5, 0.5], 9: [0, 0.4, 0.6] };
const tierW = (round, lv) => lv >= 4 ? TIER_W4[round] || TIER_W4[9] : TIER_W[round] || TIER_W[8];
// 能升级的卡：再抽到一次就升一级（最多 III），数值按下表走（第四版才有）
export const MAXLV = 3;
const UPG = {
  tank: { hp: [60, 150, 300] }, swift: { spd: [1.2, 1.35, 1.5] }, mag: { mag: [1.5, 2, 2.6] }, foot: { foot: [20, 40, 70] },
  steady: { spread: [0.6, 0.45, 0.32] }, leech: { leech: [0.25, 0.35, 0.5] }, regen: { regen: [8, 16, 30] }, reload: { reload: [0.5, 0.35, 0.22] },
  nade2: { nades: [2, 3, 5], nadeDmg: [1.4, 1.6, 1.85] }, headhunter: { head: [7, 9, 12] }, rof: { rof: [1.6, 1.85, 2.1] }, chicken: { chicken: [3, 6, 9] },
  octo: { octoDur: [8, 10, 12], octoHp: [200, 320, 480] }, armor: { armor: [0.1, 0.18, 0.28] },
};
export const canUpg = (k) => !!UPG[k];
export const lvOfAug = (list, k) => list.filter(a => a === k).length;
const UPG_TXT = {
  tank: (v) => `生命上限 +${v.hp}`, swift: (v) => `移动速度 +${Math.round(v.spd * 100 - 100)}%`, mag: (v) => `弹匣容量 +${Math.round(v.mag * 100 - 100)}%`,
  foot: (v) => `打中腿每发额外 +${v.foot} 伤害`, steady: (v) => `子弹散布 -${Math.round(100 - v.spread * 100)}%`, leech: (v) => `造成伤害的 ${Math.round(v.leech * 100)}% 转成自己的血`,
  regen: (v) => `3 秒没挨打，每秒回 ${v.regen} 血`, reload: (v) => `换弹时间 -${Math.round(100 - v.reload * 100)}%`, nade2: (v) => `每回合多 ${v.nades} 颗高爆雷，雷伤 +${Math.round(v.nadeDmg * 100 - 100)}%`,
  headhunter: (v) => `爆头伤害倍率 ×4 → ×${v.head}，散布 -25%`, rof: (v) => `射速 +${Math.round(v.rof * 100 - 100)}%`, chicken: (v) => `每回合放出 ${v.chicken} 只自爆小鸡冲向敌人（每只 28 伤害）`,
  armor: (v) => `受到的所有伤害 -${Math.round(v.armor * 100)}%`,
  octo: (v) => `每回合第一次看见敌人时爆种 ${v.octoDur} 秒：移速 ×1.5、射速 ×1.6、+${v.octoHp} 临时血；之后虚弱 3 秒`,
};
const upgVal = (k, L) => Object.fromEntries(Object.entries(UPG[k]).map(([f, a]) => [f, a[Math.min(MAXLV, L) - 1]]));
export const ROMAN = ['', 'I', 'II', 'III'];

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
  // —— 第四批（12-13，「越打越大」：命中、击杀叠层，整场保留；只在 config.hex4 打开时进卡池）——
  grow: { tier: 2, v4: true, name: '暴食成长', tag: '越打越大', icon: '🍖', desc: '子弹每命中敌人 +1 层、击杀 +6 层（整场保留，最多 80 层）：每层生命上限 +3、体型 +0.5%' },
  armor: { tier: 1, v4: true, name: '钢铁壁垒', tag: '全减伤', icon: '🧱', desc: '受到的所有伤害 -10%（可升级）' },
  giant: { tier: 3, v4: true, name: '巨像觉醒', tag: '杀一个大一圈', icon: '🗻', desc: '体型 ×1.15；每参与一次击杀 +1 层（整场保留，最多 6 层）：每层体型 +10%、生命上限 +60、伤害 +5%' },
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
// 第四版卡面说明（会升级的卡用 UPG_TXT 现算）
const DESC4 = {};
// L：这张卡升到第几级（第四版）；>1 时说明写升级后的累计数值
export const descOf = (k, big, lv = 1, L = 1) => lv >= 4 && UPG[k] ? UPG_TXT[k](upgVal(k, L)) : lv >= 4 && DESC4[k] ? DESC4[k] : descOf3(k, big, lv);
const descOf3 = (k, big, lv = 1) => lv >= 3 && DESC3[k] ? DESC3[k] : !big ? AUGS[k].desc : k === 'titan' ? AUGS[k].desc.replace('×1.35', '×1.6') : k === 'shrink' ? AUGS[k].desc.replace('35%', '50%') : AUGS[k].desc;
export const TIER_CN = { 1: '白银', 2: '黄金', 3: '棱彩' };

// 一个人身上所有强化合起来的属性
// big=true：5v5 起用的夸张体型（泰坦 ×1.6、缩小 ×0.5），老对局不传、保持 1.35 / 0.65，回放可复现
// lv>=3：12-13 平衡调整后的数值（300 局统计：缩小术 / 坦克引擎偏强，回归基本功 / 爆头 / 射速 / 音速偏弱），老对局不变
// st：第四版整场叠的层数 { grow: 暴食成长层数, giant: 巨像觉醒层数 }
export function modsOf(list, bonusHp = 0, big = false, lv = 1, st = null) {
  const V3 = lv >= 3, V4 = lv >= 4;
  const has = (k) => list.includes(k);
  const m = {
    hp: 100 + bonusHp, spd: 1, mag: 1, foot: 0, spread: 1, leech: 0, regen: 0, reload: 1, nades: 0, nadeDmg: 1, head: 4, rof: 1,
    streak: has('streak'), link: has('link'), chicken: has('chicken') ? 3 : 0, cluster: has('cluster'), revive: has('revive'), wall: has('wall'),
    scale: 1, last: has('last'), knifeOnly: has('basics'), knifeMul: 1, buddha: has('buddha'), boom: has('boom'),
    adren: has('adren'), nadegen: has('nadegen'), rabbit: has('rabbit'), sonar: has('sonar'), recycle: has('recycle'), dmg: 1,
    gravity: has('gravity'), magic: has('magic'), phoenix: has('phoenix'), octo: has('octo'), invis: has('invis'),
    march: has('march'), flashchain: has('flashchain'), leap: has('leap'), jjk: has('jjk'), grow: has('grow'), giant: has('giant'),
  };
  // 第四版：会升级的卡按等级取值，取完就从 list 里拿掉，下面的老写法不再重复算
  if (V4) {
    for (const k of Object.keys(UPG)) { const L = lvOfAug(list, k); if (!L) continue; const v = upgVal(k, L);
      if (k === 'tank') m.hp += v.hp; else if (k === 'nade2') { m.nades += v.nades; m.nadeDmg = v.nadeDmg; } else if (k === 'headhunter') { m.head = v.head; m.spread *= 0.75; } else if (k === 'swift') m.spd *= v.spd; else if (k === 'octo') { m.octoDur = v.octoDur; m.octoHp = v.octoHp; } else m[k === 'chicken' ? 'chicken' : Object.keys(v)[0]] = Object.values(v)[0]; }
    list = list.filter(k => !UPG[k]);
    const g = Math.min(80, st?.grow || 0), e = Math.min(6, st?.giant || 0);
    if (has('grow')) { m.hp += 3 * g; m.scale *= 1 + 0.005 * g; }
    if (has('giant')) { m.scale *= 1.15 * (1 + 0.1 * e); m.hp += 60 * e; m.dmg *= 1 + 0.05 * e; }
  }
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
  if (V4) m.scale = Math.max(0.45, Math.min(2.5, m.scale));   // 第四版层数能叠很高：封顶，不然地图卡不下
  return m;
}

// 每个角色偏好的强化（bot 选卡用；真实 AI 接进来以后换成模型自己选）
const LIKE = {
  sniper: ['giant', 'headhunter', 'steady', 'wall', 'revive', 'buddha', 'magic', 'invis', 'sonar', 'leap'],
  shotgun: ['armor', 'grow', 'giant', 'swift', 'basics', 'titan', 'leech', 'last', 'rof', 'sonic', 'octo', 'adren', 'rabbit', 'march', 'leap'],
  smg: ['grow', 'swift', 'leech', 'rof', 'mag', 'streak', 'rabbit', 'sonic', 'invis', 'octo', 'march', 'flashchain', 'jjk'],
  minigun: ['armor', 'grow', 'giant', 'mag', 'reload', 'titan', 'leech', 'tank', 'tankeng', 'recycle', 'phoenix', 'twineng', 'flashchain'],
  deagle: ['headhunter', 'steady', 'rof', 'streak', 'magic', 'jjk'],
  ar: ['grow', 'rof', 'headhunter', 'streak', 'steady', 'mag', 'magic', 'recycle', 'gravity', 'flashchain', 'jjk'],
};
const pickRng = (seed, round, id) => makeRng(hashSeed(seed, 'hex', round, id));

// 发 3 张卡：按本回合稀有度权重，各抽一张不重复、自己没有的
// v2=true：第二批卡也进池子（config.hex2）
// v：卡池版本（false/1 老卡；true/2 加第二批；3 再加第三批）
export const augKeys = (v) => { const lv = v === true ? 2 : v || 1; return Object.keys(AUGS).filter(a => AUGS[a].v4 ? lv >= 4 : AUGS[a].v3 ? lv >= 3 : AUGS[a].v2 ? lv >= 2 : true); };
// reroll：第几次刷新（0 = 原始发牌）；刷新后的牌换一个随机种子
export function dealOffer(seed, round, id, owned, v2 = false, reroll = 0) {
  const lv = v2 === true ? 2 : v2 || 1;
  const rng = reroll ? makeRng(hashSeed(seed, 'hexre', round, id, reroll)) : pickRng(seed, round, id), W = tierW(round, lv);
  const out = [], KEYS = augKeys(v2);
  // 第四版：已有、还没满级的可升级卡也能再发（= 升级），并且三张里至少有一张是升级（只要手里有能升的）
  const free = (a) => lv >= 4 ? (!owned.includes(a) || (UPG[a] && lvOfAug(owned, a) < MAXLV)) : !owned.includes(a);
  const ups = lv >= 4 ? [...new Set(owned)].filter(a => UPG[a] && lvOfAug(owned, a) < MAXLV) : [];
  for (let k = 0; k < 3; k++) {
    let r = rng() * (W[0] + W[1] + W[2]), tier = r < W[0] ? 1 : r < W[0] + W[1] ? 2 : 3;
    if (k === 2 && ups.length && !out.some(a => owned.includes(a)) && rng() < 0.7) { const c = ups.filter(a => !out.includes(a)); if (c.length) { out.push(c[Math.floor(rng() * c.length)]); continue; } }
    let pool = KEYS.filter(a => AUGS[a].tier === tier && free(a) && !out.includes(a));
    if (!pool.length) pool = KEYS.filter(a => free(a) && !out.includes(a));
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
    if (owned.includes(a)) s += 2.5 + lvOfAug(owned, a);   // 第四版：升级自己已有的卡（越高级越想凑满）
    if (s > bs) { bs = s; best = a; }
  }
  return best;
}
// 规则 bot 要不要刷新：手里还有刷新次数，而且这三张里既没有本回合能出的最高稀有度、也没有和自己枪搭的
export function botReroll(seed, round, id, gun, offer, left, lv = 3, owned = null) {
  if (left <= 0) return false;
  const W = tierW(round, lv), top = W[2] > 0 ? 3 : W[1] > 0 ? 2 : 1;
  const good = offer.some(a => AUGS[a].tier >= top || (LIKE[gun] || []).includes(a) || (owned || []).includes(a));
  return !good && pickRng(seed, round, id + 300)() < 0.85;
}
// 卡面分类（照参考视频「稀有度 / 分类」的写法）
export const CAT = {
  tank: '生存', regen: '生存', leech: '生存', revive: '生存', phoenix: '生存', recycle: '生存', link: '生存', buddha: '生存', titan: '生存', tankeng: '生存', grow: '成长', giant: '成长', armor: '生存', twineng: '生存',
  swift: '机动', rabbit: '机动', adren: '机动', sonic: '机动', march: '机动', leap: '机动', shrink: '机动',
  mag: '火力', foot: '火力', steady: '火力', reload: '火力', headhunter: '火力', rof: '火力', streak: '火力', last: '火力', magic: '火力', basics: '火力', octo: '火力',
  nade2: '投掷', cluster: '投掷', chicken: '投掷', gravity: '投掷', nadegen: '投掷', boom: '投掷',
  wall: '情报', sonar: '情报', invis: '情报', flashchain: '控制',
  all: '特殊', copy: '特殊', jjk: '特殊',
};
