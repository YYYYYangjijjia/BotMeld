import { useRef, useState, type CSSProperties } from 'react';
import { Palette, Pipette, RotateCcw, Trash2 } from 'lucide-react';
import type { Member, Prop } from './api.ts';
import { type Sheet, useAction, useUI } from './context.ts';
import { feelings, pets, presetFor, samePet, shape, type Mood } from './portraits.ts';
import { presetLocation } from './presets.ts';
import { Avatar, Field, Icon } from './shared.tsx';
import './pet-studio.css';

type Pet = Member['pet'];
const animals = { cat: '小猫', pup: '小犬', bunny: '垂耳兔', bear: '小熊', fox: '小狐', bot: '机灵球' };
const extras = { none: '无配饰', leaf: '新芽', bloom: '小花', specs: '眼镜', band: '耳机', star: '星星' };
const colors = [...pets.map((p) => p.color), '#F2C35A', '#6EC8C5'];

export function Appearance({ pet, set, prop }: { pet: Pet; set: (pet: Pet) => void; prop?: Prop }) {
  const { open } = useUI();
  return (
    <div className="appearance">
      {pets.map((p) => (
        <button
          key={p.kind}
          type="button"
          aria-label={p.name}
          title={p.name}
          aria-pressed={samePet(pet, p)}
          onClick={() => set(shape(p))}
        >
          <Avatar pet={p} prop={prop} size={36} />
        </button>
      ))}
      <label className="tint" title="自定义颜色">
        <span style={{ backgroundColor: pet.color }} />
        <input
          type="color"
          aria-label="头像颜色"
          value={pet.color}
          onChange={(e) => set({ ...pet, color: e.target.value })}
        />
      </label>
      <button
        type="button"
        className="studio-trigger link"
        onClick={() => open({ kind: 'petStudio', pet, prop, apply: set })}
      >
        <Palette size={16} />
        形象工坊
      </button>
    </div>
  );
}

export function PetStudio({ pet, prop, apply }: Extract<Sheet, { kind: 'petStudio' }>) {
  const { back, client, data, home, open } = useUI();
  const { busy, run } = useAction();
  const [draft, setDraft] = useState(pet);
  const [mood, pose] = useState<Mood>('idle');
  const [name, edit] = useState('');
  const [notice, show] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const saved = data.presets.pets ?? [];
  const library = [...pets, ...saved];
  const match =
    library.find((p) => p.name === name && samePet(p, draft)) ?? library.find((p) => samePet(p, draft));
  const stored = presetLocation(home.serverPresets, data.account?.persistent);
  const item = draft.item ?? presetFor(draft.kind).item;
  function choose(next: Pet, title = '') {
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
      show(!title ? '请为新形象起个名字。' : '名称已使用，换个名字保留两份形象。');
      nameInput.current?.select();
      return;
    }
    void run(async () => {
      const next = [...saved, { ...shape(draft), name: title }];
      const ok = await client.setPresets({ ...data.presets, pets: next });
      if (!ok) return;
      edit(title);
      show('已存入形象库');
    });
  }
  function remove(title: string) {
    open({
      kind: 'confirm',
      title: '从形象库删除',
      action: '删除',
      description: '删除「' + title + '」后，已有成员和团队模板会保留当前形象。',
      allowOffline: !home.serverPresets,
      danger: true,
      onConfirm: async () => {
        const ok = await client.setPresets({ ...data.presets, pets: saved.filter((p) => p.name !== title) });
        if (!ok) return;
        edit('');
        show('已从形象库删除');
      },
    });
  }
  return (
    <div className="form pet-studio">
      <div className="studio-main">
        <div className="pet-stage" style={{ '--coat': draft.color } as CSSProperties}>
          <div className="section-title">
            <span>{prop ? 'Worker 预览' : '动态预览'}</span>
            <Icon
              icon={RotateCcw}
              label="还原初始形象"
              size={15}
              onClick={() => {
                choose(pet);
                pose('idle');
              }}
            />
          </div>
          <Avatar pet={draft} size={164} mood={mood} prop={prop} />
          <div className="pet-poses" role="group" aria-label="预览状态">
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
                形象库<small>{stored}</small>
              </h3>
              {match && saved.includes(match) && (
                <Icon
                  icon={Trash2}
                  size={15}
                  label={'删除形象 ' + match.name}
                  disabled={busy}
                  onClick={() => remove(match.name)}
                />
              )}
            </div>
            <div className="pet-shelf scroll">
              {library.map((p) => (
                <button
                  type="button"
                  key={p.name}
                  title={p.name}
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
              <Field label="外形">
                <select
                  value={draft.kind}
                  onChange={(e) =>
                    change({ kind: e.target.value, item: home.petAccessories ? item : undefined })
                  }
                >
                  {!Object.hasOwn(animals, draft.kind) && <option value={draft.kind}>原有外形</option>}
                  {Object.entries(animals).map(([key, title]) => (
                    <option value={key} key={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="配饰">
                <select
                  value={item}
                  disabled={!home.petAccessories}
                  onChange={(e) => change({ item: e.target.value as Pet['item'] })}
                >
                  {Object.entries(extras).map(([key, title]) => (
                    <option value={key} key={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {!home.petAccessories && <small>升级 Server 后可单独搭配配饰。</small>}
          </div>
          <div className="field">
            <span>毛色</span>
            <div className="pet-tones">
              {colors.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={'毛色 ' + color}
                  title={color}
                  aria-pressed={color === draft.color.toUpperCase()}
                  onClick={() => change({ color })}
                >
                  <span style={{ backgroundColor: color }} />
                </button>
              ))}
              <label className="tint" title="自选颜色">
                <Pipette size={15} />
                <span style={{ backgroundColor: draft.color }} />
                <code>{draft.color.toUpperCase()}</code>
                <input
                  type="color"
                  aria-label="自选颜色"
                  value={draft.color}
                  onChange={(e) => change({ color: e.target.value })}
                />
              </label>
            </div>
          </div>
          <form
            className="studio-save"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <Field label="形象名称">
              <input
                ref={nameInput}
                value={name}
                maxLength={32}
                placeholder="起个名字，方便下次复用"
                onChange={(e) => {
                  edit(e.target.value);
                  show('');
                }}
              />
            </Field>
            <button type="submit" className="secondary" disabled={busy}>
              存为新形象
            </button>
          </form>
        </div>
      </div>
      <div className="actions">
        <small role="status" className="push">
          {notice}
        </small>
        <button type="button" className="secondary" onClick={back}>
          取消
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
          使用此形象
        </button>
      </div>
    </div>
  );
}
