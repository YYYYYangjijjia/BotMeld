// Validate a set of portable workshop entries without opening a Server or changing its catalog.
import { readFileSync } from 'node:fs';
import { size, validateCatalog, validatePack, type Pack } from '../src/visual-format.ts';
import { petCatalog } from '../src/work/companions.ts';

try {
  const paths = process.argv.slice(2);
  if (!paths.length) throw Error('Supply one or more JSON pack paths (include their dependencies).');
  const base = JSON.parse(readFileSync(new URL('../../shared/visual-packs.json', import.meta.url), 'utf8'));
  validateCatalog(base, petCatalog.kinds, petCatalog.items);
  const additions: Pack[] = [];
  for (const path of paths) {
    try {
      const text = readFileSync(path, 'utf8');
      if (size(text) > 65536) throw Error('Input exceeds 64 KiB.');
      const p = JSON.parse(text);
      validatePack(p);
      if (p.target !== undefined && p.type !== 'motion') throw Error('Omit target for a new workshop entry.');
      if (p.type === 'motion' && !p.target.startsWith('pack-'))
        throw Error('Use a custom shape ID as motion.target.');
      if (base.some((b) => b.id === p.id) || additions.some((b) => b.id === p.id))
        throw Error('Duplicate id. Choose a fresh pack- ID.');
      additions.push(p);
    } catch (e) {
      throw Error(path + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  }
  if (
    additions.some(
      (p) => p.type === 'motion' && !additions.some((b) => b.id === p.target && b.type === 'shape'),
    )
  )
    throw Error('Supply the custom shape for each motion.target.');
  validateCatalog([...base, ...additions], petCatalog.kinds, petCatalog.items);
  console.log(JSON.stringify(additions.map(({ id, type, version }) => ({ id, type, version }))));
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  console.error(
    'Check format 1 fields, shape.item and shape.mounts references, contrast, size and count. See docs/visual-workshop.md.',
  );
  process.exitCode = 1;
}
