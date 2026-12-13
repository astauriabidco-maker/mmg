import React from 'react';

const fieldLabels = {
    opening_detail: 'Précision de l’ouverture', frame: 'Référence du dormant', frame_detail: 'Précision du dormant',
    window_performance: 'Performance de la fenêtre complète', hardware_group: 'Configuration du ferrage',
    hardware_detail: 'Références du ferrage', corner: 'Type de renvoi d’angle', corner_detail: 'Quantité de renvois d’angle',
    ventilation: 'Grille de ventilation', ventilation_detail: 'Référence de la grille',
    note: 'Consigne du croquis', note_position: 'Position de la consigne', note_detail: 'Précision de la consigne',
    profile_source: 'Référence de la fiche de fabrication', design: 'Conception pour la nomenclature',
};

const fields = ['reference', 'designation', 'color', 'quantity'];
const cut = [...fields, 'length', 'angles', 'marker'];
const tables = {
    measurements: { label: 'Tableau des cotes de feuillure', fields: cut },
    cuts: { label: 'Tableau de débit', fields: cut },
    fittings: { label: 'Nomenclature des pièces', fields: [...fields, 'unit'] },
};

export function pvcTableInputs(published) {
    return Object.fromEntries(Object.entries(tables).map(([key, { fields }]) => [
        key, (published?.[key] || []).map(row => fields.map(field => row[field]).join('\t')).join('\n'),
    ]));
}

export function parsePvcTables(input) {
    return Object.fromEntries(Object.entries(tables).map(([key, { label, fields }]) => {
        const rows = input[key].split('\n').filter(line => line.trim()).map((line, index) => {
            const values = line.split('\t').map(value => value.trim());
            const quantity = Number(values[3]);
            if (values.length !== fields.length || values.some(value => !value) || !Number.isInteger(quantity) || quantity <= 0) {
                throw new Error(label + ', ligne ' + (index + 1) + '. Vérifiez les tabulations et la quantité.');
            }
            values[3] = quantity;
            return Object.fromEntries(fields.map((field, i) => [field, values[i]]));
        });
        if (key === 'cuts' && !rows.length) throw new Error('Renseignez le tableau de débit.');
        return [key, rows];
    }));
}

export default function WorkshopBureauPvcDetails({ value, onChange, inputs, onTables, disabled }) {
    return <>
        <fieldset disabled={disabled} className="grid gap-2 sm:grid-cols-2">
            <legend className="font-bold">Compléments PVC</legend>
            {Object.entries(fieldLabels).map(([key, label]) => <label key={key}>{label}
                <input className="block w-full rounded border p-2" value={value[key] ?? ''} maxLength={180}
                    onChange={event => onChange({ ...value, [key]: event.target.value })} />
            </label>)}
        </fieldset>
        <fieldset disabled={disabled} className="space-y-2">
            <legend className="font-bold">Données de la fiche de fabrication</legend>
            <p>Collez les lignes du tableau avec une tabulation entre les colonnes, sans l’en-tête.</p>
            {Object.entries(tables).map(([key, { label }]) => <label key={key} className="block">{label}
                <span className="block text-slate-600">{key === 'fittings' ?
                    'Référence, désignation, coloris, quantité, unité' :
                    'Référence, désignation, coloris, quantité, cote ou débit en mm, angles, repère'}</span>
                <textarea className="block w-full rounded border p-2" rows={key === 'cuts' ? 5 : 3}
                    value={inputs[key]} onChange={event => onTables({ ...inputs, [key]: event.target.value })} />
            </label>)}
        </fieldset>
    </>;
}
