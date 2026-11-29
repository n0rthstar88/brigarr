import { useEffect, useState } from 'react';
import { addAdminAccount, getSettingsAccounts, saveOidc, totpConfirmSelf, totpStartSelf, type AdminAccount } from '../../api';
import { QrCode } from '../../components/QrCode';

/** Setup wizard: Settings → Sign-in — admin accounts, your authenticator, single sign-on (optional). */
export function SignInTab() {
  const [data, setData] = useState<Awaited<ReturnType<typeof getSettingsAccounts>> | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [totp, setTotp] = useState<{ token: string; otpauth: string } | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [oidc, setOidc] = useState({ issuer: '', clientId: '', clientSecret: '', redirectUrl: '' });
  const load = () => { getSettingsAccounts().then(setData, () => setMsg({ ok: false, text: 'Could not load the accounts.' })); };
  useEffect(load, []);
  const fail = (e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : 'That didn’t work.' });
  const me: AdminAccount | undefined = data?.accounts.find((a) => a.id === data.you);

  return (
    <div className="hm-panel">
      <h3>Sign-in</h3>
      {msg ? <p className={msg.ok ? 'hm-ok' : 'hm-error'} role="status">{msg.text}</p> : null}
      <h4>Admin accounts</h4>
      <ul className="hm-list">{(data?.accounts ?? []).map((a) => <li key={a.id}><b>{a.username}</b> <span className="hm-muted">{a.role === 'owner' ? 'Owner' : 'Admin'}{a.totp ? ' · authenticator on' : ''}</span></li>)}</ul>
      <div className="hm-field"><label htmlFor="si-name">New admin name</label> <input id="si-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="hm-field"><label htmlFor="si-pw">Their password</label> <input id="si-pw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
      <button type="button" className="hm-btn" disabled={!name.trim() || pw.length < 10} onClick={() => { void addAdminAccount(name.trim(), pw).then(() => { setName(''); setPw(''); setMsg({ ok: true, text: 'Admin added.' }); load(); }, fail); }}>Add admin</button>
      {pw && pw.length < 10 ? <p className="hm-muted">The password needs at least 10 characters.</p> : null}

      {me ? (
        <>
          <h4>Your authenticator</h4>
          {me.totp && !recovery ? <p className="hm-ok">On ✓</p> : null}
          {!me.totp && !totp && !recovery ? <button type="button" className="hm-pill" onClick={() => { void totpStartSelf().then(setTotp, fail); }}>Turn on an authenticator app</button> : null}
          {totp && !recovery ? (
            <>
              <QrCode text={totp.otpauth} size={180} label="QR code for your authenticator app" />
              <div className="hm-field"><label htmlFor="si-code">Code from the app</label> <input id="si-code" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} /></div>
              <button type="button" className="hm-btn" disabled={!/^\d{6}$/.test(code.trim())} onClick={() => { void totpConfirmSelf(totp.token, code.trim()).then((r) => { setRecovery(r.recovery); load(); }, fail); }}>Turn it on</button>
            </>
          ) : null}
          {recovery ? <><p>Recovery codes — shown once, save them now:</p><ul className="hm-codes">{recovery.map((c) => <li key={c}><code>{c}</code></li>)}</ul></> : null}
        </>
      ) : null}

      <h4>Single sign-on (optional)</h4>
      {data?.oidc ? <p className="hm-muted">{`On: ${data.oidc.issuer} (client ${data.oidc.clientId}).`}</p> : <p className="hm-muted">Off. Brigarr’s own accounts work without it.</p>}
      {(['issuer', 'clientId', 'clientSecret', 'redirectUrl'] as const).map((k) => (
        <div key={k} className="hm-field"><label htmlFor={`oidc-${k}`}>{{ issuer: 'Issuer address', clientId: 'Client ID', clientSecret: 'Client secret', redirectUrl: 'Redirect address' }[k]}</label>{' '}
          <input id={`oidc-${k}`} type={k === 'clientSecret' ? 'password' : 'text'} autoComplete="off" value={oidc[k]} onChange={(e) => setOidc({ ...oidc, [k]: e.target.value.trim() })} /></div>
      ))}
      <button type="button" className="hm-pill" disabled={Object.values(oidc).some((v) => !v)} onClick={() => { void saveOidc(oidc).then(() => setMsg({ ok: true, text: 'Saved. Brigarr is restarting to use it.' }), fail); }}>Test and save</button>
    </div>
  );
}
