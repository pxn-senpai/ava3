// Master password: calls to the desktop app, and the state hook the app uses.
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

const IS_TAURI = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export interface VaultStatus {
  enabled: boolean;
  unlocked: boolean;
}

export const VAULT_MIN_CHARS = 8;

export function vaultStatus(): Promise<VaultStatus> {
  if (!IS_TAURI) return Promise.resolve({ enabled: false, unlocked: false });
  return invoke<VaultStatus>('vault_status');
}
export const vaultEnable = (password: string) => invoke<number>('vault_enable', { password });
export const vaultUnlock = (password: string) => invoke<void>('vault_unlock', { password });
export const vaultLock = () => invoke<void>('vault_lock');
export const vaultChangePassword = (oldPassword: string, newPassword: string) =>
  invoke<void>('vault_change_password', { oldPassword, newPassword });
export const vaultDisable = (password: string) => invoke<void>('vault_disable', { password });
export const vaultBackup = (backupPassword: string) => invoke<string>('vault_backup', { backupPassword });
export const vaultListBackups = () => invoke<string[]>('vault_list_backups');
export const vaultExportToDownloads = (backupPassword: string) =>
  invoke<string>('vault_export_to_downloads', { backupPassword });
export const vaultListDownloads = () => invoke<string[]>('vault_list_downloads');
export const vaultRestorePreview = (fileName: string, backupPassword: string, fromDownloads = false) =>
  invoke<string[]>('vault_restore_preview', { fileName, backupPassword, fromDownloads });
export const vaultRestoreApply = (choices: Record<string, 'keep' | 'backup'>) =>
  invoke<number>('vault_restore_apply', { choices });
export const vaultResetFromBackup = (fileName: string, backupPassword: string, newPassword: string) =>
  invoke<number>('vault_reset_from_backup', { fileName, backupPassword, newPassword });

/** Seconds the backend asks us to wait, from an error text like "wait 4 seconds". Otherwise 0. */
export function waitSecondsFrom(error: unknown): number {
  const m = /wait (\d+) seconds/.exec(String(error));
  return m ? Number(m[1]) : 0;
}

/**
 * Status of the master password, plus automatic locking after `autoLockMin` minutes without
 * any input. `autoLockMin` 0 means never.
 */
const VAULT_CHANGED = 'hamseda-vault-changed';

export function useVault(autoLockMin: number) {
  const [status, setStatus] = useState<VaultStatus>({ enabled: false, unlocked: false });

  // Reads the status only. Does not broadcast, so listeners never loop.
  const load = useCallback(async () => {
    try {
      setStatus(await vaultStatus());
    } catch {
      /* the desktop app is not reachable: nothing is locked */
    }
  }, []);

  // Reads and tells every other vault hook (app gate, settings) to re-read.
  const refresh = useCallback(async () => {
    await load();
    window.dispatchEvent(new Event(VAULT_CHANGED));
  }, [load]);

  useEffect(() => {
    void load();
    const onChanged = () => void load();
    window.addEventListener(VAULT_CHANGED, onChanged);
    return () => window.removeEventListener(VAULT_CHANGED, onChanged);
  }, [load]);

  const lastInput = useRef(Date.now());
  useEffect(() => {
    if (!status.enabled || !status.unlocked || autoLockMin <= 0) return;
    lastInput.current = Date.now();
    const bump = () => {
      lastInput.current = Date.now();
    };
    const events = ['pointerdown', 'keydown', 'mousemove', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - lastInput.current >= autoLockMin * 60_000) {
        void vaultLock().then(refresh).catch(() => {});
      }
    }, 15_000);
    return () => {
      for (const e of events) window.removeEventListener(e, bump);
      window.clearInterval(timer);
    };
  }, [status.enabled, status.unlocked, autoLockMin, refresh]);

  const lockNow = useCallback(async () => {
    await vaultLock().catch(() => {});
    await refresh();
  }, [refresh]);

  return { status, refresh, lockNow };
}
