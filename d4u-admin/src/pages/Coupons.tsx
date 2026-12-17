import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import { Ticket, Printer, Plus, Ban, CheckCircle2, X } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { useAdminContext } from '../context/AdminContext';

type Coupon = {
  id: number; code: string; title: string; discount_type: 'PERCENT' | 'FIXED'; discount_value: number;
  max_discount_amount: number | null; min_order_amount: number; max_uses: number; used_count: number;
  valid_from: string | null; valid_until: string | null; status: 'ACTIVE' | 'DISABLED';
};

const errText = (d: any) => (Array.isArray(d?.message) ? d.message.join(', ') : d?.message) || 'Request failed';
const describe = (c: Coupon) => (c.discount_type === 'PERCENT' ? `${c.discount_value}% off` : `Rs. ${c.discount_value} off`);

/** QR image for a coupon. The QR encodes exactly the printed code, so scanning and typing are interchangeable. */
function CouponQR({ code, size = 96 }: { code: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(code, { width: size * 2, margin: 1, errorCorrectionLevel: 'M' }).then(u => { if (live) setSrc(u); });
    return () => { live = false; };
  }, [code, size]);
  return src ? <img src={src} alt={`QR ${code}`} width={size} height={size} /> : <div style={{ width: size, height: size }} />;
}

/**
 * Coupon manager: create single codes or a printable batch. Each coupon has a
 * human-readable code (D4U-XXXX-XXXX) and a QR code of that same string, so
 * the POS can redeem either by scanning or by typing.
 */
export default function Coupons() {
  const { activeBrandId, brands } = useAdminContext();
  const brandId = activeBrandId || brands?.[0]?.id || null;

  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [sheet, setSheet] = useState<Coupon[] | null>(null);
  const [form, setForm] = useState({
    title: '', discount_type: 'PERCENT' as 'PERCENT' | 'FIXED', discount_value: 10, max_discount_amount: '',
    min_order_amount: '', max_uses: 1, quantity: 1, code: '', valid_from: '', valid_until: '',
  });

  const load = useCallback(async () => {
    if (!brandId) return;
    try {
      const res = await apiFetch(`/coupons?brand_id=${brandId}`);
      const d = await res.json();
      if (res.ok) setCoupons(d);
      else setError(errText(d));
    } finally { setLoading(false); }
  }, [brandId]);
  useEffect(() => { load(); }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setSaving(true);
    try {
      const res = await apiFetch('/coupons', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: brandId,
          title: form.title,
          discount_type: form.discount_type,
          discount_value: Number(form.discount_value),
          max_discount_amount: form.max_discount_amount ? Number(form.max_discount_amount) : undefined,
          min_order_amount: form.min_order_amount ? Number(form.min_order_amount) : undefined,
          max_uses: Number(form.max_uses),
          quantity: Number(form.quantity),
          code: form.code.trim() || undefined,
          valid_from: form.valid_from || undefined,
          valid_until: form.valid_until || undefined,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(errText(d));
      toast.success(`${d.length} coupon${d.length > 1 ? 's' : ''} created`);
      setSheet(d);            // open the printable sheet straight away
      setForm(f => ({ ...f, title: '', code: '' }));
      await load();
    } catch (err: any) { setError(err.message); } finally { setSaving(false); }
  };

  const toggle = async (c: Coupon) => {
    const status = c.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    const res = await apiFetch(`/coupons/${c.id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
    if (res.ok) { toast.success(status === 'ACTIVE' ? 'Coupon enabled' : 'Coupon disabled'); load(); }
    else toast.error(errText(await res.json().catch(() => ({}))));
  };

  const stats = useMemo(() => ({
    total: coupons.length,
    used: coupons.filter(c => c.used_count >= c.max_uses).length,
    active: coupons.filter(c => c.status === 'ACTIVE' && c.used_count < c.max_uses).length,
  }), [coupons]);

  const field = 'w-full bg-slate-900 border border-slate-700 rounded-xl p-2.5 text-white text-sm focus:border-yellow-400 outline-none';
  const label = 'block text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1';

  return (
    <div className="p-8 text-white max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-3xl font-black flex items-center gap-3"><Ticket className="text-yellow-400" /> Coupons & QR Codes</h1>
        <p className="text-slate-400 text-sm mt-1">
          Every coupon has a typeable code and a QR code of that same code. Cashiers can scan it with the POS camera or a barcode
          scanner, or type it in by hand.
        </p>
      </div>

      <form onSubmit={create} className="bg-slate-800 border border-slate-700 rounded-2xl p-6 grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="col-span-2"><label className={label}>Title</label>
          <input className={field} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Eid Special" required /></div>
        <div><label className={label}>Type</label>
          <select className={field} value={form.discount_type} onChange={e => setForm({ ...form, discount_type: e.target.value as any })}>
            <option value="PERCENT">Percent (%)</option><option value="FIXED">Fixed amount (Rs.)</option>
          </select></div>
        <div><label className={label}>{form.discount_type === 'PERCENT' ? 'Percent' : 'Amount (Rs.)'}</label>
          <input className={field} type="number" min={1} max={form.discount_type === 'PERCENT' ? 100 : undefined} step="any" value={form.discount_value}
            onChange={e => setForm({ ...form, discount_value: Number(e.target.value) })} required /></div>
        {form.discount_type === 'PERCENT' && (
          <div><label className={label}>Max discount (Rs., optional)</label>
            <input className={field} type="number" min={1} value={form.max_discount_amount} onChange={e => setForm({ ...form, max_discount_amount: e.target.value })} /></div>)}
        <div><label className={label}>Min order (Rs.)</label>
          <input className={field} type="number" min={0} value={form.min_order_amount} onChange={e => setForm({ ...form, min_order_amount: e.target.value })} /></div>
        <div><label className={label}>Uses per code</label>
          <input className={field} type="number" min={1} value={form.max_uses} onChange={e => setForm({ ...form, max_uses: Number(e.target.value) })} required /></div>
        <div><label className={label}>How many codes</label>
          <input className={field} type="number" min={1} max={500} value={form.quantity} onChange={e => setForm({ ...form, quantity: Number(e.target.value) })} required /></div>
        <div><label className={label}>Valid from</label>
          <input className={field} type="datetime-local" value={form.valid_from} onChange={e => setForm({ ...form, valid_from: e.target.value })} /></div>
        <div><label className={label}>Valid until</label>
          <input className={field} type="datetime-local" value={form.valid_until} onChange={e => setForm({ ...form, valid_until: e.target.value })} /></div>
        {Number(form.quantity) === 1 && (
          <div><label className={label}>Custom code (optional)</label>
            <input className={field} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} placeholder="auto-generated" maxLength={24} /></div>)}
        <div className="col-span-2 md:col-span-4 flex items-center gap-4">
          <button type="submit" disabled={saving || !brandId} className="flex items-center gap-2 bg-yellow-500 hover:bg-yellow-600 disabled:opacity-50 text-black font-black px-6 py-3 rounded-xl">
            <Plus size={18} /> {saving ? 'Creating…' : 'Create coupons'}
          </button>
          {error && <p className="text-red-400 text-sm font-bold">{error}</p>}
        </div>
      </form>

      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-400">{stats.total} total · {stats.active} usable · {stats.used} used up</p>
        <button onClick={() => setSheet(coupons.filter(c => c.status === 'ACTIVE' && c.used_count < c.max_uses))}
          disabled={stats.active === 0} className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 disabled:opacity-40 px-4 py-2 rounded-xl text-sm font-bold">
          <Printer size={16} /> Print all usable
        </button>
      </div>

      <div className="bg-slate-800 border border-slate-700 rounded-2xl overflow-hidden">
        {loading ? <p className="p-6 text-slate-400">Loading…</p> : coupons.length === 0 ? <p className="p-6 text-slate-400">No coupons yet.</p> : (
          <table className="w-full text-sm">
            <thead className="bg-slate-900/60 text-slate-400 text-xs uppercase">
              <tr><th className="p-3 text-left">QR</th><th className="p-3 text-left">Code</th><th className="p-3 text-left">Offer</th>
                <th className="p-3 text-left">Used</th><th className="p-3 text-left">Valid</th><th className="p-3 text-left">Status</th><th className="p-3" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-700/50">
              {coupons.map(c => (
                <tr key={c.id}>
                  <td className="p-3"><div className="bg-white p-1 rounded w-fit"><CouponQR code={c.code} size={56} /></div></td>
                  <td className="p-3"><div className="font-mono font-bold text-base select-all">{c.code}</div><div className="text-xs text-slate-400">{c.title}</div></td>
                  <td className="p-3">{describe(c)}{c.min_order_amount > 0 && <div className="text-xs text-slate-400">min Rs. {c.min_order_amount}</div>}</td>
                  <td className="p-3">{c.used_count} / {c.max_uses}</td>
                  <td className="p-3 text-xs text-slate-300">{c.valid_from ? new Date(c.valid_from).toLocaleDateString() : '—'} → {c.valid_until ? new Date(c.valid_until).toLocaleDateString() : '∞'}</td>
                  <td className="p-3">{c.status === 'DISABLED'
                    ? <span className="text-red-400 font-bold">Disabled</span>
                    : c.used_count >= c.max_uses ? <span className="text-slate-400 font-bold">Used</span>
                    : <span className="text-emerald-400 font-bold">Active</span>}</td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <button title="Print" onClick={() => setSheet([c])} className="p-2 hover:bg-slate-700 rounded-lg"><Printer size={16} /></button>
                    <button title={c.status === 'ACTIVE' ? 'Disable' : 'Enable'} onClick={() => toggle(c)} className="p-2 hover:bg-slate-700 rounded-lg">
                      {c.status === 'ACTIVE' ? <Ban size={16} className="text-red-400" /> : <CheckCircle2 size={16} className="text-emerald-400" />}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Printable sheet: on paper only the cards are shown */}
      {sheet && (
        <div className="fixed inset-0 z-50 bg-white text-black overflow-auto" id="coupon-sheet-wrap">
          <style>{`@media print { body * { visibility: hidden } #coupon-sheet, #coupon-sheet * { visibility: visible } #coupon-sheet { position: absolute; left: 0; top: 0; width: 100% } .no-print { display: none !important } }`}</style>
          <div className="no-print sticky top-0 bg-slate-900 text-white p-4 flex items-center justify-between">
            <span className="font-bold">{sheet.length} coupon{sheet.length === 1 ? '' : 's'} ready to print</span>
            <div className="flex gap-2">
              <button onClick={() => window.print()} className="flex items-center gap-2 bg-yellow-500 text-black font-black px-5 py-2 rounded-xl"><Printer size={16} /> Print</button>
              <button onClick={() => setSheet(null)} className="flex items-center gap-2 bg-slate-700 px-4 py-2 rounded-xl font-bold"><X size={16} /> Close</button>
            </div>
          </div>
          <div id="coupon-sheet" className="p-6 grid grid-cols-2 md:grid-cols-3 gap-4">
            {sheet.map(c => (
              <div key={c.id} className="border-2 border-dashed border-slate-400 rounded-xl p-4 flex flex-col items-center text-center break-inside-avoid">
                <div className="text-lg font-black">{c.title}</div>
                <div className="text-3xl font-black my-1">{describe(c)}</div>
                <CouponQR code={c.code} size={150} />
                <div className="font-mono font-black text-xl tracking-wider mt-2">{c.code}</div>
                <div className="text-[11px] text-slate-600 mt-1">
                  {c.min_order_amount > 0 ? `Min order Rs. ${c.min_order_amount} · ` : ''}
                  {c.valid_until ? `Valid until ${new Date(c.valid_until).toLocaleDateString()}` : 'No expiry'} · {c.max_uses === 1 ? 'Single use' : `${c.max_uses} uses`}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
