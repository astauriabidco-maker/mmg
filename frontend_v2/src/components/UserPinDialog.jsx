import React, { useEffect, useRef, useState } from 'react';
import api from '../services/api';

export default function UserPinDialog({ user, onClose, onSaved }) {
    const dialog = useRef(null);
    const busy = useRef(false);
    const [pin, setPin] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const valid = /^\d{4}$/.test(pin) && pin === confirmation;
    useEffect(() => {
        dialog.current.showModal();
        return () => dialog.current?.close();
    }, []);
    const save = async event => {
        event.preventDefault();
        if (!valid || busy.current) return;
        busy.current = true;
        setPending(true);
        setError('');
        try {
            await api.put('/v2/config/users/' + encodeURIComponent(user.id), { pin });
            setPin('');
            setConfirmation('');
            onSaved();
        } catch (failure) {
            const status = failure.response?.status;
            setError(status === 403 ? 'Votre compte ne permet pas de modifier ce PIN.' :
                status >= 400 && status < 500 ? 'Le PIN a été refusé. Utilisez exactement quatre chiffres.' :
                'Enregistrement non confirmé. Vous pouvez réessayer avec le même PIN.');
        } finally {
            busy.current = false;
            setPending(false);
        }
    };
    return <dialog ref={dialog} aria-labelledby="user-pin-title"
        onCancel={event => { if (busy.current) event.preventDefault(); else onClose(); }}
        className="w-full max-w-md rounded-2xl p-6 shadow-xl backdrop:bg-slate-950/60">
        <h2 id="user-pin-title" className="text-xl font-bold">Modifier le PIN</h2>
        <p className="my-3 font-semibold">{user.username}</p>
        <p className="mb-4 text-sm text-slate-600">Choisissez quatre chiffres. Le nouveau PIN remplacera le précédent pour les prochaines connexions.</p>
        <form onSubmit={save} className="space-y-4">
            <label className="block font-semibold">Nouveau PIN
                <input autoFocus type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{4}"
                    maxLength={4} required disabled={pending} value={pin} onChange={event => setPin(event.target.value)}
                    className="mt-1 block w-full rounded-lg border p-3" />
            </label>
            <label className="block font-semibold">Confirmer le PIN
                <input type="password" inputMode="numeric" autoComplete="new-password" pattern="[0-9]{4}"
                    maxLength={4} required disabled={pending} value={confirmation} onChange={event => setConfirmation(event.target.value)}
                    className="mt-1 block w-full rounded-lg border p-3" />
            </label>
            {confirmation && pin !== confirmation && <p className="text-sm text-red-800">Les deux codes doivent être identiques.</p>}
            {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
            <div className="flex justify-end gap-3">
                <button type="button" disabled={pending} onClick={onClose} className="rounded-lg border px-4 py-3">Annuler</button>
                <button type="submit" disabled={pending || !valid} className="rounded-lg bg-blue-700 px-4 py-3 font-bold text-white disabled:opacity-40">
                    {pending ? 'Enregistrement…' : 'Enregistrer le PIN'}
                </button>
            </div>
        </form>
    </dialog>;
}
