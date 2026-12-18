import { useState } from 'react';
import { Modal } from './Modal';
import { useSettings } from '../settings';

export type ChannelMode = 'create' | 'edit' | 'delete';

interface Props {
  mode: ChannelMode;
  /** The channel the action is about (its name is shown; for create it is the parent). */
  channelName: string;
  onClose: () => void;
  onConfirm: (values: { name: string; topic: string; password: string | null }) => void;
}

/** Create, edit or delete a channel. The server decides if we are allowed to. */
export function ChannelDialog({ mode, channelName, onClose, onConfirm }: Props) {
  const { t } = useSettings();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);

  const title =
    mode === 'create' ? `${t('chSubCreate')} · ${channelName}` : mode === 'edit' ? `${t('chEdit')} · ${channelName}` : `${t('chDelete')} · ${channelName}`;
  const canConfirm = mode === 'delete' || mode === 'edit' || name.trim().length > 0;

  const confirm = () => {
    if (!canConfirm) return;
    let pw: string | null = null;
    if (mode !== 'delete') {
      if (clearPassword) pw = '';
      else if (password) pw = password;
    }
    onConfirm({ name: name.trim(), topic: topic.trim(), password: pw });
    onClose();
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <button type="button" className={`btn ${mode === 'delete' ? 'danger' : 'primary'}`} disabled={!canConfirm} onClick={confirm}>
          {t('modConfirm')}
        </button>
      }
    >
      {mode === 'delete' ? (
        <p>{t('chDeleteConfirm')}</p>
      ) : (
        <>
          <label className="field">
            <span>{mode === 'edit' ? t('chNewName') : t('chName')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus />
          </label>
          <label className="field">
            <span>{t('chTopic')}</span>
            <input value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={200} />
          </label>
          <label className="field">
            <span>{t('chPassword')}</span>
            <input
              type="password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setClearPassword(false);
              }}
              maxLength={64}
              autoComplete="new-password"
            />
          </label>
          {mode === 'edit' && (
            <label className="field">
              <input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />
              <span>{t('chClearPassword')}</span>
            </label>
          )}
        </>
      )}
    </Modal>
  );
}
