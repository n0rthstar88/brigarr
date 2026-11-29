import type { ChangePlan, ServerInput, SettingsEdit, UsenetServer } from '@brigarr/contracts';
import { useEffect, useState } from 'react';
import { getServers, previewSettings, testSettings } from '../../api';
import { SET_PLACEHOLDER } from '../../components/SchemaForm';
import { useViewMode } from '../../view-mode';
import { SettingsChange, TestResult, useTestGate } from './shared';

/** Phase 8c: SABnzbd's Usenet servers. "Main" = the lowest priority number among the enabled servers (same rule as the server). */

function mainName(servers: UsenetServer[]): string | null {
  const on = servers.filter((s) => s.enabled);
  if (on.length === 0) return null;
  return on.reduce((a, b) => (b.priority < a.priority ? b : a)).name;
}

interface Form { name?: string; host: string; port: number; ssl: boolean; username: string; password: string; connections: number; priority: number; enabled: boolean }

function toInput(f: Form): ServerInput {
  const { password, ...rest } = f;
  // An untouched password is not sent: SABnzbd keeps its stored one.
  return password === '' ? rest : { ...rest, password };
}

function Editor(props: { start: Form; passwordSet: boolean; onCancel(): void; onSave(input: ServerInput): void }) {
  const { mode } = useViewMode();
  const advanced = mode === 'advanced';
  const [f, setF] = useState<Form>(props.start);
  const input = toInput(f);
  const gate = useTestGate(input);
  const editingExisting = props.start.name !== undefined;
  const num = (v: string) => (v === '' ? 0 : Number(v));
  const field = (id: string, label: string, control: JSX.Element) => (
    <div className="hm-field"><label htmlFor={id}>{label}</label> {control}</div>
  );
  return (
    <div className="hm-panel">
      <h4>{editingExisting ? `Edit ${props.start.name}` : 'Add provider'}</h4>
      {field('srv-host', 'Server address', <input id="srv-host" type="text" value={f.host} onChange={(e) => setF({ ...f, host: e.target.value.trim() })} />)}
      {field('srv-port', 'Port', <input id="srv-port" type="number" value={f.port} onChange={(e) => setF({ ...f, port: num(e.target.value) })} />)}
      {field('srv-ssl', 'SSL', <input id="srv-ssl" type="checkbox" checked={f.ssl} onChange={(e) => setF({ ...f, ssl: e.target.checked })} />)}
      {field('srv-user', 'Username', <input id="srv-user" type="text" autoComplete="off" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />)}
      {field('srv-pass', 'Password', <input id="srv-pass" type="password" autoComplete="new-password" value={f.password}
        placeholder={props.passwordSet ? SET_PLACEHOLDER : ''} onChange={(e) => setF({ ...f, password: e.target.value })} />)}
      {field('srv-conn', 'Connections', <input id="srv-conn" type="number" value={f.connections} onChange={(e) => setF({ ...f, connections: num(e.target.value) })} />)}
      {field('srv-prio', advanced ? 'Priority' : 'Priority (lowest number = main)', <input id="srv-prio" type="number" value={f.priority} onChange={(e) => setF({ ...f, priority: num(e.target.value) })} />)}
      {field('srv-on', 'Enabled', <input id="srv-on" type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />)}
      <TestResult result={gate.result} okText="Connection works. Save is on." />
      <button type="button" className="hm-pill" disabled={gate.testing || f.host === ''} onClick={() => void gate.run((i) => testSettings('server', i))}>
        {gate.testing ? 'Testing…' : 'Test connection'}
      </button>{' '}
      <button type="button" className="hm-btn" disabled={!gate.passed} onClick={() => props.onSave(input)}>Save</button>{' '}
      {advanced ? <><button type="button" className="hm-pill" disabled={f.host === ''} onClick={() => props.onSave(input)}>Save anyway</button>{' '}</> : null}
      <button type="button" className="hm-pill" onClick={props.onCancel}>Cancel</button>
      {!gate.passed ? <p className="hm-muted">Save turns on after a passing connection test with these values.</p> : null}
    </div>
  );
}

export function ProvidersTab() {
  const { mode } = useViewMode();
  const [servers, setServers] = useState<UsenetServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ start: Form; passwordSet: boolean } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [change, setChange] = useState<{ edit: SettingsEdit; plan: ChangePlan } | null>(null);

  function load() {
    getServers().then((r) => { setServers(r.servers); setError(null); },
      (e: unknown) => setError(e instanceof Error ? e.message : 'Could not load the Usenet providers.'));
  }
  useEffect(load, []);

  async function preview(edit: SettingsEdit) {
    setError(null);
    try {
      setChange({ edit, plan: await previewSettings(edit) });
      setEditing(null); setRemoving(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not preview that change.');
    }
  }

  const main = servers ? mainName(servers) : null;
  const addStart = (): Form => ({
    host: '', port: 563, ssl: true, username: '', password: '', connections: 20, enabled: true,
    priority: servers && servers.length > 0 ? Math.max(...servers.map((s) => s.priority)) + 1 : 0,
  });

  return (
    <div className="hm-panel">
      <h3>Usenet providers</h3>
      <p className="hm-muted">{mode === 'simple'
        ? 'Providers are the Usenet servers SABnzbd downloads from. The main one is tried first; backups fill in what it is missing.'
        : 'SABnzbd tries the lowest priority number first; the others are backups.'}</p>
      {error ? <p className="hm-error" role="alert">{error}</p> : null}
      {servers === null && !error ? <p className="hm-muted">Loading…</p> : null}
      {servers ? (
        <>
          <button type="button" className="hm-btn" onClick={() => { setChange(null); setEditing({ start: addStart(), passwordSet: false }); }}>+ Add provider</button>
          {servers.length === 0 ? <p className="hm-muted">No providers yet.</p> : null}
          <div className="hm-srv-list">
            {servers.map((s) => (
              <div key={s.name} className="hm-srv" data-server={s.name}>
                <strong>{s.name}</strong>{' '}
                <span className={`hm-pill${s.name === main ? ' on' : ''}`}>{!s.enabled ? 'Off' : s.name === main ? 'Main' : 'Backup'}</span>
                <div className="hm-muted">{`Port ${s.port}${s.ssl ? ' · SSL' : ''} · ${s.connections} connections`}</div>
                {mode === 'advanced' ? <div className="hm-muted">{`${s.host} · priority ${s.priority}${s.username ? ` · user ${s.username}` : ''}`}</div> : null}
                <div>
                  <button type="button" className="hm-pill" onClick={() => {
                    setChange(null);
                    setEditing({ start: { name: s.name, host: s.host, port: s.port, ssl: s.ssl, username: s.username, password: '', connections: s.connections, priority: s.priority, enabled: s.enabled }, passwordSet: s.password.set });
                  }}>Edit</button>{' '}
                  {s.enabled && s.name !== main
                    ? <><button type="button" className="hm-pill" onClick={() => void preview({ kind: 'server', op: 'make-main', name: s.name })}>Make this the main one</button>{' '}</>
                    : null}
                  <button type="button" className="hm-pill" onClick={() => setRemoving(s.name)}>Remove</button>
                </div>
                {removing === s.name ? (
                  <div className="hm-panel">
                    <p>{s.name === main ? `Remove ${s.name}? It is the main one: the next backup becomes the main one first.` : `Remove ${s.name}?`}</p>
                    <button type="button" className="hm-btn" onClick={() => void preview({ kind: 'server', op: 'remove', name: s.name })}>{`Yes, remove ${s.name}`}</button>{' '}
                    <button type="button" className="hm-pill" onClick={() => setRemoving(null)}>Cancel</button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}
      {editing ? <Editor key={editing.start.name ?? 'new'} start={editing.start} passwordSet={editing.passwordSet}
        onCancel={() => setEditing(null)} onSave={(input) => void preview({ kind: 'server', op: 'save', input })} /> : null}
      {change ? (
        <SettingsChange edit={change.edit} plan={change.plan} backupWhat="SABnzbd"
          onPlan={(plan) => setChange((c) => (c ? { ...c, plan } : c))} onDone={load} onClose={() => { setChange(null); load(); }} />
      ) : null}
    </div>
  );
}
