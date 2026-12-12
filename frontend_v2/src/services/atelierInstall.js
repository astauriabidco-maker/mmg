const invitationKey = 'mmg-atelier-install-invitation-seen';
const installedKey = 'mmg-atelier-installed';
const stored = key => {
    try { return window.localStorage.getItem(key) === '1'; }
    catch { return false; }
};
const remember = key => {
    try { window.localStorage.setItem(key, '1'); }
    catch { /* The current page still works in a restricted browser profile. */ }
};
let invitationSeen = false;
export const hasSeenAtelierInvitation = () => invitationSeen || stored(invitationKey);
export const markAtelierInvitationSeen = () => {
    invitationSeen = true;
    remember(invitationKey);
};

let deferred = null;
let initialized = false;
let state = { available: false, installed: false, checking: false, busy: false, notice: '' };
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
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const installed = standalone || stored(installedKey);
    const checking = !installed && atelierManifest() && typeof navigator.getInstalledRelatedApps === 'function';
    const markInstalled = () => {
        deferred = null;
        remember(installedKey);
        update({ installed: true, available: false, checking: false, busy: false, notice: '' });
    };
    update({ installed, checking });
    if (standalone && atelierManifest()) remember(installedKey);
    if (checking) {
        const atelierId = new URL('/atelier', location.origin).href;
        Promise.resolve().then(() => navigator.getInstalledRelatedApps()).then(apps => {
            if (apps.some(app => app.platform === 'webapp' && app.id === atelierId)) markInstalled();
        }).catch(() => {
            // Some browsers expose the method without supporting PWA detection.
        }).finally(() => { if (state.checking) update({ checking: false }); });
    }
    window.addEventListener('storage', event => {
        if (event.key === installedKey && event.newValue === '1') {
            deferred = null;
            update({ installed: true, available: false, checking: false, busy: false, notice: '' });
        }
    });
    window.addEventListener('beforeinstallprompt', event => {
        if (!atelierManifest() || state.installed) return;
        event.preventDefault(); deferred = event;
        update({ available: true, notice: '' });
    });
    window.addEventListener('appinstalled', () => {
        if (atelierManifest()) markInstalled();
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
