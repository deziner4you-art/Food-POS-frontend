import { useState } from 'react';
import { apiFetch } from './api';

/**
 * Gives a customer a website PIN (first one, or a new one if forgotten), by
 * phone number so it also works for branches without the CRM module.
 * The PIN is shown once; the server only keeps its hash.
 */
export function WebPinButton({ phone: knownPhone }: { phone?: string }) {
  const [typed, setTyped] = useState('');
  const phone = (knownPhone ?? typed).trim();
  const [step, setStep] = useState<'idle' | 'confirm' | 'busy'>('idle');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  const create = async () => {
    setStep('busy');
    setError('');
    try {
      const res = await apiFetch('/online-orders/web-pin', {
        method: 'POST',
        auth: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Could not create the PIN.');
      setPin(data.pin);
    } catch (e: any) {
      setError(e.message || 'Could not create the PIN.');
    }
    setStep('idle');
  };

  const button = { padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-panel)', color: 'var(--accent-yellow)', fontWeight: 'bold', fontSize: '0.75rem', cursor: 'pointer' } as const;

  return (
    <div style={{ padding: '10px 20px 0', fontSize: '0.8rem', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
      {pin ? (
        <span>
          Website PIN for {phone}: <b style={{ color: '#4edea3', fontSize: '1.1rem', letterSpacing: '3px' }}>{pin}</b> (tell the customer now, it is not shown again)
          {knownPhone === undefined && (
            <button type="button" style={{ ...button, marginLeft: '10px' }} onClick={() => { setPin(''); setTyped(''); }}>Done</button>
          )}
        </span>
      ) : step === 'confirm' ? (
        <>
          <span>Is this really the owner of {phone}? Any old PIN stops working.</span>
          <button type="button" style={button} onClick={create}>Yes, create PIN</button>
          <button type="button" style={button} onClick={() => setStep('idle')}>Cancel</button>
        </>
      ) : (
        <>
          {knownPhone === undefined && (
            <input type="tel" placeholder="Customer phone for website PIN" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ ...button, color: 'white', fontWeight: 'normal', cursor: 'text', width: '240px' }} />
          )}
          <button type="button" style={button} disabled={step === 'busy' || !phone} onClick={() => { setError(''); setStep('confirm'); }}>
            {step === 'busy' ? 'Creating...' : 'Website PIN (new / reset)'}
          </button>
        </>
      )}
      {error && <span style={{ color: '#f87171' }}>{error}</span>}
    </div>
  );
}
