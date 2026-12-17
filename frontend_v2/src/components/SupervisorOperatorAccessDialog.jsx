import React, { useEffect, useRef, useState } from 'react';
import api from '../services/api';
import Button from './ui/Button';

export default function SupervisorOperatorAccessDialog({ user, stations, onClose, onSaved }) {
    const dialog = useRef(null);
    const submitting = useRef(false);
    const [selected, setSelected] = useState(() => (user.stations || []).filter(station => station.material === 'PVC').map(station => station.code));
    const shuttersConfigured = stations.some(station => station.material === 'VOLET_ROULANT');
    const [shutters, setShutters] = useState(() => (user.stations || []).some(station => station.material === 'VOLET_ROULANT'));
    const [cutting, setCutting] = useState(() => (user.stations || []).some(station => station.code === 'PLIAGE_COUPE'));
    const [pin, setPin] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const validPin = pin === confirmation && (/^\d{4}$/.test(pin) || (user.workshop_operator_enabled && pin === ''));
    const pvcStations = stations.filter(station => station.material === 'PVC');
    const cuttingConfigured = stations.some(station => station.code === 'PLIAGE_COUPE' && station.material === 'AUTRES');

    useEffect(() => {
        const modal = dialog.current;
        modal.showModal();
        return () => modal.close();
    }, []);

    async function save(disable) {
        if (submitting.current || (!disable && (!selected.length || !validPin))) return;
        submitting.current = true;
        setPending(true);
        setError('');
        try {
            await api.patch('/v2/config/users/' + encodeURIComponent(user.id) + '/supervisor-operator-access', {
                pvc_station_codes: disable ? [] : selected,
                ...(!disable && shuttersConfigured ? { volet_roulant: shutters } : {}),
                ...(!disable && cuttingConfigured ? { pliage_cutting: cutting } : {}),
                ...(!disable && pin ? { operator_pin: pin } : {}),
            });
            setPin('');
            setConfirmation('');
            await onSaved();
        } catch (failure) {
            const detail = failure.response?.data?.detail;
            setError(typeof detail === 'string' ? detail : 'L’accès opérateur n’a pas pu être enregistré.');
        } finally {
            submitting.current = false;
            setPending(false);
        }
    }

    return <dialog ref={dialog} aria-label="Accès opérateur du chef d’atelier"
        onCancel={event => { if (pending) event.preventDefault(); else onClose(); }}
        className="m-auto max-h-[90dvh] w-full max-w-xl overflow-auto rounded-xl border bg-white p-6 backdrop:bg-slate-950/60">
        <h2 className="mb-2 text-xl font-bold">Accès opérateur de {user.first_name || user.username}</h2>
        <p className="mb-4">Un seul PIN ouvre les affectations et « Mes tâches » dans les ateliers autorisés.</p>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(false); }}>
            <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
                <legend className="mb-2 font-semibold">Postes où il intervient comme opérateur</legend>
                {pvcStations.map(station => <label key={station.code} className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" checked={selected.includes(station.code)} onChange={event => {
                        setSelected(codes => event.target.checked ? [...codes, station.code] : codes.filter(code => code !== station.code));
                    }} />{station.display_name || station.code}
                </label>)}
                <p className="sm:col-span-2">Le poste Pliage est inclus dans cet accès.</p>
                {cuttingConfigured && <label className="flex min-h-11 items-center gap-2 sm:col-span-2">
                    <input type="checkbox" checked={cutting} onChange={event => setCutting(event.target.checked)} />
                    Atelier PLIAGE · Coupe
                </label>}
                {shuttersConfigured && <label className="flex min-h-11 items-center gap-2 sm:col-span-2">
                    <input type="checkbox" checked={shutters} onChange={event => setShutters(event.target.checked)} />
                    Volet roulant · Affecter et travailler à tous les postes
                </label>}
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="font-semibold">PIN opérateur
                    <input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{4}"
                        maxLength={4} disabled={pending} value={pin} onChange={event => setPin(event.target.value)}
                        className="mt-1 block w-full rounded-lg border p-3" />
                </label>
                <label className="font-semibold">Confirmer le PIN
                    <input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{4}"
                        maxLength={4} disabled={pending} value={confirmation} onChange={event => setConfirmation(event.target.value)}
                        className="mt-1 block w-full rounded-lg border p-3" />
                </label>
            </div>
            {user.workshop_operator_enabled && <p className="text-sm">Laissez le PIN vide pour conserver le code actuel.</p>}
            {error && <p role="alert" className="text-red-800">{error}</p>}
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={pending || !selected.length || !validPin}>Enregistrer l’accès</Button>
                {user.workshop_operator_enabled && <Button type="button" variant="secondary" disabled={pending}
                    onClick={() => void save(true)}>Désactiver l’accès opérateur</Button>}
                <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>Fermer</Button>
            </div>
        </form>
    </dialog>;
}
