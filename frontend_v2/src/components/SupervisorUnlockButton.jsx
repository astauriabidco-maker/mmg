import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { PVC_HOME, PLIAGE_HOME } from '../utils/roleNavigation';
import Button from './ui/Button';

export default function SupervisorUnlockButton({ disabled, pliage = false }) {
    const { unlockKioskSupervisor } = useAuth();
    const navigate = useNavigate();
    const dialog = useRef(null);
    const request = useRef(null);
    const [password, setPassword] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => () => request.current?.abort(), []);

    async function submit(event) {
        event.preventDefault();
        if (request.current || password.length < 8) return;
        const controller = new AbortController();
        request.current = controller;
        setPending(true);
        setError('');
        try {
            if (await unlockKioskSupervisor(password, controller.signal)) {
                dialog.current?.close();
                navigate(pliage ? PLIAGE_HOME : PVC_HOME, { replace: true });
            } else if (!controller.signal.aborted) {
                setError('La session chef n’a pas pu être ouverte.');
            }
        } catch (failure) {
            if (!controller.signal.aborted) {
                const status = failure.response?.status;
                setError(status === 429 ? 'Trop de tentatives. Réessayez plus tard.'
                    : status === 401 ? 'Mot de passe chef incorrect.'
                        : 'Accès chef indisponible. Réessayez.');
            }
        } finally {
            request.current = null;
            if (!controller.signal.aborted) {
                setPassword('');
                setPending(false);
            }
        }
    }

    return <>
        <Button type="button" className="min-h-12" disabled={disabled} onClick={() => dialog.current?.showModal()}>
            Affecter les tâches
        </Button>
        <dialog ref={dialog} aria-label="Ouvrir les affectations" onCancel={event => {
            if (pending) event.preventDefault();
            else { setPassword(''); setError(''); }
        }} className="mx-auto my-auto w-full max-w-md rounded-xl border p-6 backdrop:bg-slate-950/60">
            <h2 className="mb-3 text-xl font-bold">Ouvrir les affectations</h2>
            <p className="mb-4">Saisissez votre mot de passe chef. L’accès se referme après cinq minutes.</p>
            <form onSubmit={submit} className="space-y-4">
                <label className="block font-semibold">Mot de passe chef
                    <input type="password" autoComplete="current-password" required minLength={8} maxLength={256}
                        disabled={pending} value={password} onChange={event => setPassword(event.target.value)}
                        className="mt-1 block w-full rounded-lg border p-3" />
                </label>
                {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
                <div className="flex flex-wrap gap-2">
                    <Button type="submit" className="min-h-12" disabled={pending || password.length < 8}>Ouvrir</Button>
                    <Button type="button" variant="secondary" className="min-h-12" disabled={pending} onClick={() => {
                        setPassword(''); setError(''); dialog.current?.close();
                    }}>Annuler</Button>
                </div>
            </form>
        </dialog>
    </>;
}
