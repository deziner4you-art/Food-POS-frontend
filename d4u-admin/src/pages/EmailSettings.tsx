import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Mail, Send, Save, Trash2 } from 'lucide-react';
import { apiFetch } from '../utils/api';

/**
 * Brand email (SMTP) settings. The portal owner connects their own Gmail so
 * password-reset codes are sent from THEIR address. The App Password is never
 * shown again after saving.
 */
export default function EmailSettings() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [hasPassword, setHasPassword] = useState(false);
  const [form, setForm] = useState({ smtp_user: '', smtp_pass: '', from_name: '', smtp_host: 'smtp.gmail.com', smtp_port: 587, smtp_secure: false, enabled: true });
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch('/brand-settings/email');
      const d = await res.json();
      if (res.ok) {
        setConfigured(!!d.configured);
        setHasPassword(!!d.has_password);
        setForm(f => ({ ...f, smtp_user: d.smtp_user || '', from_name: d.from_name || '', smtp_host: d.smtp_host, smtp_port: d.smtp_port, smtp_secure: d.smtp_secure, enabled: d.enabled, smtp_pass: '' }));
      }
    } catch { /* shown as empty form */ } finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const errText = (d: any) => (Array.isArray(d?.message) ? d.message.join(', ') : d?.message) || 'Request failed';

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true); setMsg(null);
    try {
      const res = await apiFetch('/brand-settings/email', { method: 'PUT', body: JSON.stringify({ ...form, smtp_pass: form.smtp_pass || undefined }) });
      const d = await res.json();
      if (!res.ok) throw new Error(errText(d));
      toast.success('Email settings saved');
      await load();
    } catch (err: any) { setMsg({ ok: false, text: err.message }); } finally { setSaving(false); }
  };

  const sendTest = async () => {
    setTesting(true); setMsg(null);
    try {
      const res = await apiFetch('/brand-settings/email/test', { method: 'POST', body: JSON.stringify({ to: testTo }) });
      const d = await res.json();
      setMsg({ ok: res.ok, text: res.ok ? d.message : errText(d) });
    } catch (err: any) { setMsg({ ok: false, text: err.message }); } finally { setTesting(false); }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await apiFetch('/brand-settings/email', { method: 'DELETE' });
      toast.success('Email settings removed');
      setForm(f => ({ ...f, smtp_user: '', smtp_pass: '', from_name: '' }));
      await load();
    } finally { setSaving(false); }
  };

  const inp = 'w-full bg-slate-900 border border-slate-700 rounded-xl p-3 text-white outline-none focus:border-[#ec4899]';
  if (loading) return <div className="p-8 text-slate-400">Loading…</div>;

  return (
    <div className="p-8 max-w-2xl">
      <h1 className="text-2xl font-black text-white flex items-center gap-2 mb-1"><Mail size={22} /> Email Settings</h1>
      <p className="text-slate-400 text-sm mb-6">
        Connect your Gmail so password-reset codes are sent from your own address. Status:{' '}
        <b className={configured && form.enabled ? 'text-emerald-400' : 'text-amber-400'}>{configured ? (form.enabled ? 'Connected' : 'Disabled') : 'Not set'}</b>
      </p>

      <div className="bg-slate-800/60 border border-slate-700 rounded-xl p-4 text-xs text-slate-300 mb-6 space-y-1">
        <p className="font-bold text-white">How to get a Gmail App Password (free):</p>
        <p>1. Google Account → Security → turn ON 2-Step Verification.</p>
        <p>2. Google Account → Security → App passwords → create one named “D4U POS”.</p>
        <p>3. Paste the 16-character code below (your normal Gmail password will NOT work).</p>
        <p className="text-slate-400">Free Gmail can send about 500 emails/day — plenty for reset codes.</p>
      </div>

      <form onSubmit={save} className="space-y-4">
        <div><label className="block text-xs font-bold text-slate-400 mb-1">Gmail address</label>
          <input className={inp} type="email" value={form.smtp_user} onChange={e => setForm({ ...form, smtp_user: e.target.value })} placeholder="yourrestaurant@gmail.com" required /></div>
        <div><label className="block text-xs font-bold text-slate-400 mb-1">App Password {hasPassword && <span className="text-slate-500">(saved — leave blank to keep)</span>}</label>
          <input className={inp} type="password" autoComplete="new-password" value={form.smtp_pass} onChange={e => setForm({ ...form, smtp_pass: e.target.value })} placeholder={hasPassword ? '••••••••••••••••' : 'xxxx xxxx xxxx xxxx'} required={!hasPassword} /></div>
        <div><label className="block text-xs font-bold text-slate-400 mb-1">Sender name (optional)</label>
          <input className={inp} value={form.from_name} onChange={e => setForm({ ...form, from_name: e.target.value })} placeholder="Your Restaurant Name" /></div>
        <details className="text-xs text-slate-400">
          <summary className="cursor-pointer">Advanced (non-Gmail SMTP)</summary>
          <div className="grid grid-cols-3 gap-3 mt-3">
            <input className={inp} value={form.smtp_host} onChange={e => setForm({ ...form, smtp_host: e.target.value })} placeholder="smtp host" />
            <input className={inp} type="number" value={form.smtp_port} onChange={e => setForm({ ...form, smtp_port: Number(e.target.value) })} placeholder="port" />
            <label className="flex items-center gap-2 text-slate-300"><input type="checkbox" checked={form.smtp_secure} onChange={e => setForm({ ...form, smtp_secure: e.target.checked })} /> SSL (465)</label>
          </div>
        </details>
        <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} /> Use this email for my portal</label>

        {msg && <p className={`text-sm font-bold ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>{msg.text}</p>}

        <div className="flex gap-3">
          <button type="submit" disabled={saving} className="flex items-center gap-2 bg-[#ec4899] hover:bg-pink-600 text-white font-bold px-5 py-3 rounded-xl disabled:opacity-50"><Save size={16} /> {saving ? 'Saving…' : 'Save'}</button>
          {configured && <button type="button" onClick={remove} disabled={saving} className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 text-white font-bold px-5 py-3 rounded-xl"><Trash2 size={16} /> Remove</button>}
        </div>
      </form>

      {configured && (
        <div className="mt-8 border-t border-slate-700 pt-6">
          <label className="block text-xs font-bold text-slate-400 mb-1">Send a test email to</label>
          <div className="flex gap-3">
            <input className={inp} type="email" value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="you@example.com" />
            <button type="button" onClick={sendTest} disabled={testing || !testTo} className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-5 rounded-xl disabled:opacity-50 whitespace-nowrap"><Send size={16} /> {testing ? 'Sending…' : 'Send test'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
