import React, { useEffect, useId, useRef, useState } from 'react';
import api from '../services/api';
import WorkshopAluManufacturingSheet from './WorkshopAluManufacturingSheet';
import WorkshopPvcProgesSheet from './WorkshopPvcProgesSheet';

async function loadOfficeVisual(path, signal) {
    if (!/^\/v2\/workshop-imports\/[a-f0-9]{64}\/manufacturing\/\d+\/(?:front|vertical|horizontal)$/.test(path)) {
        throw new Error('Visuel atelier invalide.');
    }
    const { data } = await api.get(path, { responseType: 'blob', signal });
    if (data.type !== 'image/png') throw new Error('Visuel atelier indisponible.');
    return data;
}

export default function WorkshopManufacturingPreview({ position, positions }) {
    const dialog = useRef(null);
    const titleId = useId();
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState(null);
    const active = positions?.find(item => item.reference === selected) || position;
    const Sheet = active.operator_sheet.manufacturing.format === 'pvc-proges' ? WorkshopPvcProgesSheet : WorkshopAluManufacturingSheet;
    useEffect(() => {
        if (open && !dialog.current?.open) dialog.current?.showModal();
    }, [open]);
    return <>
        <button type="button" className="rounded-lg border border-blue-700 px-4 py-2 font-semibold text-blue-800"
            aria-haspopup="dialog" onClick={() => { setSelected(position.reference); setOpen(true); }}>Aperçu opérateur {position.reference}</button>
        <Sheet position={active} positions={positions} onSelect={setSelected} dialogRef={dialog} titleId={titleId}
            loadVisual={loadOfficeVisual} open={open} onClose={() => setOpen(false)} preview />
    </>;
}
