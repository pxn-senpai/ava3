import { useSettings } from '../settings';
import { CHANGELOG } from '../lib/changelog';
import { compareVersions, releaseVersions } from '../lib/whatsNew';
import { Modal } from './Modal';

/** "What's new": every release's changes, newest first, with the version number. */
export function WhatsNewDialog({ seen, onClose }: { seen: string | null; onClose: () => void }) {
  const { t, lang } = useSettings();
  const key = lang === 'fa' ? 'fa' : 'en';
  const versions = releaseVersions();

  return (
    <Modal title={t('whatsNew')} onClose={onClose}>
      <div className="wn-list">
        {versions.map((v, i) => {
          const isNew = seen !== null && compareVersions(v, seen) > 0;
          const notes = CHANGELOG[v]?.[key] ?? [];
          return (
            <section key={v} className={`wn-card${isNew ? ' new' : ''}`}>
              <header className="wn-head">
                <span className="wn-ver" dir="ltr">
                  v{v}
                </span>
                {i === 0 && <span className="wn-tag latest">{t('whatsNewLatest')}</span>}
                {isNew && <span className="wn-tag new">{t('whatsNewNew')}</span>}
              </header>
              <ul>
                {notes.map((note, n) => (
                  <li key={n}>
                    <span className="wn-dot" aria-hidden="true" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
