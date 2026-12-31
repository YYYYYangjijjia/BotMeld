import type { Pack } from '../src/visual-format.ts';
import { companions, accessoryIds } from '../src/work/companions.ts';
import { themes } from '../src/visual-format.ts';
export const sampleVisuals: Pack[] = [
  {
    format: 1,
    id: 'pack-cloud',
    version: 1,
    label: '云朵',
    type: 'shape',
    shape: {
      name: '晴空',
      color: '#85CBDF',
      item: 'pack-gem',
      body: 'M20 80Q2 72 12 48Q12 24 32 25Q50 0 68 25Q88 24 88 48Q98 72 80 80Q50 95 20 80Z',
      back: [],
      front: [],
      workerBack: [
        {
          path: 'M22 24Q30 9 40 21Q50 0 60 21Q70 9 78 24L50 39Z',
          fill: 'coat',
        },
      ],
      workerFront: [],
    },
  },
  {
    format: 1,
    id: 'pack-gem',
    version: 1,
    label: '菱晶',
    type: 'item',
    layers: [{ fill: '#E56F77', path: 'M44 23L50 14L56 23L50 32Z' }],
  },
  {
    format: 1,
    id: 'pack-drift',
    version: 1,
    label: '漂浮',
    type: 'motion',
    target: 'pack-cloud',
    motion: { style: 'float', ms: 3280 },
  },
  {
    format: 1,
    id: 'pack-sea',
    version: 1,
    label: '浅海',
    type: 'theme',
    light: {
      accent: '#065E70',
      soft: '#D9F3F8',
      paper: '#F9FFFF',
      ground: '#E5EFF5',
      user: '#D8F1FC',
    },
    dark: {
      accent: '#75D9EF',
      soft: '#163D46',
      paper: '#122527',
      ground: '#0D181E',
      user: '#193646',
    },
  },
];

// Exercise the entire built-in index at once without modifying the shipped artwork.
export function builtinOverrides(): Pack[] {
  const base = { format: 1, version: 1 } as const;
  const [cloud, gem, drift, sea] = sampleVisuals;
  if (cloud?.type !== 'shape' || gem?.type !== 'item' || drift?.type !== 'motion' || sea?.type !== 'theme')
    throw Error('fixture');
  return [
    ...companions.map(
      ({ kind, item }): Pack => ({
        ...cloud,
        id: ('pack-art-' + kind) as Pack['id'],
        target: kind,
        label: '新' + kind,
        shape: {
          ...cloud.shape,
          item,
          name: '云' + kind,
          workerBody: 'M10 50Q50 0 90 50Q50 110 10 50Z',
        },
      }),
    ),
    ...accessoryIds
      .filter((k) => k !== 'none')
      .map(
        (target): Pack => ({
          ...gem,
          id: ('pack-gem-' + target) as Pack['id'],
          target,
          label: '新' + target,
          workerLayers: [{ path: 'M40 22L50 11L60 22Z', fill: '#8765CF' }],
        }),
      ),
    ...themes.map(
      ([target]): Pack => ({
        ...sea,
        id: ('pack-sea-' + target) as Pack['id'],
        target,
        label: '海' + target,
      }),
    ),
    ...companions.map(
      ({ kind }): Pack => ({
        ...base,
        type: 'motion',
        id: ('pack-drift-' + kind) as Pack['id'],
        target: kind,
        label: '漂浮',
        motion: drift.motion,
      }),
    ),
  ];
}
