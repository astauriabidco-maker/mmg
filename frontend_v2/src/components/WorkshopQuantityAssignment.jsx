import React, { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import Alert from './ui/Alert';
import Button from './ui/Button';
import Input from './ui/Input';
import api from '../services/api';

const emptyRow = () => ({ operator: '', quantity: '' });

function assignmentRows(operation) {
    const current = (operation.quantity_shares || []).filter(share => share.remaining_quantity > 0)
        .map(share => ({ operator: share.operator, quantity: String(share.remaining_quantity) }));
    return current.length ? current : [emptyRow(), emptyRow()];
}

function timeLabel(seconds) {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
}

export default function WorkshopQuantityAssignment({ operation, operators, expectedRevision, disabled, onSaved, onDirtyChange }) {
    const [draft, setDraft] = useState(null);
    const [notice, setNotice] = useState('');
    const request = useRef(null);
    const shares = operation.quantity_shares || [];
    const rows = draft?.rows || assignmentRows(operation);
    const available = Number(operation.available_quantity || 0);
    const total = rows.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0);
    const selected = rows.map(row => row.operator);
    const validation = rows.length >= (operation.split_assignment ? 1 : 2) && new Set(selected).size === rows.length &&
        total <= available && rows.every(row => operators.some(operator => operator.username === row.operator) &&
            /^[1-9]\d*$/.test(row.quantity));
    const mutation = useMutation({
        mutationFn: async payload => (await api.patch('/v2/workshop/tasks/' + encodeURIComponent(operation.id) + '/quantity-shares', payload)).data,
        onSuccess: async () => {
            request.current = null;
            await onSaved();
            setDraft(null);
            setNotice('Répartition enregistrée.');
        },
        onError: error => {
            const status = error.response?.status;
            if (status >= 400 && status < 500 && ![408, 429].includes(status)) request.current = null;
        },
    });
    const locked = disabled || mutation.isPending || Boolean(request.current);
    const stale = draft && draft.revision !== expectedRevision;
    useEffect(() => {
        onDirtyChange?.(Boolean(draft), mutation.isPending || Boolean(request.current));
    }, [draft, mutation.isPending, mutation.error, onDirtyChange]);

    function edit(next) {
        setDraft({ rows: next, revision: draft?.revision ?? expectedRevision });
        setNotice('');
        mutation.reset();
    }

    function submit(event) {
        event.preventDefault();
        if (disabled || mutation.isPending || (!request.current && (!validation || !draft || stale))) return;
        request.current ??= {
            request_id: crypto.randomUUID(),
            expected_revision: draft.revision,
            shares: rows.map(row => ({ operator: row.operator, quantity: Number(row.quantity) })),
        };
        mutation.mutate(request.current);
    }

    return <form className="mt-3 space-y-3" aria-label="Répartition des pièces entre opérateurs" onSubmit={submit}>
        <p className="font-semibold">{available} pièce(s) disponible(s) à ce poste · {operation.completed_quantity || 0} / {operation.quantity} bonne(s) au total</p>
        {!!shares.length && <section aria-label="Résultats par opérateur" className="rounded-lg border border-slate-200 p-3">
            <h4>Suivi par opérateur</h4>
            <ul className="space-y-2">{shares.map(share => <li key={share.operator}>
                <strong>{operators.find(operator => operator.username === share.operator)?.full_name || share.operator}</strong>
                <span className="block text-sm">{share.completed_quantity} / {share.quantity} bonnes · {share.scrap_quantity} rebut(s) · {timeLabel(share.active_seconds)}{share.running ? ' · En cours' : ''}</span>
            </li>)}</ul>
        </section>}
        <fieldset disabled={locked} className="space-y-3">
            <legend className="font-semibold">Pièces à faire par opérateur</legend>
            {rows.map((row, index) => <div key={index} className="grid items-end gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(6rem,0.7fr)_auto]">
                <label className="grid min-w-0 gap-1 text-sm font-semibold">Opérateur {index + 1}
                    <select className="min-h-12 rounded-lg border border-slate-300 bg-white p-2" value={row.operator}
                        onChange={event => edit(rows.map((item, i) => i === index ? { ...item, operator: event.target.value } : item))}>
                        <option value="">Choisir un opérateur</option>
                        {row.operator && !operators.some(operator => operator.username === row.operator) && <option value={row.operator} disabled>{row.operator} · habilitation à vérifier</option>}
                        {operators.map(operator => <option key={operator.username} value={operator.username}
                            disabled={operator.username !== row.operator && selected.includes(operator.username)}>{operator.full_name || operator.username}</option>)}
                    </select>
                </label>
                <label className="grid gap-1 text-sm font-semibold">Pièces pour l’opérateur {index + 1}
                    <Input className="min-h-12" type="number" min="1" max={available} step="1" value={row.quantity}
                        onChange={event => edit(rows.map((item, i) => i === index ? { ...item, quantity: event.target.value } : item))} />
                </label>
                <Button variant="secondary" className="min-h-12" aria-label={'Retirer la ligne ' + (index + 1)}
                    disabled={rows.length <= (operation.split_assignment ? 1 : 2)}
                    onClick={() => edit(rows.filter((_, i) => i !== index))}>Retirer</Button>
            </div>)}
            <Button variant="secondary" className="min-h-12" disabled={rows.length >= Math.min(20, operators.length)}
                onClick={() => edit([...rows, emptyRow()])}>Ajouter un opérateur</Button>
        </fieldset>
        <p className="text-sm font-semibold" role="status">{total} pièce(s) à attribuer · {Math.max(0, available - total)} disponible(s) encore libres</p>
        {total > available && <Alert tone="error">Le total dépasse les pièces disponibles à ce poste.</Alert>}
        {stale && !request.current && <Alert tone="warning">Le dossier a changé. Annulez vos choix et vérifiez les nouvelles quantités.</Alert>}
        {mutation.error && <Alert tone="error">{typeof mutation.error.response?.data?.detail === 'string'
            ? mutation.error.response.data.detail : 'Enregistrement non confirmé. Réessayez la même demande.'}</Alert>}
        <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-12" busy={mutation.isPending}
                disabled={disabled || (!request.current && (!validation || !draft || stale))}>{request.current && mutation.error ? 'Vérifier la même demande' : 'Enregistrer la répartition des pièces'}</Button>
            <Button variant="secondary" className="min-h-12" disabled={!draft || locked} onClick={() => {setDraft(null); mutation.reset();}}>Annuler les choix de répartition</Button>
        </div>
        {notice && <p role="status">{notice}</p>}
    </form>;
}
