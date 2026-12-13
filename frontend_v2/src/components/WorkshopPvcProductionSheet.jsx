import React, { useRef } from 'react';
import './workshop-pvc-production-sheet.css';

const columns = [
    ['reference', 'Réf.'], ['designation', 'Désignation'], ['color', 'Coloris'], ['quantity', 'Qté'],
];
const cutColumns = [...columns, ['length', 'Cote / débit (mm)'], ['angles', 'Coupe'], ['marker', 'Repère']];
const fittingColumns = [...columns, ['unit', 'Unité']];

function TableHead({ fields }) {
    return <thead><tr>{fields.map(([key, label]) => <th scope="col" key={key}>{label}</th>)}</tr></thead>;
}

function TableBody({ fields, rows, title }) {
    return <tbody aria-label={title}>
        {title && <tr className="table-section"><th scope="rowgroup" colSpan={fields.length}>{title}</th></tr>}
        {rows.map((row, index) => <tr key={row.reference + index}>
            <th scope="row">{row.reference}</th>
            {fields.slice(1).map(([field]) => <td key={field}>{row[field]}</td>)}
        </tr>)}
    </tbody>;
}

export function PvcPlanNote({ data }) {
    if (!data.note && !data.note_position && !data.note_detail) return null;
    return <aside className="work-note">
        {data.note && <h4>{data.note}</h4>}
        {data.note_position && <p className="placement">{data.note_position}</p>}
        {data.note_detail && <p>{data.note_detail}</p>}
    </aside>;
}

export function PvcPlans({ data, drawing }) {
    return <section className="technical" aria-label="Croquis et débit">
        {drawing}
        <section className="cut" aria-label="Débit et cotes de feuillure">
            <header className="panel-heading">
                <h3 className="panel-title">Débit et cotes de feuillure</h3>
                {data.profile_source && <p>{data.profile_source}</p>}
            </header>
            <table aria-label="Cotes de feuillure et débit PVC">
                <TableHead fields={cutColumns} />
                {data.measurements.length > 0 && <TableBody fields={cutColumns} rows={data.measurements} title="Cotes de feuillure" />}
                <TableBody fields={cutColumns} rows={data.cuts} title="Débit des profils et renforts" />
            </table>
        </section>
    </section>;
}

export function PvcCharacteristics({ data, specs, position, header, Group }) {
    const fittingsDialog = useRef(null);
    const midpoint = Math.ceil(data.fittings.length / 2);
    return <section className="specs" aria-label="Caractéristiques">
        {header}
        <Group title="Configuration" rows={[
            ['Système', position.system_type || specs.variant],
            ['Ouverture', specs.opening || position.bureau_spec?.opening, data.opening_detail],
            ['Dormant', data.frame || data.frame_detail, data.frame ? data.frame_detail : null],
            ['Finition', specs.finish || position.color],
            ['Poignée', specs.handle || specs.other_dimensions, specs.handle ? specs.other_dimensions : null],
        ]} />
        <Group title="Vitrage" rows={[
            ['Double vitrage', specs.glazing || specs.glazing_detail, specs.glazing ? specs.glazing_detail : null],
            ['Performances', specs.performance || data.window_performance, specs.performance ? data.window_performance : null],
        ]} />
        <Group title="Ferrage et ventilation" rows={[
            ['Ferrage', data.hardware_group || data.hardware_detail, data.hardware_group ? data.hardware_detail : null],
            ['Renvoi d’angle', data.corner || data.corner_detail, data.corner ? data.corner_detail : null],
            ['Ventilation', data.ventilation || data.ventilation_detail, data.ventilation ? data.ventilation_detail : null],
        ]} />
        <Group title="Consignes du bureau" rows={[
            ['Préparation accessoire', position.bureau_spec?.accessory_preparation],
            ['Consignes de fabrication', position.bureau_spec?.instructions],
        ]} />
        {data.fittings.length > 0 && <>
            <div className="specs-actions"><button type="button" onClick={() => fittingsDialog.current?.showModal()}>Ouvrir la nomenclature complète</button></div>
            <dialog ref={fittingsDialog} className="drawing-zoom pvc-fittings" aria-label={'Nomenclature · position ' + position.reference}>
                <header className="panel-heading"><h3 className="panel-title">Nomenclature · position {position.reference}</h3>
                    <form method="dialog"><button className="primary" type="submit">Revenir à la fiche</button></form>
                </header>
                <div className="parts-layout">
                    {data.design && <p className="parts-configuration">{data.design}</p>}
                    {[data.fittings.slice(0, midpoint), data.fittings.slice(midpoint)].filter(items => items.length).map((items, index) =>
                        <table key={index} aria-label={index ? 'Suite de la nomenclature' : 'Nomenclature'}>
                            <TableHead fields={fittingColumns} />
                            <TableBody fields={fittingColumns} rows={items} />
                        </table>)}
                </div>
            </dialog>
        </>}
    </section>;
}
