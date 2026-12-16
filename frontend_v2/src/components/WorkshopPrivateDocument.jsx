import React, { useEffect, useState } from 'react';
import api from '../services/api';

export default function WorkshopPrivateDocument({ sourceId, workshopTicket = false }) {
    const endpoint = workshopTicket ? 'workshop-ticket' : 'source';
    const [source, setSource] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!/^[a-f0-9]{64}$/.test(sourceId || '')) return undefined;
        const controller = new AbortController(); let blob;
        setSource(null); setFailed(false);
        api.get(`/v2/workshop-imports/${sourceId}/${endpoint}`, { responseType: 'blob', signal: controller.signal }).then(response => {
            if (controller.signal.aborted) return;
            if (response.data.type !== 'application/pdf') throw new Error('Invalid PDF response');
            blob = URL.createObjectURL(response.data); setSource(blob);
        }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
        return () => { controller.abort(); if (blob) URL.revokeObjectURL(blob); };
    }, [sourceId, endpoint]);
    return <aside aria-label="PDF source du contrôle" className="space-y-2 lg:sticky lg:top-0 lg:self-start">
        <h3 className="font-bold">{workshopTicket ? "Bon d’atelier" : "Document source"}</h3>
        {source ? <><a className="inline-block underline min-h-11" href={source} target="_blank" rel="noopener noreferrer">Ouvrir le PDF source en grand</a><iframe title="PDF source à comparer aux positions" src={source} className="h-[70vh] w-full rounded-lg border bg-slate-100" /></> : <p>{failed ? 'PDF source indisponible. Ne transmettez pas sans vérifier le document.' : 'Chargement du PDF privé…'}</p>}
    </aside>;
}
