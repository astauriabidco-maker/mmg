import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { AlignJustify, ArrowLeft, ArrowRight, Boxes, Delete, FoldVertical, Hammer, Layers3, PanelTop, UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import Button from '../components/ui/Button';
import Alert from '../components/ui/Alert';
import AtelierInstall from '../components/AtelierInstall';
import mmgLogo from '../assets/mmg-make-metal.webp';
import './workshop-kiosk.css';

const workshops = [
    { code: 'ALU', label: 'ALU', Icon: Layers3 },
    { code: 'PVC', label: 'PVC', Icon: PanelTop },
    { code: 'ACIER', label: 'ACIER', Icon: Hammer },
    { code: 'VOLET_ROULANT', label: 'VOLET ROULANT', Icon: AlignJustify },
    { code: 'PLIAGE', label: 'PLIAGE', Icon: FoldVertical },
    { code: 'AUTRES', label: 'AUTRES', Icon: Boxes },
];

export default function WorkshopKioskPage() {
    const { loginKiosk, logout } = useAuth();
    const navigate = useNavigate();
    const installationOnly = new URLSearchParams(useLocation().search).get('installation') === '1';
    const [workshop, setWorkshop] = useState(null);
    const [operators, setOperators] = useState([]);
    const [loadingNames, setLoadingNames] = useState(false);
    const [namesError, setNamesError] = useState('');
    const [reloadNames, setReloadNames] = useState(0);
    const [selected, setSelected] = useState(null);
    const [search, setSearch] = useState('');
    const [pin, setPin] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const busy = useRef(false);
    const mounted = useRef(true);
    const request = useRef(null);
    const pickerTitle = useRef(null);
    const returning = useRef(false);
    useEffect(() => {
        mounted.current = true;
        if (!installationOnly) { sessionStorage.setItem('mmg-workshop-kiosk', '1'); logout(); }
        return () => { mounted.current = false; request.current?.abort(); };
    }, [installationOnly]);
    useEffect(() => {
        if (installationOnly || !workshop) return undefined;
        const controller = new AbortController();
        setLoadingNames(true); setNamesError('');
        api.get('/workshop-kiosk/operators', { params: { workshop: workshop.code }, signal: controller.signal, timeout: 15000 }).then(({ data }) => {
            if (controller.signal.aborted) return;
            if (!Array.isArray(data)) throw new Error('Liste indisponible');
            setOperators(data);
        }).catch(() => {
            if (!controller.signal.aborted) { setOperators([]); setNamesError('La liste des opérateurs est indisponible. Vérifiez la connexion puis réessayez.'); }
        }).finally(() => { if (!controller.signal.aborted) setLoadingNames(false); });
        return () => controller.abort();
    }, [installationOnly, reloadNames, workshop]);
    useEffect(() => {
        if (!selected && returning.current) { returning.current = false; pickerTitle.current?.focus(); }
    }, [selected, workshop]);
    const resetSelection = () => {
        request.current?.abort();
        request.current = null;
        busy.current = false;
        setPending(false);
        setPin('');
        setError('');
        setSearch('');
        setSelected(null);
        returning.current = true;
    };
    const chooseWorkshop = nextWorkshop => {
        resetSelection();
        setOperators([]);
        setNamesError('');
        setLoadingNames(true);
        setWorkshop(nextWorkshop);
    };
    const changeWorkshop = () => {
        resetSelection();
        setWorkshop(null);
    };
    const changeOperator = () => {
        resetSelection();
        setReloadNames(value => value + 1);
    };
    const submit = async event => {
        event.preventDefault(); if (busy.current || !selected || pin.length !== 4) return;
        busy.current = true; setPending(true); setError('');
        const controller = new AbortController(); request.current = controller;
        try {
            const signedIn = await loginKiosk(pin, controller.signal, selected.id);
            if (mounted.current && !controller.signal.aborted) {
                const routeByWorkshop = workshop.code === 'PLIAGE' || workshop.code === 'AUTRES'
                    || (workshop.code === 'VOLET_ROULANT' && signedIn?.managesShutters);
                navigate(routeByWorkshop ? '/workshop/tasks?atelier=' + workshop.code : '/workshop/tasks', { replace: true });
            }
        } catch (failure) {
            if (mounted.current && !controller.signal.aborted) {
                setError(failure.response?.status === 429 ? 'Trop de tentatives. Patientez avant de réessayer ou contactez le responsable.' : failure.response?.status === 401 ? 'PIN non reconnu pour cet opérateur. Vérifiez votre PIN ou changez d’opérateur.' : 'Connexion indisponible. Réessayez lorsque le réseau est rétabli.');
                setPin('');
            }
        } finally {
            if (request.current === controller) { busy.current = false; if (mounted.current) setPending(false); }
        }
    };
    if (installationOnly) return <main className="mmg-atelier-install-page"><section className="mmg-kiosk-welcome">
        <img className="mmg-kiosk-step-logo" src={mmgLogo} alt="MMG" width="528" height="179" />
        <h1>Installer MMG Atelier</h1>
        <p>Installez l’application sur le PC de l’atelier. Elle s’ouvrira ensuite sur le choix de votre atelier, puis de votre nom et de votre PIN.</p>
        <AtelierInstall />
        <p>Vous pouvez consulter cette page sans quitter votre session d’administration. Après installation, ouvrez MMG Atelier depuis son icône pour utiliser la borne.</p>
    </section></main>;
    const query = search.trim().toLocaleLowerCase('fr');
    const visible = operators.filter(operator => operator.display_name.toLocaleLowerCase('fr').includes(query));
    return <main className="mmg-kiosk-home" data-workshop={workshop?.code}>
        <header className="mmg-kiosk-welcome">
            {workshop ? <h1><span className="sr-only">Bienvenue à l’atelier </span><img className="mmg-kiosk-step-logo" src={mmgLogo} alt="MMG" width="528" height="179" /></h1> : <h1 className="mmg-kiosk-brand">
                <span>Bienvenue chez</span>{' '}
                <img src={mmgLogo} alt="MMG" width="528" height="179" />
            </h1>}
        </header>
        {!workshop ? <section className="mmg-kiosk-operators" aria-label="Choix de l’atelier">
            <h2 tabIndex={-1} ref={pickerTitle}>Dans quel atelier travaillez-vous ?</h2>
            <div className="mmg-kiosk-name-grid mmg-kiosk-workshop-grid">
                {workshops.map(option => <button type="button" className="mmg-kiosk-person mmg-kiosk-workshop" data-workshop={option.code} key={option.code} onClick={() => chooseWorkshop(option)}>
                    <option.Icon className="mmg-kiosk-workshop-icon" aria-hidden="true" />
                    <span>{option.label}</span>
                    <ArrowRight className="mmg-kiosk-workshop-arrow" aria-hidden="true" />
                </button>)}
            </div>
        </section> : !selected ? <section className="mmg-kiosk-operators" aria-label="Choix de l’opérateur" aria-busy={loadingNames}>
            <button type="button" className="mmg-kiosk-change" onClick={changeWorkshop}><ArrowLeft aria-hidden="true" />Changer d’atelier</button>
            <h2 tabIndex={-1} ref={pickerTitle}>Qui êtes-vous ?</h2>
            <p className="mmg-kiosk-workshop-label">Atelier {workshop.label}</p>
            {loadingNames && <p role="status">Chargement des opérateurs…</p>}
            {namesError && <><Alert tone="error" description={namesError} /><Button variant="secondary" onClick={() => setReloadNames(value => value + 1)}>Réessayer la liste</Button></>}
            {!loadingNames && !namesError && operators.length === 0 && <p>Aucun opérateur disponible pour cet atelier. Contactez le responsable de l’atelier.</p>}
            {!loadingNames && !namesError && operators.length > 8 && <label className="mmg-kiosk-search">Chercher mon nom<input type="search" autoComplete="off" value={search} onChange={event => setSearch(event.target.value)} /></label>}
            {!loadingNames && !namesError && <div className="mmg-kiosk-name-grid">
                {visible.map(operator => <button type="button" className="mmg-kiosk-person" key={operator.id} onClick={() => { setPin(''); setError(''); setSelected(operator); }}>
                    <UserRound aria-hidden="true" /><span>{operator.display_name}</span><ArrowRight aria-hidden="true" />
                </button>)}
            </div>}
            {!loadingNames && !namesError && operators.length > 0 && visible.length === 0 && <p>Aucun nom ne correspond à votre recherche.</p>}
        </section> : <form className="mmg-kiosk-pin" onSubmit={submit} aria-label="Accès à mes tâches">
            <div className="mmg-kiosk-pin-identity">
                <button type="button" className="mmg-kiosk-change" onClick={changeOperator}><ArrowLeft aria-hidden="true" />Changer d’opérateur</button>
                <h2>{selected.display_name}</h2>
                <p className="mmg-kiosk-workshop-label">Atelier {workshop.label}</p>
                {error && <Alert tone="error" description={error} />}
                <label htmlFor="kiosk-pin">PIN personnel</label>
                <input id="kiosk-pin" autoFocus type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="off" value={pin} disabled={pending} onChange={event => { setPin(event.target.value.replace(/[^0-9]/g, '').slice(0, 4)); setError(''); }} />
            </div>
            <div className="mmg-kiosk-keypad" aria-label="Clavier PIN">
                {[1,2,3,4,5,6,7,8,9].map(n => <button disabled={pending || pin.length === 4} type="button" key={n} onClick={() => { setPin(p => p + n); setError(''); }}>{n}</button>)}
                <button type="button" className="mmg-kiosk-clear" disabled={pending} onClick={() => setPin('')}>Effacer</button>
                <button type="button" disabled={pending || pin.length === 4} onClick={() => setPin(p => p + '0')}>0</button>
                <button type="button" aria-label="Effacer le dernier chiffre" disabled={pending} onClick={() => setPin(p => p.slice(0,-1))}><Delete aria-hidden="true" /></button>
            </div>
            <Button type="submit" busy={pending} disabled={pending || pin.length !== 4}>Accéder à mes tâches</Button>
        </form>}
        {selected && <p className="mmg-kiosk-session-note">Quitter l’écran ne met pas votre tâche en pause.</p>}
        {!workshop && <AtelierInstall floating onDismiss={() => pickerTitle.current?.focus()} />}
    </main>;
}
