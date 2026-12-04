let deferred = null;
let initialized = false;
let state = { available: false, installed: false, busy: false, notice: '' };
const listeners = new Set();
const update = patch => { state = { ...state, ...patch }; listeners.forEach(listener => listener()); };
const atelierManifest = () => {
    const link = document.querySelector('link[rel="manifest"]');
    return link && new URL(link.href, location.href).pathname === '/atelier.webmanifest';
};
export const getAtelierInstallState = () => state;
export const subscribeAtelierInstall = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export function initializeAtelierInstall() {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;
    update({ installed: window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true });
    window.addEventListener('beforeinstallprompt', event => {
        if (!atelierManifest() || state.installed) return;
        event.preventDefault(); deferred = event;
        update({ available: true, notice: '' });
    });
    window.addEventListener('appinstalled', () => {
        if (!atelierManifest()) return;
        deferred = null; update({ installed: true, available: false, busy: false, notice: '' });
    });
}
export async function requestAtelierInstallation() {
    if (!deferred || state.busy) return;
    const event = deferred; deferred = null;
    update({ busy: true, available: false, notice: '' });
    try {
        await event.prompt();
        const choice = await event.userChoice;
        update({ notice: choice.outcome === 'accepted' ? 'Demande d’installation acceptée.' : 'Installation annulée. Vous pouvez réessayer depuis le menu du navigateur.' });
    } catch {
        update({ notice: 'Installation directe indisponible. Utilisez les instructions Microsoft Edge ci-dessous.' });
    } finally { update({ busy: false }); }
}
