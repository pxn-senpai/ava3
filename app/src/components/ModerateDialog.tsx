import { useState } from 'react';
import { Modal } from './Modal';
import { useSettings } from '../settings';

export type ModKind = 'poke' | 'kick' | 'kickServer' | 'ban' | 'away' | 'talk' | 'token';

interface Props {
  kind: ModKind;
  /** The person's name, shown in the title (empty for our own away status). */
  name?: string;
  onClose: () => void;
  onConfirm: (values: { text: string; seconds?: number }) => void;
}

const BAN_CHOICES: { label: 'modForever' | 'modHour' | 'modDay'; seconds: number | undefined }[] = [
  { label: 'modForever', seconds: undefined },
  { label: 'modHour', seconds: 3600 },
  { label: 'modDay', seconds: 86400 },
];

/** A small window to write the text of a poke, a kick, a ban or an away message. */
export function ModerateDialog({ kind, name, onClose, onConfirm }: Props) {
  const { t } = useSettings();
  const [text, setText] = useState('');
  const [banIndex, setBanIndex] = useState(0);
  const titles: Record<ModKind, string> = {
    away: t('modAway'),
    talk: t('modTalkRequest'),
    token: t('modUseToken'),
    poke: t('modPoke'),
    ban: t('modBan'),
    kick: t('modKick'),
    kickServer: t('modKickServer'),
  };
  const title = `${titles[kind]}${name ? ` · ${name}` : ''}`;
  const textLabel = {
    away: t('modAwayText'),
    talk: t('modTalkText'),
    token: t('modTokenText'),
    poke: t('modPokeText'),
    ban: t('modReason'),
    kick: t('modReason'),
    kickServer: t('modReason'),
  }[kind];
  const confirm = () => {
    const seconds = kind === 'ban' ? BAN_CHOICES[banIndex].seconds : undefined;
    onConfirm({ text: text.trim(), seconds });
    onClose();
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={confirm}>
          {t('modConfirm')}
        </button>
      }
    >
      <label className="field">
        <span>{textLabel}</span>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} autoFocus />
      </label>
      {kind === 'ban' && (
        <label className="field">
          <span>{t('modDuration')}</span>
          <select value={banIndex} onChange={(e) => setBanIndex(Number(e.target.value))}>
            {BAN_CHOICES.map((c, i) => (
              <option key={c.label} value={i}>
                {t(c.label)}
              </option>
            ))}
          </select>
        </label>
      )}
    </Modal>
  );
}
