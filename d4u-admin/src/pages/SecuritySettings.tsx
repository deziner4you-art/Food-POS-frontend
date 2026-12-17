import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import { ShieldCheck, ShieldOff, Copy, Download, KeyRound } from 'lucide-react';
import { apiFetch } from '../utils/api';

type Status = { enabled: boolean; enabled_at: string | null; recovery_codes_remaining: number };

const errText = (d: any) => (Array.isArray(d?.message) ? d.message.join(', ') : d?.message) || 'Request failed';

/**
 * Google Authenticator (TOTP) self-service: enable with a QR code, get
 * one-time recovery codes, or turn it off again (needs a current code).
 */
export default function SecuritySettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/auth/2fa/status');
      if (res.ok) setStatus(await res.json());
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const call = async (path: string, body?: object) => {
    const res = await apiFetch(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(errText(d));
    return d;
  };

  const startSetup = async () => {
    setError(''); setBusy(true);
    try {
      const d = await call('/auth/2fa/setup');
      const qr = await QRCode.toDataURL(d.otpauth_uri, { width: 240, margin: 1 });
      setSetup({ secret: d.secret, uri: d.otpauth_uri, qr });
      setCode('');
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const confirmEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      const d = await call('/auth/2fa/enable', { code: code.trim() });
      setRecovery(d.recovery_codes);
      setSaved(false);
      setSetup(null);
      setCode('');
      toast.success('Google Authenticator is now ON');
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const confirmDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      await call('/auth/2fa/disable', { code: code.trim() });
      toast.success('Google Authenticator turned off');
      setDisabling(false);
      setCode('');
      await load();
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };

  const copyCodes = async () => {
    if (!recovery) return;
    try { await navigator.clipboard.writeText(recovery.join('\n')); toast.success('Recovery codes copied'); }
    catch { toast.error('Copy failed — select and copy them manually'); }
  };
  const downloadCodes = () => {
    if (!recovery) return;
    const url = URL.createObjectURL(new Blob([`D4U POS recovery codes\n(each works once)\n\n${recovery.join('\n')}\n`], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'd4u-recovery-codes.txt'; a.click();
    URL.revokeObjectURL(url);
  };

  const card = 'bg-slate-800 border border-slate-700 rounded-2xl p-6';
  const input = 'w-full bg-slate-900 border border-slate-700 rounded-xl p-3 text-white focus:border-emerald-400 outline-none tracking-[0.4em] text-center text-lg';

  if (loading) return <div className="p-8 text-slate-400">Loading…</div>;

  return (
    <div className="p-8 max-w-2xl mx-auto text-white space-y-6">
      <div>
        <h1 className="text-3xl font-black flex items-center gap-3"><KeyRound className="text-emerald-400" /> Security — Google Authenticator</h1>
        <p className="text-slate-400 mt-2 text-sm">
          Add a second step to your login. Even if someone learns your PIN, they cannot sign in — or delete a brand or record a
          subscription payment — without the 6-digit code from your phone.
        </p>
      </div>

      {/* Recovery codes (shown once, right after enabling) */}
      {recovery && (
        <div className={`${card} border-amber-500/40`}>
          <h2 className="font-bold text-amber-300 mb-1">Save your recovery codes</h2>
          <p className="text-slate-400 text-sm mb-4">
            If you lose your phone, each of these codes can be used <b>once</b> instead of the 6-digit code. They are shown only now.
          </p>
          <div className="grid grid-cols-2 gap-2 font-mono text-lg bg-slate-900 rounded-xl p-4 mb-4">
            {recovery.map(c => <span key={c}>{c}</span>)}
          </div>
          <div className="flex gap-2 mb-4">
            <button onClick={copyCodes} className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 px-4 py-2 rounded-xl text-sm font-bold"><Copy size={16} /> Copy</button>
            <button onClick={downloadCodes} className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 px-4 py-2 rounded-xl text-sm font-bold"><Download size={16} /> Download .txt</button>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-300 mb-4">
            <input type="checkbox" checked={saved} onChange={e => setSaved(e.target.checked)} /> I have saved these codes somewhere safe
          </label>
          <button disabled={!saved} onClick={() => setRecovery(null)} className="bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 px-5 py-2 rounded-xl font-bold">Done</button>
        </div>
      )}

      {!recovery && status && (
        <div className={card}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              {status.enabled ? <ShieldCheck className="text-emerald-400" size={28} /> : <ShieldOff className="text-slate-500" size={28} />}
              <div>
                <p className="font-bold">{status.enabled ? 'Authenticator is ON' : 'Authenticator is OFF'}</p>
                {status.enabled && (
                  <p className="text-xs text-slate-400">
                    Since {status.enabled_at ? new Date(status.enabled_at).toLocaleDateString() : '—'} · {status.recovery_codes_remaining} recovery codes left
                  </p>
                )}
              </div>
            </div>
            {!status.enabled && !setup && (
              <button onClick={startSetup} disabled={busy} className="bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 px-5 py-2 rounded-xl font-bold">Set up</button>
            )}
            {status.enabled && !disabling && (
              <button onClick={() => { setDisabling(true); setError(''); setCode(''); }} className="bg-slate-700 hover:bg-red-600 px-5 py-2 rounded-xl font-bold text-sm">Turn off</button>
            )}
          </div>

          {setup && (
            <form onSubmit={confirmEnable} className="mt-6 space-y-4">
              <ol className="text-sm text-slate-300 list-decimal ml-5 space-y-1">
                <li>Install <b>Google Authenticator</b> (or any TOTP app) on your phone.</li>
                <li>Tap <b>+ → Scan a QR code</b> and scan this code.</li>
                <li>Type the 6-digit code the app shows to finish.</li>
              </ol>
              <div className="flex flex-col items-center gap-2">
                <img src={setup.qr} alt="Authenticator QR code" className="rounded-xl bg-white p-2" width={240} height={240} />
                <p className="text-xs text-slate-400">Can’t scan? Enter this key manually:</p>
                <code className="text-sm bg-slate-900 px-3 py-1 rounded-lg select-all break-all text-center">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
              </div>
              <input className={input} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} required autoFocus />
              <div className="flex gap-2">
                <button type="submit" disabled={busy || code.length !== 6} className="flex-1 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 py-3 rounded-xl font-bold">Verify & turn on</button>
                <button type="button" onClick={() => { setSetup(null); setError(''); }} className="px-5 bg-slate-700 hover:bg-slate-600 rounded-xl font-bold">Cancel</button>
              </div>
            </form>
          )}

          {disabling && (
            <form onSubmit={confirmDisable} className="mt-6 space-y-3">
              <p className="text-sm text-slate-300">Enter a current 6-digit code (or a recovery code) to turn Authenticator off.</p>
              <input className={input} autoComplete="one-time-code" placeholder="123456" value={code}
                onChange={e => setCode(e.target.value.replace(/[^0-9A-Za-z-]/g, '').slice(0, 11))} required autoFocus />
              <div className="flex gap-2">
                <button type="submit" disabled={busy || code.length < 6} className="flex-1 bg-red-500 hover:bg-red-600 disabled:opacity-40 py-3 rounded-xl font-bold">Turn off</button>
                <button type="button" onClick={() => { setDisabling(false); setError(''); }} className="px-5 bg-slate-700 hover:bg-slate-600 rounded-xl font-bold">Cancel</button>
              </div>
            </form>
          )}

          {error && <p className="mt-4 text-red-400 text-sm font-bold">{error}</p>}
        </div>
      )}
    </div>
  );
}
