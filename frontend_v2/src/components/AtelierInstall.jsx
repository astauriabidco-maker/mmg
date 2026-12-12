import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import Button from './ui/Button';
import { getAtelierInstallState, hasSeenAtelierInvitation, markAtelierInvitationSeen, subscribeAtelierInstall, requestAtelierInstallation } from '../services/atelierInstall';

export default function AtelierInstall({ floating = false, onDismiss }) {
    const state = useSyncExternalStore(subscribeAtelierInstall, getAtelierInstallState);
    const [invitationOpen, setInvitationOpen] = useState(() => floating && !hasSeenAtelierInvitation());
    const showInvitation = floating && invitationOpen && !state.installed && !state.checking;
    useEffect(() => {
        if (showInvitation) markAtelierInvitationSeen();
    }, [showInvitation]);
    if (state.installed || state.checking || (floating && !showInvitation)) return null;
    return <section className={`mmg-atelier-install${floating ? ' mmg-atelier-install-float' : ''}`} aria-label="Installation de MMG Atelier">
        <div className="mmg-atelier-install-heading">
            <h2>{floating ? 'Installer MMG Atelier' : 'Installer MMG Atelier sur ce PC'}</h2>
            {floating && <button className="mmg-atelier-install-close" type="button" aria-label="Fermer l’invitation d’installation" onClick={() => {
                setInvitationOpen(false);
                onDismiss?.();
            }}><X size={20} aria-hidden="true" /></button>}
        </div>
        {(state.available || state.busy) && <Button variant="secondary" busy={state.busy} disabled={state.busy} onClick={() => void requestAtelierInstallation()}>Installer MMG Atelier</Button>}
        {state.notice && <p role="status">{state.notice}</p>}
        <details>
            <summary>Installation avec Microsoft Edge</summary>
            <ol><li>Ouvrez le menu <strong>⋯</strong> en haut à droite.</li><li>Choisissez <strong>Plus d’outils → Applications → Installer ce site comme une application</strong>.</li><li>Confirmez le nom <strong>MMG Atelier</strong>, puis <strong>Installer</strong>.</li></ol>
            <p>Utilisez une fenêtre normale, hors navigation InPrivate. Si l’application est déjà installée, ouvrez-la depuis son icône.</p>
            <a href="https://support.microsoft.com/en-US/edge/install-manage-or-uninstall-apps-in-microsoft-edge" target="_blank" rel="noopener noreferrer">Aide officielle Microsoft Edge</a>
        </details>
    </section>;
}
