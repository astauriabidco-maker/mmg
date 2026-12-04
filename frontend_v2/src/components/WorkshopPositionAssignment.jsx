import React, { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import api from '../services/api';
import { assignmentAction } from '../utils/workshopCoordination';
import { canAssignTogether, stationLabel } from '../utils/workshopRelay';

export default function WorkshopPositionAssignment({ position, revision, operators, disabled, onSaved, onDirtyChange }) {
    const [username, setUsername] = useState('');
    const [previewRevision, setPreviewRevision] = useState(null);
    const operations = position.operations || [];
    const free = operations.filter(canAssignTogether);
    const eligible = operators.filter(operator => free.some(task => operator.stations.includes(task.station)));
    const selected = eligible.find(operator => operator.username === username);
    const planned = free.filter(task => selected?.stations.includes(task.station));
    const stale = previewRevision !== null && previewRevision !== revision;
    const mutation = useMutation({
        mutationFn: async () => (await api.patch('/v2/workshop/positions/' + encodeURIComponent(position.id) + '/assign', {
            assigned_to: username, expected_revision: previewRevision,
        })).data,
        onSuccess: async () => {
            setUsername('');
            setPreviewRevision(null);
            await onSaved();
        },
    });
    useEffect(()=>{onDirtyChange?.(Boolean(username),mutation.isPending);},[username,mutation.isPending,onDirtyChange]);
    const detail = mutation.error?.response?.data?.detail;
    if (!eligible.length && !username && !mutation.data) return null;
    return <form aria-label="Affectation groupée de la position" className="space-y-3 border-t border-slate-100 bg-indigo-50/60 p-5"
        onSubmit={event => {
            event.preventDefault();
            if (!disabled && !stale && planned.length && !mutation.isPending) mutation.mutate();
        }}>
        <h4 className="font-bold">{free.length===1?assignmentAction(free):'Confier la position à un opérateur'}</h4>
        <p className="text-sm text-slate-600">Affecte les postes libres pour lesquels l’opérateur est habilité. Les affectations existantes sont conservées.</p>
        <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-1 text-sm font-semibold">Opérateur de la position
                <select className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2" value={username}
                    disabled={disabled || mutation.isPending} onChange={event => {
                        setUsername(event.target.value);
                        setPreviewRevision(event.target.value ? revision : null);
                        mutation.reset();
                    }}>
                    <option value="">Choisir un opérateur</option>
                    {username && !selected && <option value={username} disabled>{username}</option>}
                    {eligible.map(operator => <option key={operator.username} value={operator.username}>{operator.full_name || operator.username}</option>)}
                </select>
            </label>
            <button type="submit" className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                disabled={disabled || stale || !planned.length || mutation.isPending}>{assignmentAction(planned.length?planned:free)}</button>
            <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-4 py-2 text-sm" disabled={!username||mutation.isPending} onClick={()=>{setUsername('');setPreviewRevision(null);mutation.reset();}}>Annuler mes choix</button>
        </div>
        {selected && <ul aria-label="Aperçu de l’affectation" className="space-y-1 text-sm">
            {operations.map(task => <li key={task.id}>
                {stationLabel(task)} · {planned.includes(task) ? 'À affecter à cet opérateur' :
                    canAssignTogether(task) ? 'Habilitation manquante · à affecter séparément' :
                    'Affectation ou état conservé'}
            </li>)}
        </ul>}
        {stale && <div className="text-sm text-amber-900">
            <p>Le dossier a changé depuis votre sélection.</p>
            <button type="button" className="underline" disabled={mutation.isPending} onClick={() => {
                setPreviewRevision(revision);
                mutation.reset();
            }}>Actualiser l’aperçu</button>
        </div>}
        {mutation.isError && <p role="alert" className="text-sm text-red-800">{typeof detail === 'string' ? detail : 'Affectation impossible. Réessayez après actualisation.'}</p>}
        {mutation.isSuccess && <p role="status" className="text-sm font-semibold text-emerald-800">{mutation.data.assigned_task_ids.length} poste(s) affecté(s).</p>}
    </form>;
}
