import React, { useState } from 'react';

interface Props {
  backendUrl: string;
  onClose: () => void;
}

/**
 * Forgot-password flow (email OTP). Step 1: enter phone/email -> code is
 * emailed. Step 2: enter code + new password. No browser dialogs; all
 * feedback is rendered inline. Self-contained (inline styles) so the same file
 * can be dropped into any D4U front-end.
 */
export default function ForgotPasswordModal({ backendUrl, onClose }: Props) {
  const [step, setStep] = useState<'request' | 'reset' | 'done'>('request');
  const [identifier, setIdentifier] = useState('');
  const [otp, setOtp] = useState('');
  // Accounts with Google Authenticator can reset with an authenticator (or recovery) code instead of email.
  const [useTotp, setUseTotp] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const post = async (path: string, body: object) => {
    const res = await fetch(`${backendUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const m = Array.isArray(data.message) ? data.message.join(', ') : data.message;
      throw new Error(res.status === 429 ? 'Too many attempts. Please wait a few minutes and try again.' : m || 'Request failed');
    }
    return data;
  };

  const sendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(''); setInfo(''); setBusy(true);
    try {
      const data = await post('/auth/forgot-password', { identifier: identifier.trim() });
      setInfo(data.message);
      setStep('reset');
    } catch (err: any) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const resetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPin.length < 4) { setError('New password must be at least 4 characters.'); return; }
    if (newPin !== confirmPin) { setError('Passwords do not match.'); return; }
    setBusy(true);
    try {
      const data = await post('/auth/reset-password', { identifier: identifier.trim(), ...(useTotp ? { totp_code: otp.trim() } : { otp: otp.trim() }), new_pin: newPin });
      setInfo(data.message);
      setStep('done');
    } catch (err: any) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const input: React.CSSProperties = { width: '100%', padding: '12px', border: '1px solid #cbd5e1', borderRadius: 10, fontSize: 15, boxSizing: 'border-box', color: '#0f172a', background: '#fff' };
  const btn: React.CSSProperties = { width: '100%', padding: 12, border: 'none', borderRadius: 10, background: '#ec4899', color: '#fff', fontWeight: 700, fontSize: 15, cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.6 : 1 };
  const link: React.CSSProperties = { background: 'none', border: 'none', color: '#64748b', fontSize: 13, cursor: 'pointer', textDecoration: 'underline' };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000, padding: 16 }}>
      <div style={{ background: '#fff', borderRadius: 16, padding: 28, width: '100%', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 12, boxShadow: '0 20px 50px rgba(0,0,0,0.5)' }}>
        <h3 style={{ margin: 0, color: '#0f172a', fontSize: 20, textAlign: 'center' }}>Reset Password</h3>

        {step === 'request' && (
          <form onSubmit={sendCode} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <p style={{ margin: 0, color: '#475569', fontSize: 13, textAlign: 'center' }}>
              Enter your login phone number (or account email). A 6-digit code will be emailed to the email saved on your account.
            </p>
            <input style={input} value={identifier} onChange={e => setIdentifier(e.target.value)} placeholder="Phone number or email" required autoFocus />
            {error && <p style={{ margin: 0, color: '#dc2626', fontSize: 13, textAlign: 'center' }}>{error}</p>}
            <button type="submit" style={btn} disabled={busy || !identifier.trim()}>{busy ? 'Sending…' : 'Send verification code'}</button>
            <button type="button" style={link} disabled={busy || !identifier.trim()} onClick={() => { setError(''); setInfo(''); setUseTotp(true); setStep('reset'); }}>Use Google Authenticator instead</button>
            <p style={{ margin: 0, color: '#94a3b8', fontSize: 12, textAlign: 'center' }}>No email on your account? Ask your manager/admin to reset it.</p>
          </form>
        )}

        {step === 'reset' && (
          <form onSubmit={resetPin} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {info && <p style={{ margin: 0, color: '#166534', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: 8, fontSize: 12, textAlign: 'center' }}>{info}</p>}
            {useTotp && <p style={{ margin: 0, color: '#475569', fontSize: 13, textAlign: 'center' }}>Enter the 6-digit code from your Google Authenticator app (or a recovery code).</p>}
            <input style={{ ...input, letterSpacing: 8, textAlign: 'center', fontSize: 20 }} value={otp} onChange={e => setOtp(useTotp ? e.target.value.replace(/[^0-9A-Za-z-]/g, '').slice(0, 11) : e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder={useTotp ? '123456' : '000000'} inputMode={useTotp ? 'text' : 'numeric'} required autoFocus />
            <input style={input} type="password" autoComplete="new-password" value={newPin} onChange={e => setNewPin(e.target.value)} placeholder="New password / PIN" required />
            <input style={input} type="password" autoComplete="new-password" value={confirmPin} onChange={e => setConfirmPin(e.target.value)} placeholder="Confirm new password / PIN" required />
            {error && <p style={{ margin: 0, color: '#dc2626', fontSize: 13, textAlign: 'center' }}>{error}</p>}
            <button type="submit" style={btn} disabled={busy || (useTotp ? otp.length < 6 : otp.length !== 6)}>{busy ? 'Saving…' : 'Reset password'}</button>
            {useTotp
              ? <button type="button" style={link} onClick={() => { setUseTotp(false); setOtp(''); setStep('request'); }} disabled={busy}>Use email code instead</button>
              : <button type="button" style={link} onClick={() => sendCode()} disabled={busy}>Resend code</button>}
          </form>
        )}

        {step === 'done' && (
          <>
            <p style={{ margin: 0, color: '#166534', fontSize: 14, textAlign: 'center' }}>{info}</p>
            <button type="button" style={btn} onClick={onClose}>Back to login</button>
          </>
        )}

        {step !== 'done' && <button type="button" style={link} onClick={onClose}>Cancel</button>}
      </div>
    </div>
  );
}
