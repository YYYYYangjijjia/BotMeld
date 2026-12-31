// Pure data shared with the studio. Keep the initial quick picks in order.
// Art stays in the renderer. Tool calls carry only stable IDs and RGB values.
export const accessories = {
  none: '无配饰', leaf: '新芽', bloom: '小花', specs: '眼镜', band: '耳机', star: '星星',
  bow: '蝴蝶结', moon: '月牙', beret: '贝雷帽',
  cherry: '樱桃', feather: '羽毛', tophat: '礼帽', browmoon: '眉月',
} as const;
export type Accessory = keyof typeof accessories | import('../visual-format.ts').PackId;
export const defaultPet = { kind: 'bear', color: '#79a6a0' } as const;
export const companions = [
  { kind: 'cat',   label: '小猫',   name: '琥珀', color: '#EF915E', item: 'leaf' },
  { kind: 'pup',   label: '小犬',   name: '小波', color: '#729DF1', item: 'band' },
  { kind: 'bunny', label: '垂耳兔', name: '桃酥', color: '#EB95AB', item: 'bloom' },
  { kind: 'bear',  label: '小熊',   name: '松果', color: '#82B89D', item: 'specs' },
  { kind: 'fox',   label: '小狐',   name: '阿栗', color: '#DE7751', item: 'star' },
  { kind: 'bot',   label: '机灵球', name: '米粒', color: '#A496E6', item: 'band' },
  { kind: 'ghost', label: '小幽灵', name: '云朵', color: '#C6C4F3', item: 'moon' },
  { kind: 'mouse', label: '小鼠',   name: '奶芋', color: '#AF91BA', item: 'bow' },
  { kind: 'owl',   label: '猫头鹰', name: '夜航', color: '#5974AB', item: 'moon' },
  { kind: 'koala', label: '考拉',   name: '青团', color: '#62B6AC', item: 'beret' },
  { kind: 'deer', label: '小鹿', name: '枫糖', color: '#D99A68', item: 'feather' },
  { kind: 'panda', label: '熊猫', name: '芝麻', color: '#B1BECB', item: 'cherry' },
  { kind: 'penguin', label: '企鹅', name: '冰川', color: '#467FB3', item: 'tophat' },
  { kind: 'mushroom', label: '小蘑菇', name: '莓果', color: '#F87370', item: 'none' },
  { kind: 'sheep', label: '小绵羊', name: '棉花', color: '#F6EFE0', item: 'bow' },
  { kind: 'mochi', label: '团子熊', name: '糯米', color: '#FF829E', item: 'none' },
  { kind: 'hatchling', label: '蛋壳精灵', name: '星芽', color: '#FFE09A', item: 'none' },
  { kind: 'puff', label: '卷卷球', name: '桃酪', color: '#FFB5BF', item: 'none' },
  { kind: 'tassel', label: '流苏猫', name: '银铃', color: '#F3F1FA', item: 'none' },
  { kind: 'wingbear', label: '羽翼熊', name: '蜂蜜', color: '#FFCF64', item: 'none' },
  { kind: 'wingcat', label: '蝶翼猫', name: '夜蓝', color: '#736497', item: 'none' },
  { kind: 'mooncat', label: '月铃猫', name: '月白', color: '#F1EAF5', item: 'browmoon' },
  { kind: 'whale', label: '小鲸鱼', name: '浪花', color: '#609FE2', item: 'none' },
  { kind: 'axolotl', label: '六角恐龙', name: '泡芙', color: '#FFB6CA', item: 'none' },
] as const satisfies readonly { kind: string; label: string; name: string; color: string; item: Accessory }[];

export const accessoryIds = Object.keys(accessories) as Accessory[];
export const petCatalog = { kinds: companions.map(p => p.kind), items: accessoryIds };

// Keep schema stable across catalog additions, even for resumed native sessions.
export const petInput = {
  type: 'object', additionalProperties: false, required: ['kind'],
  description: 'Choose any combination of kind, item and custom color. Get IDs from bot_appearance. Omitted parts use shape defaults.',
  properties: {
    kind: { type: 'string' },
    color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$', description: 'Custom coat #RRGGBB' },
    item: { type: 'string', description: 'One accessory ID, or none. Changing the accessory resets its tint.' },
    itemColor: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$', description: 'Accessory tint #RRGGBB. Omit itemFollow.' },
    itemFollow: { type: 'boolean', description: 'True links accessory tint to coat, false restores original tint. Omit itemColor.' },
  },
};
