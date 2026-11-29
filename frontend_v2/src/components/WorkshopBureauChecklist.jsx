import React from 'react';

export function emptyBureauReview(positions) {
    return { document: { authorized: false, version_checked: false, counts_checked: false }, document_resolution: '',
        positions: positions.map(p => ({ reference: p.reference, checks: {}, opening: '', technical_document: '', accessory_preparation: '', resolution: '' })) };
}

export default function WorkshopBureauChecklist({ positions, value, onChange, disabled, allowAtelierReview = false }) {
    const review = value || emptyBureauReview(positions);
    const changeRow = (index, patch) => onChange({ ...review, positions: review.positions.map((row, n) => n === index ? { ...row, ...patch } : row) });
    const checkedCount = review.positions.filter((row, i) => {
        const accessory = positions[i]?.position_type === 'ACCESSORY';
        return (accessory ? ['quantity', 'configuration', 'accessories'] : ['quantity', 'dimensions', 'configuration', 'visual', 'opening']).every(key => row.checks[key]) &&
            (accessory ? row.accessory_preparation.trim() : row.opening.trim() && row.technical_document.trim());
    }).length;
    return <fieldset disabled={disabled} className="space-y-4 rounded-xl border-2 border-blue-200 bg-blue-50 p-4" aria-label="Contrôle bureau avant transmission">
        <legend className="px-2 text-lg font-bold">Contrôle bureau · {checkedCount}/{positions.length} positions contrôlées</legend>
        <p className="text-sm">Enregistrer un brouillon n’autorise pas la fabrication. Chaque validation est conservée avec votre identité et la version du dossier.</p>
        {Object.entries({ authorized: 'Commande autorisée à fabriquer, accord vérifié', version_checked: 'Client, référence, version et absence de doublon vérifiés', counts_checked: 'Nombre de positions et quantités rapprochés du PDF' }).map(([key, label]) => <label key={key} className="flex gap-3 text-sm"><input type="checkbox" checked={review.document[key] || false} onChange={event => onChange({ ...review, document: { ...review.document, [key]: event.target.checked } })} />{label}</label>)}
        <label className="block text-sm">Justification des repères corrigés, exclusions ou annexes non associées<textarea maxLength={4000} className="mt-1 w-full rounded-lg border bg-white p-2" value={review.document_resolution} onChange={event => onChange({ ...review, document_resolution: event.target.value })} /></label>
        {positions.map((p, index) => {
            const row = review.positions[index];
            if (!row) return null;
            const accessory = p.position_type === 'ACCESSORY';
            const labels = accessory ? { quantity: 'Quantité et unité confirmées', configuration: 'Section et finition confirmées', accessories: 'Longueurs, coupes et ouvrages concernés contrôlés' } :
                { quantity: 'Quantité confirmée', dimensions: 'Dimensions d’ouvrage et unités vérifiées', configuration: 'Matière, système, finition et vitrage vérifiés', visual: 'Visuel associé au bon repère et lisible', opening: 'Sens d’ouverture et point de vue vérifiés' };
            return <section key={`${p.reference}-${index}`} aria-label={`Contrôle position ${p.reference}`} className="space-y-3 rounded-xl border bg-white p-4">
                <h4 className="font-bold">{p.reference} · {p.quantity} {accessory ? 'unité(s) à qualifier' : 'ouvrage(s)'}</h4>
                {Object.entries(labels).map(([key, label]) => <label key={key} className="flex gap-3 text-sm"><input type="checkbox" checked={row.checks[key] || false} onChange={event => changeRow(index, { checks: { ...row.checks, [key]: event.target.checked } })} />{label}</label>)}
                {accessory ? <label className="block text-sm">Préparation : longueurs en mm, nombre de coupes, quantités par ouvrage<textarea className="mt-1 w-full rounded border p-2" maxLength={4000} value={row.accessory_preparation} onChange={event => changeRow(index, { accessory_preparation: event.target.value, checks: { ...row.checks, atelier_text: false } })} /></label> : <>
                    <label className="block text-sm">Ouverture et vue de référence<input maxLength={1000} placeholder="Ex. extérieur DIN G, plan en vue extérieure" className="mt-1 w-full rounded border p-2" value={row.opening} onChange={event => changeRow(index, { opening: event.target.value, checks: { ...row.checks, atelier_text: false } })} /></label>
                    <label className="block text-sm">Plan ou document technique vérifié<input maxLength={2000} placeholder="Ex. PDF page 9, repère BAT D ; ou référence du plan complémentaire" className="mt-1 w-full rounded border p-2" value={row.technical_document} onChange={event => changeRow(index, { technical_document: event.target.value })} /></label>
                </>}
                <label className="block text-sm">Résolution d’une contradiction technique<textarea className="mt-1 w-full rounded border p-2" maxLength={4000} value={row.resolution} onChange={event => changeRow(index, { resolution: event.target.value })} /></label>
                {allowAtelierReview && <label className="flex gap-3 text-sm"><input type="checkbox" checked={row.checks.atelier_text || false} onChange={event => changeRow(index, { checks: { ...row.checks, atelier_text: event.target.checked } })} />Le repère, la gamme, la finition et les indications techniques à transmettre ne contiennent aucune information client</label>}
            </section>;
        })}
    </fieldset>;
}
