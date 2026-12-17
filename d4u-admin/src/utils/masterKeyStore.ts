// Holds the Recycle Bin master key in JS memory only.
// It used to live in sessionStorage ('d4u_master_key'), i.e. readable in
// plain text from DevTools/XSS. In-memory means it is gone on reload or tab
// close, and the user simply re-enters the PIN.
let masterKey: string | null = null;

export const setMasterKey = (key: string) => { masterKey = key; };
export const getMasterKey = () => masterKey;
export const clearMasterKey = () => { masterKey = null; };
