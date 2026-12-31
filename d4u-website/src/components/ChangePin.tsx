import { useState, type FormEvent } from 'react';
import { BACKEND_URL } from '../hooks/useStoreData';
import { customerHeaders, saveCustomerToken } from '../utils/customerSession';

/** Lets a signed-in customer replace the PIN the branch gave them. */
export function ChangePin() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setMessage({ ok: false, text: 'The two new PINs do not match.' });
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`${BACKEND_URL}/online-orders/auth/change-pin`, {
        method: 'POST',
        headers: customerHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ current_pin: current, new_pin: next }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || 'Could not change the PIN.');
      saveCustomerToken(data.token);
      setCurrent(''); setNext(''); setAgain(''); setOpen(false);
      setMessage({ ok: true, text: 'Your PIN has been changed.' });
    } catch (err: any) {
      setMessage({ ok: false, text: err.message || 'Network error' });
    } finally {
      setBusy(false);
    }
  };

  const field = (value: string, set: (v: string) => void, placeholder: string) => (
    <input type="password" inputMode="numeric" autoComplete="off" maxLength={6} pattern="[0-9]{4,6}" required placeholder={placeholder} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, ''))} className="w-full bg-[#1A1A1D] text-white rounded-xl px-4 py-3 border border-white/10 focus:border-[#D4AF37] outline-none" />
  );

  return (
    <div className="max-w-sm mx-auto px-4 py-6">
      {message && <p className={`text-sm text-center mb-3 ${message.ok ? 'text-emerald-400' : 'text-rose-400'}`}>{message.text}</p>}
      {open ? (
        <form onSubmit={submit} className="space-y-3 bg-[#16130B] border border-white/10 rounded-3xl p-5">
          {field(current, setCurrent, 'Current PIN')}
          {field(next, setNext, 'New PIN (4 to 6 digits)')}
          {field(again, setAgain, 'Repeat new PIN')}
          <button type="submit" disabled={busy} className="w-full bg-[#D4AF37] text-black font-black py-3 rounded-xl disabled:opacity-50">{busy ? 'Saving...' : 'Save new PIN'}</button>
          <button type="button" onClick={() => setOpen(false)} className="w-full text-sm text-gray-400">Cancel</button>
        </form>
      ) : (
        <button type="button" onClick={() => { setMessage(null); setOpen(true); }} className="block mx-auto text-sm font-bold text-[#D4AF37] underline">Change PIN</button>
      )}
    </div>
  );
}
