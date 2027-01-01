import { isMobile } from './platform.ts';
import { tr } from './locale.ts';
import { accessories, accessoryIds } from '../../server/src/work/companions.ts';
import { onVisualChange, visualSnapshot } from './visualStore.ts';
import { useSyncExternalStore, useRef, useState, type CSSProperties } from 'react';
import { CoatPicker } from './CoatPicker.tsx';
import { Palette, RotateCcw, Trash2 } from 'lucide-react';
import type { Member, Prop } from './api.ts';
import { type Sheet, useAction, useUI } from './context.ts';
import { feelings, availablePets, quickPets, presetFor, itemTone, samePet, shape, type Mood } from './portraits.ts';
import { presetLocation } from './presets.ts';
import { Avatar, Field, Icon } from './shared.tsx';
import './pet-studio.css';

type Pet = Member['pet'];

export function Appearance({ pet, set, prop }: { pet: Pet; set: (pet: Pet) => void; prop?: Prop }) {
  const { open } = useUI();
  useSyncExternalStore(onVisualChange, visualSnapshot);
  return (
    <div className="appearance">
      {quickPets.map((p) => (
        <button
          key={p.kind}
          type="button"
          aria-label={p.name}
          data-hint={p.name}
          aria-pressed={samePet(pet, p)}
          onClick={() => set(shape(p))}
        >
          <Avatar pet={p} prop={prop} size={36} />
        </button>
      ))}
      <CoatPicker pet={pet} prop={prop} change={color => set({ ...pet, color })} />
      <button
        type="button"
        className="studio-trigger link"
        onClick={() => open({ kind: 'petStudio', pet, prop, apply: set })}
      >
        <Palette size={16} />
        {tr("形象工坊")}
      </button>
    </div>
  );
}

export function PetStudio({ pet, prop, apply }: Extract<Sheet, { kind: 'petStudio' }>) {
  const { back, client, data, home, open } = useUI();
  const { busy, run } = useAction();
  const [draft, setDraft] = useState(pet);
  const [editItem, setEditItem] = useState(false);
  const [mood, pose] = useState<Mood>('idle');
  const [name, edit] = useState('');
  const [notice, show] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const saved = data.presets.pets ?? [];
  const catalog = home.petCatalog;
  const packs = useSyncExternalStore(onVisualChange, visualSnapshot);
  const colors = [...new Set([...quickPets.map(p => p.color.toUpperCase()), '#F2C35A', '#6EC8C5'])];
  const items = packs.filter(p => p.type === 'item');
  const labels: Record<string, string> = {
    ...Object.fromEntries(Object.entries(accessories).map(([key, text]) => [key, tr(text)])),
    ...Object.fromEntries(items.map(p => [p.target ?? p.id, p.label])),
  };
  const animals = catalog ? availablePets().filter(p => catalog.kinds.includes(p.kind)) : quickPets;
  const extras = catalog
    ? [...accessoryIds, ...items.filter(p => !p.target).map(p => p.id)].filter(id => catalog.items.includes(id))
    : accessoryIds.slice(0, 6);
  const library = [...animals, ...saved];
  const match =
    library.find((p) => p.name === name && samePet(p, draft)) ?? library.find((p) => samePet(p, draft));
  const stored = presetLocation(home.serverPresets, data.account?.persistent);
  const item = draft.item ?? presetFor(draft.kind).item;
  const canTint = home.petItemColors && item !== 'none' && extras.includes(item);
  const tinting = !!canTint && editItem;
  const tone = tinting ? itemTone(draft) : draft.color;
  function pick(color: string) {
    change(tinting ? { itemColor: color, itemFollow: undefined } : { color });
  }
  function choose(next: Pet, title = '') {
    setEditItem(false);
    setDraft(shape(next));
    edit(title);
    show('');
  }
  function change(next: Partial<Pet>) {
    setDraft({ ...draft, ...next });
    show('');
  }
  function save() {
    const title = name.trim();
    if (!title || library.some((p) => p.name === title)) {
      show(!title ? tr('请为新形象起个名字。') : tr('名称已使用，换个名字保留两份形象。'));
      if (!isMobile(client.api.platform.kind)) nameInput.current?.select();
      return;
    }
    void run(async () => {
      const next = [...saved, { ...shape(draft), name: title }];
      const ok = await client.setPresets({ ...data.presets, pets: next });
      if (!ok) return;
      edit(title);
      show(tr('已存入形象库'));
    });
  }
  function remove(title: string) {
    open({
      kind: 'confirm',
      title: tr('从形象库删除'),
      action: tr('删除'),
      description: tr('删除「') + title + tr('」后，已有成员和团队模板会保留当前形象。'),
      allowOffline: !home.serverPresets,
      danger: true,
      onConfirm: async () => {
        const ok = await client.setPresets({ ...data.presets, pets: saved.filter((p) => p.name !== title) });
        if (!ok) return;
        edit('');
        show(tr('已从形象库删除'));
      },
    });
  }
  return (
    <div className="form pet-studio">
      <div className="studio-main">
        <div className="pet-stage" style={{ '--coat': draft.color } as CSSProperties}>
          <div className="section-title">
            <span>{prop ? tr('Worker 预览') : tr('动态预览')}</span>
            <Icon
              icon={RotateCcw}
              label={tr("还原初始形象")}
              size={15}
              onClick={() => {
                choose(pet);
                pose('idle');
              }}
            />
          </div>
          <Avatar pet={draft} size={164} mood={mood} prop={prop} />
          <div className="pet-poses" role="group" aria-label={tr("预览状态")}>
            {Object.entries(feelings).map(([key, title]) => (
              <button type="button" key={key} aria-pressed={mood === key} onClick={() => pose(key as Mood)}>
                {title}
              </button>
            ))}
          </div>
        </div>
        <div className="studio-tools">
          <div>
            <div className="section-title">
              <h3>
                {tr("形象库")}<small>{stored}</small>
              </h3>
              {home.visuals?.workshop && <button type="button" className="link" onClick={()=>open({kind:'visualWorkshop'})}>{tr('素材包')}</button>}
              {match && saved.includes(match) && (
                <Icon
                  icon={Trash2}
                  size={15}
                  label={tr('删除形象 ') + match.name}
                  disabled={busy}
                  onClick={() => remove(match.name)}
                />
              )}
            </div>
            <div className="pet-shelf scroll">
              {library.map((p) => (
                <button
                  type="button"
                  key={saved.includes(p) ? 'saved-' + p.name : p.kind}
                  aria-description={p.name}
                  aria-pressed={p === match}
                  onClick={() => choose(p, p.name)}
                >
                  <Avatar pet={p} prop={prop} size={42} />
                  <small className="clip">{p.name}</small>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="fields">
              <Field label={tr("外形")}>
                <select
                  value={draft.kind}
                  onChange={(e) =>
                    change({ kind: e.target.value, item: home.petAccessories ? item : undefined })
                  }
                >
                  {!animals.some(p => p.kind === draft.kind) && <option value={draft.kind}>{tr("原有外形")}</option>}
                  {animals.map(({kind, label}) => (
                    <option value={kind} key={kind}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={tr("配饰")}>
                <select
                  value={item}
                  disabled={!home.petAccessories}
                  onChange={(e) => {
                    const selected = e.target.value as Pet['item'];
                    if (selected === 'none') setEditItem(false);
                    change({ item: selected, itemColor: undefined, itemFollow: undefined });
                  }}
                >
                  {extras.map(key => (
                    <option value={key} key={key}>
                      {labels[key]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {!home.petAccessories && <small>{tr("升级 Server 后可单独搭配配饰。")}</small>}
          </div>
          <div className="field">
            {home.petItemColors ? (
              <div className="pet-color-controls">
                <div className="pet-color-target">
                  <button type="button" aria-pressed={!tinting} onClick={() => setEditItem(false)}>
                    {tr('毛色')}
                  </button>
                  <button type="button" disabled={!canTint} aria-pressed={tinting} onClick={() => setEditItem(true)}>
                    {tr('配饰色')}
                  </button>
                </div>
                {tinting && (
                  <>
                    <button
                      type="button"
                      aria-pressed={!draft.itemFollow && !draft.itemColor}
                      onClick={() => change({ itemColor: undefined, itemFollow: undefined })}
                    >
                      {tr('原色')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={!!draft.itemFollow}
                      onClick={() => draft.itemFollow ? pick(tone) : change({ itemColor: undefined, itemFollow: true })}
                    >
                      {tr('跟随毛色')}
                    </button>
                  </>
                )}
              </div>
            ) : <span>{tr('毛色')}</span>}
            <div className="pet-tones">
              {colors.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={tr(tinting ? '配饰色 ' : '毛色 ') + color}
                  aria-description={color}
                  aria-pressed={color === tone.toUpperCase()}
                  onClick={() => pick(color)}
                >
                  <span style={{ backgroundColor: color }} />
                </button>
              ))}
              <CoatPicker pet={draft} mood={mood} prop={prop} accessory={tinting} change={pick} />
            </div>
          </div>
          <form
            className="studio-save"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <Field label={tr("形象名称")}>
              <input
                ref={nameInput}
                value={name}
                maxLength={32}
                placeholder={tr("起个名字，方便下次复用")}
                onChange={(e) => {
                  edit(e.target.value);
                  show('');
                }}
              />
            </Field>
            <button type="submit" className="secondary" disabled={busy}>
              {tr("存为新形象")}
            </button>
          </form>
        </div>
      </div>
      <div className="actions">
        <small role="status" className="push">
          {notice}
        </small>
        <button type="button" className="secondary" onClick={back}>
          {tr("取消")}
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || (!home.petAccessories && !!shape(draft).item)}
          onClick={() => {
            apply(shape(draft));
            back();
          }}
        >
          {tr("使用此形象")}
        </button>
      </div>
    </div>
  );
}
