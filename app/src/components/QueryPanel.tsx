import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Modal } from './Modal';
import { useSettings } from '../settings';
import type { ServerConfig } from '../types';

type Row = Record<string, string>;
type Tab = 'clients' | 'groups' | 'bans' | 'perms';

const TAB_COMMAND: Record<Tab, string> = {
  clients: 'clientlist',
  groups: 'servergrouplist',
  bans: 'banlist',
  perms: 'servergrouppermlist',
};

interface Props {
  server: ServerConfig;
  onClose: () => void;
}

/**
 * Admin panel over ServerQuery: lists clients, server groups and the ban list, and can lift a ban.
 * ServerQuery is not encrypted; the login goes over the network as plain text.
 */
export function QueryPanel({ server, onClose }: Props) {
  const { t } = useSettings();
  // TeamSpeak 6 has no raw TCP query (10011); it answers WebQuery on HTTP 10080.
  const [protocol, setProtocol] = useState<'raw' | 'web'>(server.query?.port === 10080 ? 'web' : 'raw');
  const [host, setHost] = useState(server.address);
  const [port, setPort] = useState(server.query?.port ?? 10011);
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [serverId, setServerId] = useState(1);
  const [tab, setTab] = useState<Tab>('clients');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<Row[]>([]);
  const [pickedGroup, setPickedGroup] = useState<Record<string, string>>({});
  const [permGroup, setPermGroup] = useState<string>('');
  const [newPerm, setNewPerm] = useState('');
  const [newValue, setNewValue] = useState('1');

  const pickProtocol = (next: 'raw' | 'web') => {
    setProtocol(next);
    setPort(next === 'web' ? 10080 : 10011);
    setRows(null);
    setGroups([]);
    setPermGroup('');
    setError(null);
  };

  const run = async (command: string, args: Record<string, string> = {}) => {
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<Row[]>('query_run', {
        req: {
          host,
          port,
          login: protocol === 'raw' ? login : '',
          password: protocol === 'raw' ? password : '',
          apiKey: protocol === 'web' ? apiKey : '',
          serverId,
          protocol,
          command,
          args,
        },
      });
      return result;
    } catch (e) {
      setError(typeof e === 'string' ? e : t('queryFailed'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const loadGroups = async () => {
    const result = await run('servergrouplist');
    if (result) {
      // TeamSpeak 6 numbers groups differently from TS3: 0 is a normal group, 1 a template
      // and 2 a query group. Only normal groups belong in the picker.
      setGroups(protocol === 'web' ? result.filter((g) => g.type === '0') : result);
    }
  };

  const load = async (next: Tab) => {
    setTab(next);
    if (next === 'perms') {
      await loadGroups();
      setRows(null);
      return;
    }
    const result = await run(TAB_COMMAND[next]);
    if (result) setRows(next === 'groups' && protocol === 'web' ? result.filter((g) => g.type === '0') : result);
    if (next === 'clients') await loadGroups();
  };

  /** Adds or removes a server group for a client (by client database id). */
  const changeGroup = async (cldbid: string, add: boolean) => {
    const sgid = pickedGroup[cldbid] ?? groups[0]?.sgid;
    if (!sgid) return;
    const result = await run(add ? 'servergroupaddclient' : 'servergroupdelclient', { sgid, cldbid });
    if (result !== null) await load('clients');
  };

  /** Loads the permissions of a server group (the group picked above). `-permsid` asks for names, not ids. */
  const loadPerms = async (sgid: string) => {
    setPermGroup(sgid);
    if (!sgid) return;
    const result = await run('servergrouppermlist', { sgid, '-permsid': '' });
    if (result) setRows(result);
  };

  const addPerm = async () => {
    const sgid = permGroup;
    const permsid = newPerm.trim();
    if (!sgid || !permsid) return;
    const result = await run('servergroupaddperm', {
      sgid,
      permsid,
      permvalue: newValue || '1',
      permnegated: '0',
      permskip: '0',
    });
    if (result !== null) {
      setNewPerm('');
      await loadPerms(sgid);
    }
  };

  const removePerm = async (permsid: string) => {
    const result = await run('servergroupdelperm', { sgid: permGroup, permsid });
    if (result !== null) await loadPerms(permGroup);
  };

  const unban = async (banId: string) => {
    const result = await run('bandel', { banid: banId });
    if (result !== null) await load('bans');
  };

  return (
    <Modal title={t('queryTitle')} onClose={onClose} wide>
      {protocol === 'raw' ? <p className="query-warn">{t('queryWarn')}</p> : <p className="query-warn">{t('queryWebHint')}</p>}
      <div className="query-form">
        <label className="field">
          <span>{t('queryTransport')}</span>
          <select value={protocol} onChange={(e) => pickProtocol(e.target.value === 'web' ? 'web' : 'raw')}>
            <option value="raw">{t('queryTransportRaw')}</option>
            <option value="web">{t('queryTransportWeb')}</option>
          </select>
        </label>
        <label className="field">
          <span>{t('queryHost')}</span>
          <input value={host} onChange={(e) => setHost(e.target.value)} dir="ltr" />
        </label>
        <label className="field">
          <span>{t('queryPort')}</span>
          <input type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || (protocol === 'web' ? 10080 : 10011))} dir="ltr" />
        </label>
        {protocol === 'raw' ? (
          <>
            <label className="field">
              <span>{t('queryLogin')}</span>
              <input value={login} onChange={(e) => setLogin(e.target.value)} dir="ltr" autoComplete="off" />
            </label>
            <label className="field">
              <span>{t('queryPassword')}</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" autoComplete="off" />
            </label>
          </>
        ) : (
          <label className="field">
            <span>{t('queryApiKey')}</span>
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} dir="ltr" autoComplete="off" />
          </label>
        )}
        <label className="field">
          <span>{t('queryServerId')}</span>
          <input type="number" value={serverId} onChange={(e) => setServerId(Number(e.target.value) || 1)} dir="ltr" />
        </label>
      </div>
      <div className="query-tabs" role="tablist">
        {(Object.keys(TAB_COMMAND) as Tab[]).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={tab === k ? 'on' : ''}
            disabled={busy || (protocol === 'raw' && !login)}
            onClick={() => void load(k)}
          >
            {t(k === 'clients' ? 'queryClients' : k === 'groups' ? 'queryGroups' : k === 'bans' ? 'queryBans' : 'queryPerms')}
          </button>
        ))}
      </div>
      {tab === 'perms' && (
        <div className="query-perms">
          <label className="field">
            <span>{t('queryGroupPick')}</span>
            <select value={permGroup} onChange={(e) => void loadPerms(e.target.value)} disabled={busy || !groups.length}>
              <option value="">—</option>
              {groups.map((g) => (
                <option key={g.sgid} value={g.sgid}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          {permGroup && (
            <div className="query-group-tools">
              <input
                value={newPerm}
                onChange={(e) => setNewPerm(e.target.value)}
                placeholder="b_client_poke"
                dir="ltr"
                aria-label={t('queryPermName')}
              />
              <input
                type="number"
                value={newValue}
                onChange={(e) => setNewValue(e.target.value)}
                dir="ltr"
                aria-label={t('queryPermValue')}
                style={{ width: 90 }}
              />
              <button type="button" disabled={busy || !newPerm.trim()} onClick={() => void addPerm()}>
                {t('queryPermAdd')}
              </button>
            </div>
          )}
        </div>
      )}
      {error && <p className="query-error" role="alert">{error}</p>}
      {rows && rows.length === 0 && <p className="query-empty">{t('queryNone')}</p>}
      {rows && rows.length > 0 && (
        <div className="query-table-wrap">
          <table className="query-table">
            <thead>
              <tr>
                {Object.keys(rows[0]).map((k) => (
                  <th key={k}>{k}</th>
                ))}
                {(tab === 'bans' || tab === 'clients' || tab === 'perms') && <th />}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {Object.keys(rows[0]).map((k) => (
                    <td key={k} dir="auto">{r[k] ?? ''}</td>
                  ))}
                  {tab === 'bans' && (
                    <td>
                      <button type="button" disabled={busy} onClick={() => void unban(r.banid)}>
                        {t('queryUnban')}
                      </button>
                    </td>
                  )}
                  {tab === 'perms' && (
                    <td>
                      <button type="button" disabled={busy} onClick={() => void removePerm(r.permsid)}>
                        {t('queryPermRemove')}
                      </button>
                    </td>
                  )}
                  {tab === 'clients' && (
                    <td>
                      {groups.length > 0 && r.client_database_id && (
                        <span className="query-group-tools">
                          <select
                            aria-label={t('queryGroupPick')}
                            value={pickedGroup[r.client_database_id] ?? groups[0].sgid}
                            onChange={(e) => setPickedGroup((p) => ({ ...p, [r.client_database_id]: e.target.value }))}
                          >
                            {groups.map((g) => (
                              <option key={g.sgid} value={g.sgid}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                          <button type="button" disabled={busy} onClick={() => void changeGroup(r.client_database_id, true)}>
                            {t('queryGroupAdd')}
                          </button>
                          <button type="button" disabled={busy} onClick={() => void changeGroup(r.client_database_id, false)}>
                            {t('queryGroupRemove')}
                          </button>
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
