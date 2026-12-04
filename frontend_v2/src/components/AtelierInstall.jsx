import React, { useSyncExternalStore } from 'react';
import Button from './ui/Button';
import { getAtelierInstallState, subscribeAtelierInstall, requestAtelierInstallation } from '../services/atelierInstall';

export default function AtelierInstall() {
    const state = useSyncExternalStore(subscribeAtelierInstall, getAtelierInstallState);
    if (state.installed) return null;
    return <section className="mmg-atelier-install" aria-label="Installation de MMG Atelier">
        <h2>Installer MMG Atelier sur ce PC</h2>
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
