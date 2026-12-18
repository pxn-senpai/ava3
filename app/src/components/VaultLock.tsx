import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useSettings } from '../settings';
import { vaultListBackups, vaultResetFromBackup, vaultUnlock, waitSecondsFrom, VAULT_MIN_CHARS } from '../lib/vault';

/** Shown while the master password is on and the app is locked. */
export function VaultLock({ onDone }: { onDone: () => void }) {
  const { t } = useSettings();
  const [resetMode, setResetMode] = useState(false);

  return (
    <div className="vault-lock">
      <div className="vault-card">
        <div className="vault-logo">ava</div>
        {resetMode ? (
          <ResetForm t={t} onDone={onDone} onBack={() => setResetMode(false)} />
        ) : (
          <UnlockForm t={t} onDone={onDone} onForgot={() => setResetMode(true)} />
        )}
      </div>
    </div>
  );
}

type T = ReturnType<typeof useSettings>['t'];

/** Counts down a wait given by the backend, and returns the seconds left. */
function useWait(): [number, (secs: number) => void] {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [until]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return [left, (secs) => setUntil(Date.now() + secs * 1000)];
}

function UnlockForm({ t, onDone, onForgot }: { t: T; onDone: () => void; onForgot: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitLeft, startWait] = useWait();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || waitLeft > 0) return;
    setBusy(true);
    setError('');
    try {
      await vaultUnlock(password);
      setPassword('');
      onDone();
    } catch (err) {
      const secs = waitSecondsFrom(err);
      if (secs > 0) {
        startWait(secs);
        setError(t('secWait'));
      } else {
        setError(t('secWrong'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="vault-form">
      <h2>{t('secLockedTitle')}</h2>
      <p className="hint">{t('secLockedNote')}</p>
      <input
        type="password"
        className="vault-input"
        dir="ltr"
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        aria-label={t('secPassword')}
      />
      {error && <p className="vault-error" role="alert">{error}{waitLeft > 0 ? ` (${waitLeft})` : ''}</p>}
      <button type="submit" className="btn primary" disabled={busy || waitLeft > 0 || password.length === 0}>
        {t('secUnlock')}
      </button>
      <button type="button" className="btn link" onClick={onForgot}>
        {t('secForgot')}
      </button>
    </form>
  );
}

function ResetForm({ t, onDone, onBack }: { t: T; onDone: () => void; onBack: () => void }) {
  const [backups, setBackups] = useState<string[]>([]);
  const [file, setFile] = useState('');
  const [backupPassword, setBackupPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [ack, setAck] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [waitLeft, startWait] = useWait();

  useEffect(() => {
    vaultListBackups()
      .then((list) => {
        setBackups(list);
        setFile(list[0] ?? '');
      })
      .catch(() => setBackups([]));
  }, []);

  const valid = file !== '' && backupPassword !== '' && newPassword.length >= VAULT_MIN_CHARS && newPassword === repeat && ack;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy || waitLeft > 0) return;
    setBusy(true);
    setError('');
    try {
      await vaultResetFromBackup(file, backupPassword, newPassword);
      onDone();
    } catch (err) {
      const secs = waitSecondsFrom(err);
      if (secs > 0) {
        startWait(secs);
        setError(t('secWait'));
      } else {
        setError(String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="vault-form">
      <h2>{t('secResetTitle')}</h2>
      <p className="hint">{t('secResetNote')}</p>
      {backups.length === 0 ? (
        <p className="hint">{t('secNoBackups')}</p>
      ) : (
        <label className="select-row">
          {t('secPickBackup')}
          <select value={file} onChange={(e) => setFile(e.target.value)} dir="ltr">
            {backups.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </label>
      )}
      <input type="password" className="vault-input" dir="ltr" placeholder={t('secBackupPassword')} aria-label={t('secBackupPassword')} value={backupPassword} onChange={(e) => setBackupPassword(e.target.value)} />
      <input type="password" className="vault-input" dir="ltr" placeholder={t('secNewPassword')} aria-label={t('secNewPassword')} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
      <input type="password" className="vault-input" dir="ltr" placeholder={t('secPasswordRepeat')} aria-label={t('secPasswordRepeat')} value={repeat} onChange={(e) => setRepeat(e.target.value)} />
      {newPassword.length > 0 && newPassword.length < VAULT_MIN_CHARS && <p className="hint">{t('secShort')}</p>}
      {repeat.length > 0 && repeat !== newPassword && <p className="hint">{t('secMismatch')}</p>}
      <label className="select-row">
        {t('secResetAck')}
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
      </label>
      {error && <p className="vault-error" role="alert">{error}{waitLeft > 0 ? ` (${waitLeft})` : ''}</p>}
      <button type="submit" className="btn primary" disabled={!valid || busy || waitLeft > 0}>
        {t('secApply')}
      </button>
      <button type="button" className="btn link" onClick={onBack}>
        {t('secBack')}
      </button>
    </form>
  );
}
