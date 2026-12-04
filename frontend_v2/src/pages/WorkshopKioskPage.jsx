import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Delete } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import Button from '../components/ui/Button';
import Alert from '../components/ui/Alert';
import AtelierInstall from '../components/AtelierInstall';
import './workshop-kiosk.css';

export default function WorkshopKioskPage() {
    const { loginKiosk, logout } = useAuth();
    const navigate = useNavigate();
    const installationOnly = new URLSearchParams(useLocation().search).get('installation') === '1';
    const [pin, setPin] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const busy = useRef(false);
    const mounted = useRef(true);
    const request = useRef(null);
    useEffect(() => {
        mounted.current = true;
        if (!installationOnly) { sessionStorage.setItem('mmg-workshop-kiosk', '1'); logout(); }
        return () => { mounted.current = false; request.current?.abort(); };
    }, [installationOnly]);
    const submit = async event => {
        event.preventDefault(); if (busy.current || pin.length !== 4) return;
        busy.current = true; setPending(true); setError('');
        request.current = new AbortController();
        try { await loginKiosk(pin, request.current.signal); if (mounted.current) navigate('/workshop/tasks', { replace: true }); }
        catch (failure) { if (mounted.current) { setError(failure.response?.status === 429 ? 'Trop de tentatives. Patientez avant de réessayer ou contactez le responsable.' : failure.response?.status === 401 ? 'PIN non reconnu ou non unique. Vérifiez votre PIN ou contactez le responsable.' : 'Connexion indisponible. Réessayez lorsque le réseau est rétabli.'); setPin(''); } }
        finally { busy.current = false; if (mounted.current) setPending(false); }
    };
    if (installationOnly) return <main className="mmg-atelier-install-page"><section className="mmg-kiosk-welcome">
        <h1>Installer MMG Atelier</h1>
        <p>Installez l’application sur le PC de l’atelier. Elle s’ouvrira ensuite sur l’accueil PIN.</p>
        <AtelierInstall />
        <p>Vous pouvez consulter cette page sans quitter votre session d’administration. Après installation, ouvrez MMG Atelier depuis son icône pour utiliser la borne.</p>
    </section></main>;
    return <main className="mmg-kiosk-home"><section className="mmg-kiosk-welcome"><h1>Bienvenue à l’atelier</h1><p>Votre PIN personnel suffit pour retrouver vos tâches.</p><ol><li>Saisissez votre PIN.</li><li>Consultez et réalisez votre tâche.</li><li>Libérez l’écran pour le collègue suivant.</li></ol><p>Quitter l’écran ne met pas votre tâche en pause.</p><AtelierInstall /></section><form className="mmg-kiosk-pin" onSubmit={submit} aria-label="Accès à mes tâches"><h2>Accéder à mes tâches</h2>{error && <Alert tone="error" description={error} />}<label htmlFor="kiosk-pin">PIN personnel</label><input id="kiosk-pin" autoFocus type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" value={pin} disabled={pending} onChange={event => { setPin(event.target.value.replace(/[^0-9]/g, '').slice(0, 4)); setError(''); }} /><div className="mmg-kiosk-keypad" aria-label="Clavier PIN">{[1,2,3,4,5,6,7,8,9].map(n => <button disabled={pending || pin.length === 4} type="button" key={n} onClick={() => { setPin(p => p + n); setError(''); }}>{n}</button>)}<button type="button" disabled={pending} onClick={() => setPin('')}>Effacer</button><button type="button" disabled={pending || pin.length === 4} onClick={() => setPin(p => p + '0')}>0</button><button type="button" aria-label="Effacer le dernier chiffre" disabled={pending} onClick={() => setPin(p => p.slice(0,-1))}><Delete aria-hidden="true" /></button></div><Button type="submit" busy={pending} disabled={pending || pin.length !== 4}>Accéder à mes tâches</Button></form></main>;
}
