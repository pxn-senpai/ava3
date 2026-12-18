import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { check } from '@tauri-apps/plugin-updater';
import type { Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { AlertTriangle, CheckCircle2, Download, Info, RefreshCw } from 'lucide-react';
import { IS_DESKTOP } from '../bridge';
import { useSettings } from '../settings';

type Phase = 'idle' | 'checking' | 'upToDate' | 'available' | 'installing' | 'failed';

/** Shows the app version and a button that asks GitHub for the newest release and installs it. */
export function UpdateSection() {
  const { t } = useSettings();
  const [version, setVersion] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [detail, setDetail] = useState('');

  useEffect(() => {
    if (!IS_DESKTOP) return;
    getVersion().then(setVersion).catch(() => setVersion(''));
  }, []);

  async function checkNow() {
    setPhase('checking');
    setDetail('');
    try {
      const found = await check();
      setUpdate(found);
      setPhase(found ? 'available' : 'upToDate');
    } catch (e) {
      setPhase('failed');
      setDetail(String(e));
    }
  }

  async function install() {
    if (!update) return;
    setPhase('installing');
    try {
      await update.downloadAndInstall();
      await relaunch();
    } catch (e) {
      setPhase('failed');
      setDetail(String(e));
    }
  }

  if (!IS_DESKTOP) {
    return (
      <div className="field">
        <span>{t('updates')}</span>
        <div className="upd-card upd-idle">
          <div className="upd-ico">
            <Info size={20} />
          </div>
          <div className="upd-main">
            <strong>{t('updateWebOnly')}</strong>
          </div>
        </div>
      </div>
    );
  }

  const busy = phase === 'checking' || phase === 'installing';
  const available = phase === 'available' && update;

  // The big line and the icon follow the current phase.
  const title =
    phase === 'checking'
      ? t('checkingUpdates')
      : phase === 'available' && update
        ? `${t('updateAvailable')} ${update.version}`
        : phase === 'upToDate'
          ? t('upToDate')
          : phase === 'installing'
            ? t('installingUpdate')
            : phase === 'failed'
              ? t('updateFailed')
              : t('checkUpdates');

  const icon =
    phase === 'upToDate' ? (
      <CheckCircle2 size={22} />
    ) : phase === 'available' ? (
      <Download size={22} />
    ) : phase === 'failed' ? (
      <AlertTriangle size={22} />
    ) : (
      <RefreshCw size={22} className={busy ? 'upd-spin' : undefined} />
    );

  return (
    <div className="field">
      <span>{t('updates')}</span>
      <div className={`upd-card upd-${phase}`}>
        <div className="upd-ico" aria-hidden="true">
          {icon}
        </div>
        <div className="upd-main">
          <strong>{title}</strong>
          <small>
            {t('appVersion')} <bdi dir="ltr">{version}</bdi>
          </small>
        </div>
        {available ? (
          <button type="button" className="upd-btn primary" onClick={install} disabled={busy}>
            {t('installUpdate')}
          </button>
        ) : (
          <button type="button" className="upd-btn" onClick={checkNow} disabled={busy}>
            {phase === 'checking' ? t('checkingUpdates') : t('checkUpdates')}
          </button>
        )}
      </div>
      {phase === 'failed' && detail && (
        <p className="hint upd-detail" dir="ltr">
          {detail}
        </p>
      )}
      <p className="hint">{t('updateNote')}</p>
    </div>
  );
}
