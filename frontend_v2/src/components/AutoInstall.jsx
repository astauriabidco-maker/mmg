import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Download, ArrowLeft } from 'lucide-react';
import { subscribeAutoInstall, autoInstallAvailable, autoInstallCompleted, requestAutoInstallation } from '../services/autoInstall';
import './auto-install.css';
export default function AutoInstall({ full = false }) {
 const available = useSyncExternalStore(subscribeAutoInstall, autoInstallAvailable);
 const installed = useSyncExternalStore(subscribeAutoInstall, autoInstallCompleted);
 const [standalone, setStandalone] = useState(false);
 const [notice, setNotice] = useState('');
 const [busy, setBusy] = useState(false);
 useEffect(() => { setStandalone(window.matchMedia('(display-mode: standalone)').matches || Boolean(window.navigator.standalone)); }, []);
 const install = async () => {
  setBusy(true); setNotice('');
  const result = await requestAutoInstallation();
  setBusy(false);
  setNotice(result === 'accepted' ? 'Installation demandée au navigateur.' : result === 'dismissed' ? 'Installation annulée. Vous pouvez continuer dans le navigateur.' : 'Utilisez le menu de votre navigateur pour installer MMG Auto.');
 };
 if (!full) return standalone || installed ? null : <a className="mmg-auto-install-link" href="/parc-auto?installation=1"><Download aria-hidden="true"/>Installer MMG Auto</a>;
 return <main className="mmg-auto-install-page">
  <a href="/parc-auto"><ArrowLeft aria-hidden="true"/>Retour au parc auto</a>
  <h1>Installer MMG Auto</h1>
  <p>Sur ce PC ou cette tablette, MMG Auto s’ouvrira directement sur le parc automobile.</p>
  {(standalone || installed) ? <p role="status">MMG Auto est ouverte ou vient d’être installée sur cet appareil.</p> : available ? <button type="button" disabled={busy} onClick={() => void install()}><Download aria-hidden="true"/>{busy ? 'Installation…' : 'Installer MMG Auto'}</button> : <p>L’installation est accessible dans le menu de votre navigateur.</p>}
  {notice && <p role="status">{notice}</p>}
  <h2>Sur Microsoft Edge</h2>
  <ol><li>Ouvrez cette page dans une fenêtre normale, hors InPrivate.</li><li>Dans le menu ⋯, choisissez Applications, ou Plus d’outils → Applications.</li><li>Choisissez Installer ce site comme une application et confirmez MMG Auto.</li></ol>
  <h2>Sur Chrome ou mobile</h2>
  <p>Dans le menu du navigateur, choisissez Installer l’application ou Ajouter à l’écran d’accueil. Sur iPhone ou iPad, utilisez Safari → Partager → Sur l’écran d’accueil.</p>
  <p>Si l’application est déjà installée, ouvrez-la depuis son icône. Une connexion réseau reste nécessaire pour consulter et enregistrer les opérations.</p>
  <a href="/atelier?installation=1">Installer aussi MMG Atelier</a>
 </main>;
}
