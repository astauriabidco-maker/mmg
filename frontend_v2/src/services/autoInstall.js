let invitation = null;
let installed = false;
const listeners = new Set();
const notify = () => listeners.forEach(fn => fn());
export const subscribeAutoInstall = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const autoInstallAvailable = () => Boolean(invitation);
export const autoInstallCompleted = () => installed;
export function initializeAutoInstall() {
 if (typeof window === 'undefined' || window.location.pathname !== '/parc-auto') return;
 window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); invitation = event; notify(); });
 window.addEventListener('appinstalled', () => { invitation = null; installed = true; notify(); });
}
export async function requestAutoInstallation() {
 const event = invitation;
 if (!event) return 'unavailable';
 invitation = null; notify();
 try { await event.prompt(); const choice = await event.userChoice; return choice.outcome; }
 catch { return 'failed'; }
}
