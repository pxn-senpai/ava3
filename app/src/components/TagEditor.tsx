import { useState } from 'react';
import { Modal } from './Modal';
import { useSettings } from '../settings';
import { getChannelTags, setChannelTags, tagColor } from '../lib/tags';

// Edits the local tags of one channel. Tags are comma separated, up to six.
export function TagEditor({ channelName, onClose, onSaved }: { channelName: string; onClose: () => void; onSaved: () => void }) {
  const { t } = useSettings();
  const [text, setText] = useState(() => getChannelTags(channelName).join(', '));
  const preview = [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 6);

  const save = () => {
    setChannelTags(channelName, text.split(','));
    onSaved();
    onClose();
  };

  return (
    <Modal
      glass
      title={`${t('channelTags')}: ${channelName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>{t('cancel')}</button>
          <button type="button" className="btn primary" onClick={save}>{t('save')}</button>
        </>
      }
    >
      <label className="field">
        <span>{t('tagsHint')}</span>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="gaming, music, 18+" dir="auto" />
      </label>
      <div className="tag-row" aria-label={t('channelTags')}>
        {preview.map((tag) => (
          <span key={tag} className="tag-chip" style={{ '--tag': tagColor(tag) } as React.CSSProperties}>{tag}</span>
        ))}
      </div>
    </Modal>
  );
}
