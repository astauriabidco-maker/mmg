// Authentication belongs to this tab; drafts never cross operator identities.
const drafts = new Map();
export const isKioskMode = () => sessionStorage.getItem('mmg-workshop-kiosk') === '1';
export function kioskSession() {
    try { return JSON.parse(sessionStorage.getItem('mmg-kiosk-auth') || 'null'); } catch { return null; }
}
export function kioskDraft(username) {
    try { const draft = drafts.get(username) || JSON.parse(sessionStorage.getItem(`mmg-kiosk-draft:${username}`) || 'null'); return draft && Date.now() - draft.savedAt < 8 * 3600000 ? draft : null; } catch { return null; }
}
export function saveKioskDraft(username, draft) {
    const value = { ...draft, savedAt: Date.now() }; drafts.set(username, value);
    try { sessionStorage.setItem(`mmg-kiosk-draft:${username}`, JSON.stringify(value)); } catch { /* Memory still preserves the draft within this tab. */ }
}
