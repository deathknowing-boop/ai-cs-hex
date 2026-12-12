// CS 模式数值：参照 CS 的手感（100 血、爆头 ×4、跑打不准、急停、连发后坐力、被打减速），不用技能。
export const RULES = {
  tick: 0.05,            // 20 tick/秒
  roundTime: 75,         // 每回合 75 秒，到时存活多的一方赢（再比总血量）
  winRounds: 4,          // 先赢 4 回合（Bo7）
  hp: 100,
  radius: 0.36,
  eye: 1.58,             // 眼睛高度（开枪、视线都从这里出）
  accel: 38,             // 加速度 m/s²
  friction: 32,          // 松开方向键后的减速 m/s²（急停 ≈0.13 秒）
  walkMult: 0.52,        // Shift 静步：速度 ×0.52，没有脚步声
  hearRange: 14,         // 跑动脚步声能被听见的距离
  spotDelay: 0.2,        // bot 看见新敌人要 0.2 秒反应（真人自己有反应时间）
  turnRate: 11,          // bot 转视角最快 11 弧度/秒（真人鼠标不限）
  flickErr: 0.09,        // bot 每转 1 弧度留下 0.09 弧度的瞄准误差，按 0.16 秒衰减
  flickTau: 0.16,
  wobble: 0.009,         // bot 手抖（弧度，标准差）：10 米外爆头大约一半打得中，远了只能打身子
  wobbleTau: 0.3,
  tagTime: 0.4,          // 被子弹打中后减速（CS 的 tagging）
  tagMult: 0.45,
  falloffEvery: 10,      // 每 10 米乘一次 falloff
};

// 命中部位：站立时的碰撞体（竖圆柱 + 头部球）
export const HITBOX = {
  legs: { y0: 0, y1: 0.86, r: 0.17, mult: 0.75 },
  body: { y0: 0.86, y1: 1.44, r: 0.23, mult: 1 },
  head: { y: 1.6, r: 0.13, mult: 4 },
};

// 后坐力表：第 n 发相对准星的偏移（弧度，[水平, 竖直向上]）。停火 0.32 秒后回到第一发。
const AK = [[0, 0], [0, 0.006], [0.001, 0.014], [-0.002, 0.024], [0.002, 0.034], [-0.003, 0.044], [0.004, 0.053], [0.009, 0.06], [0.016, 0.065],
  [0.022, 0.067], [0.018, 0.069], [0.008, 0.07], [-0.006, 0.071], [-0.02, 0.071], [-0.03, 0.071], [-0.034, 0.072], [-0.03, 0.073], [-0.018, 0.073],
  [-0.004, 0.074], [0.01, 0.074], [0.022, 0.075], [0.03, 0.075], [0.026, 0.076], [0.014, 0.076], [0, 0.077], [-0.014, 0.077], [-0.024, 0.077], [-0.026, 0.078], [-0.018, 0.078], [-0.006, 0.078]];

export const WEAPONS = {
  ar: {
    name: '步枪', dmg: 36, pellets: 1, interval: 0.1, mag: 30, reload: 2.4, speed: 4.3, falloff: 0.98,
    spread: 0.0055,         // 站定第一发的散布（弧度，均匀圆盘半径；50 米外一枪爆头靠运气）
    moveSpread: 0.085,      // 满速跑动的额外散布
    recoil: AK, recoilReset: 0.32, sprayInacc: 0.0011, // 连发越久越散（每发 +0.0011）
  },
  sniper: {
    name: '狙击枪', dmg: 115, pellets: 1, interval: 1.45, mag: 5, reload: 3.4, speed: 3.9, falloff: 0.99,
    spread: 0.0012, moveSpread: 0.16, settle: 0.5, noscope: 0.16, steady: 0.45, // steady：bot 手抖倍数（开镜更稳） // 停稳 0.22 秒才准；刚停下时额外散布线性消失
    recoil: [[0, 0]], recoilReset: 0, sprayInacc: 0,
  },
  smg: {
    // 冲锋枪（参照 MP9）：伤害低、射速快、跑着打也比较准，近战冲脸用
    name: '冲锋枪', dmg: 32, pellets: 1, interval: 0.075, mag: 30, reload: 2.1, speed: 5.1, falloff: 0.8,
    spread: 0.007, moveSpread: 0.014, steady: 0.8, recoil: AK.map(([a, b]) => [a * 0.6, b * 0.55]), recoilReset: 0.25, sprayInacc: 0.0008,
  },
  deagle: {
    // 沙漠之鹰：一枪 62，爆头一枪死；射速慢、后坐力大，连点第二枪就飘，跑着打基本不中
    name: '沙漠之鹰', dmg: 62, pellets: 1, interval: 0.2, mag: 7, reload: 2.2, speed: 4.6, falloff: 0.86,
    spread: 0.0035, moveSpread: 0.11, steady: 0.8,
    recoil: [[0, 0], [0.003, 0.026], [-0.007, 0.06], [0.009, 0.08], [-0.006, 0.09], [0.008, 0.095], [0, 0.1]], recoilReset: 0.28, sprayInacc: 0.008,
  },
  minigun: {
    // 加特林：要先转 0.45 秒才出子弹，转起来一秒 20 发；子弹散、扛着走得慢，适合架在路口压人
    name: '加特林', dmg: 22, pellets: 1, interval: 0.05, mag: 120, reload: 5, speed: 3.6, falloff: 0.9,
    spread: 0.011, moveSpread: 0.05, steady: 0.9, spinUp: 0.45, spinMove: 0.6,
    recoil: AK.map(([a, b]) => [a * 0.3, b * 0.22]), recoilReset: 0.3, sprayInacc: 0.0003,
  },
  pistol: {
    // 手枪局的默认手枪（T 方格洛克、CT 方 USP）：一枪 30、爆头 120 一枪死；跑着打还算准，连点第 3 发开始飘
    name: '手枪', dmg: 30, pellets: 1, interval: 0.15, mag: 15, reload: 2.2, speed: 5.0, falloff: 0.85,
    spread: 0.004, moveSpread: 0.045, steady: 0.85,
    recoil: [[0, 0], [0.002, 0.012], [-0.003, 0.024], [0.004, 0.034], [-0.004, 0.042], [0.005, 0.05], [-0.005, 0.056], [0.004, 0.06]], recoilReset: 0.25, sprayInacc: 0.003,
  },
  shotgun: {
    name: '霰弹枪', dmg: 24, pellets: 10, interval: 0.7, mag: 7, reload: 2.8, speed: 4.8, falloff: 0.86, steady: 0.8,
    spread: 0.029, moveSpread: 0.02, recoil: [[0, 0]], recoilReset: 0, sprayInacc: 0, falloffEvery: 5,
  },
};

// 所有人都有：匕首（贴身用，背刺一刀死）和一颗高爆手雷（每回合一颗）
export const KNIFE = { dmg: 55, back: 180, range: 1.7, arc: 0.9, cd: 0.6, hold: 0.75, runMult: 1.15 };
export const NADE = { count: 1, range: 22, speed: 15, fuse: 1.6, radius: 6.5, dmg: 92, hold: 0.55 };
// 跳：起跳 4.6 m/s，落地约 0.7 秒；空中开枪极不准。蹲：移动 ×0.36，散布 ×0.7，人矮 0.48 米
export const MOVE = { jumpV: 4.6, gravity: 13, airSpread: 0.22, crouchMult: 0.36, crouchSpread: 0.7, crouchTime: 0.2, crouchDrop: 0.48 };

// 角色：只决定模型和枪，没有技能（CS 模式先拼枪法和站位）
export const CHARS = {
  feiyu: { name: '大肥鱼', brand: 'DeepSeek', gun: 'ar' },
  gpt: { name: 'GPT', brand: 'OpenAI', gun: 'ar' },
  claude: { name: 'Claude', brand: 'Anthropic', gun: 'ar' },
  grok: { name: 'Grok', brand: 'xAI', gun: 'shotgun' },
  gemini: { name: '哈基米', brand: 'Gemini', gun: 'ar' },
  kimi: { name: 'Kimi', brand: 'Moonshot', gun: 'sniper' },
  glm: { name: 'GLM', brand: '智谱', gun: 'minigun' },
  qwen: { name: '千问', brand: '阿里', gun: 'deagle' },
  minimax: { name: 'MiniMax', brand: 'MiniMax', gun: 'smg' },
  doubao: { name: '豆包', brand: '字节', gun: 'ar' },
};

// 经济（参照 CS2）：开局每人 $800 拿手枪；击杀、赢回合、输回合补偿挣钱；活下来的人保留枪和手雷
// 打开方式：new Sim({ config: { econ: true } })；不开就是老规则（每人固定拿招牌枪、每回合送一颗雷）
export const ECON = {
  start: 800, max: 16000,
  price: { pistol: 0, deagle: 700, shotgun: 1050, smg: 1250, minigun: 1700, ar: 2700, sniper: 4750 },
  nade: 300,
  kill: { pistol: 300, deagle: 300, ar: 300, minigun: 300, smg: 600, shotgun: 900, sniper: 100, knife: 1500, he: 300 },
  win: 3250,
  lossBase: 1400, lossStep: 500, lossMax: 3400,
  ecoBelow: 2000,   // 全队平均钱少于这个数、又不是生死局：经济局（不买枪，存钱）
};

// 经典竞技（爆破模式）：T 带包进 A / B 点下包，CT 守点、回防拆包；上下半场换边（参照 CS2，时间按这张小图缩短）
// 打开方式：new Sim({ config: { econ: true, bomb: true, map: 'dust' } })；不开就是老的「全歼 / 时间到比人数」规则
export const BOMB = {
  roundTime: 95,      // 回合时长（没下包到时间 = CT 赢）
  half: 4,            // 每半场 4 回合，第 5 回合换边、重新手枪局；先赢 5 回合
  win: 5,
  plant: 3.2,         // 下包要站着不动 3.2 秒
  timer: 30,          // 下包后 30 秒爆炸
  defuse: 10, kitDefuse: 5, kit: 400,   // 拆包 10 秒，带拆弹器 5 秒（$400）
  radius: 13, dmg: 520,                 // 爆炸：半径 13 米内按距离衰减
  pickR: 1.1, useR: 1.3,                // 捡包、拆包距离
  reward: { tBomb: 3500, ctDefuse: 3500, plant: 800 },
  // 经典模式的枪：只有狙击手买大狙，其余人都买步枪（AK / M4）；钱不够再退到冲锋枪 / 霰弹 / 沙鹰
  gun: (g) => ['sniper', 'shotgun', 'smg'].includes(g) ? g : 'ar',   // 12-12：狙击手、霰弹、冲锋枪选手保留招牌枪，其余买步枪
};

// 12-12 经典爆破的选手风格（只在 bomb 模式生效）：m 覆盖到单位属性上（同 hex.mjs modsOf 的字段），tag/desc 给片子和战术板用
export const STYLE = {
  feiyu:   { tag: '全能步枪手', desc: '步枪更准（散布 -15%）', m: { spread: 0.85 } },
  doubao:  { tag: '突破手', desc: '移速 +12%、血量 120', m: { spd: 1.12, hp: 120 } },
  qwen:    { tag: '爆头机器', desc: '爆头伤害 ×1.25', m: { head: 5 } },
  glm:     { tag: '火力压制', desc: '射速 +20%、弹匣 +40%', m: { rof: 1.2, mag: 1.4 } },
  grok:    { tag: '近身猎手', desc: '霰弹枪、移速 +12%、射速 +30%', m: { spd: 1.12, rof: 1.3, mag: 1.5 } },
  gpt:     { tag: '稳健补枪', desc: '换弹快 30%、散布 -8%', m: { reload: 0.7, spread: 0.92 } },
  claude:  { tag: '残局大师', desc: '血量低于 35%：伤害 ×1.5、移速 ×1.3', m: { last: true } },
  gemini:  { tag: '道具大师', desc: '多带 1 颗雷、雷伤 ×1.4', m: { nades: 1, nadeDmg: 1.4 } },
  kimi:    { tag: '狙击手', desc: 'AWP 一枪一个', m: {} },
  minimax: { tag: '冲锋枪游击', desc: '冲锋枪 + 移速 +8%', m: { spd: 1.08 } },
};
