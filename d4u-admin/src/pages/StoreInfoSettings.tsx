import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { KeyRound, Printer, Save } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { useAdminContext } from '../context/AdminContext';

const errText = (d: any) => (Array.isArray(d?.message) ? d.message.join(', ') : d?.message) || 'Request failed';
const input = 'w-full bg-stitch-bg border border-stitch-border rounded-xl px-4 py-2 text-white outline-none';
const button = 'flex items-center gap-2 bg-emerald-500 text-black font-black px-5 py-2 rounded-xl disabled:opacity-50';

/**
 * Per-branch details printed on every receipt, and the owner's discount key.
 * Owner roles only (the server enforces it).
 */
export default function StoreInfoSettings() {
  const { branches, selectedBranchId } = useAdminContext();
  const [storeId, setStoreId] = useState<number | null>(selectedBranchId);
  const [form, setForm] = useState({ address: '', phone: '', footer: '' });
  const [keySet, setKeySet] = useState(false);
  const [key, setKey] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!storeId && branches.length) setStoreId(selectedBranchId ?? branches[0].id);
  }, [branches, selectedBranchId, storeId]);

  const load = useCallback(async () => {
    if (!storeId) return;
    setLoaded(false);
    setForm({ address: '', phone: '', footer: '' });
    setKey('');
    setConfirmKey('');
    const [info, status] = await Promise.all([apiFetch(`/stores/${storeId}/receipt-info`), apiFetch(`/discounts/key/${storeId}`)]);
    if (info.ok) {
      const d = await info.json();
      setForm({ address: d.address, phone: d.phone, footer: d.footer });
      setLoaded(true);
    } else {
      toast.error(errText(await info.json().catch(() => ({}))));
    }
    setKeySet(status.ok ? !!(await status.json()).is_set : false);
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  const send = async (path: string, method: string, body: object, done: string) => {
    setBusy(true);
    try {
      const res = await apiFetch(path, { method, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(errText(d));
      toast.success(done);
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveKey = (e: React.FormEvent) => {
    e.preventDefault();
    if (key.length < 6) return toast.error('Discount key must be at least 6 characters');
    if (key !== confirmKey) return toast.error('The two keys do not match');
    send(`/discounts/key/${storeId}`, 'PUT', { key }, 'Discount key saved');
  };

  return (
    <div className="p-8 max-w-2xl space-y-8">
      <div>
        <h1 className="text-2xl font-black text-white">Store Info &amp; Discount Key</h1>
        <p className="text-stitch-muted text-sm mt-1">Set separately for each branch or franchise.</p>
      </div>

      <label className="block">
        <span className="text-sm text-stitch-muted">Branch</span>
        <select className={input} value={storeId ?? ''} onChange={(e) => setStoreId(Number(e.target.value))}>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>

      <form
        className="bg-stitch-panel border border-stitch-border rounded-2xl p-6 space-y-4"
        onSubmit={(e) => { e.preventDefault(); send(`/stores/${storeId}/receipt-info`, 'PATCH', form, 'Receipt details saved'); }}
      >
        <h2 className="flex items-center gap-2 font-black text-white"><Printer size={18} /> Receipt details</h2>
        <label className="block">
          <span className="text-sm text-stitch-muted">Address</span>
          <input className={input} maxLength={200} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
        </label>
        <label className="block">
          <span className="text-sm text-stitch-muted">Phone</span>
          <input className={input} maxLength={40} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
        </label>
        <label className="block">
          <span className="text-sm text-stitch-muted">Footer line (optional)</span>
          <input className={input} maxLength={200} value={form.footer} onChange={(e) => setForm({ ...form, footer: e.target.value })} />
        </label>
        <p className="text-xs text-stitch-muted">The website of this branch shows the same address and phone.</p>
        <button type="submit" className={button} disabled={busy || !loaded}><Save size={16} /> Save</button>
      </form>

      <form className="bg-stitch-panel border border-stitch-border rounded-2xl p-6 space-y-4" onSubmit={saveKey}>
        <h2 className="flex items-center gap-2 font-black text-white"><KeyRound size={18} /> Discount key</h2>
        <p className="text-sm text-stitch-muted">
          {keySet ? 'A key is set.' : 'No key yet: nobody can give a manual discount at this branch.'} A manager needs this key,
          given by you, to apply a discount at the till. Change it whenever you like.
        </p>
        <input type="password" autoComplete="new-password" placeholder="New discount key" className={input} value={key} onChange={(e) => setKey(e.target.value)} />
        <input type="password" autoComplete="new-password" placeholder="Repeat the key" className={input} value={confirmKey} onChange={(e) => setConfirmKey(e.target.value)} />
        <div className="flex gap-3">
          <button type="submit" className={button} disabled={busy || !loaded || !key}><Save size={16} /> {keySet ? 'Change key' : 'Set key'}</button>
          {keySet && (
            <button type="button" disabled={busy} className="px-5 py-2 rounded-xl border border-red-400 text-red-400 font-bold"
              onClick={() => send(`/discounts/key/${storeId}`, 'PUT', { key: '' }, 'Key removed: discounts are now off')}>
              Turn discounts off
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
