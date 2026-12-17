import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, PanelTop, Table } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import { workshopPriorityLabel } from '../utils/workshopSignals';
import './workshop-alu-manufacturing-sheet.css';

const number = new Intl.NumberFormat('fr-FR');
const sectionLabels = { front: 'Croquis coté', vertical: 'A–A · Coupe verticale', horizontal: 'B–B · Coupe horizontale' };
const dateLabel = value => value ? value.slice(0, 10).split('-').reverse().join('/') : 'Non renseignée';
const ROWS_PER_COLUMN = 11;
const TABLET_ROWS = 8;

const landscapeTablet = '(orientation: landscape) and (min-width: 801px) and (max-width: 1200px) and (min-height: 700px)';

function watchTabletLayout(onChange) {
    const query = window.matchMedia(landscapeTablet);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
}

const isLandscapeTablet = () => window.matchMedia(landscapeTablet).matches;

export function useManufacturingTabletLayout() {
    return useSyncExternalStore(watchTabletLayout, isLandscapeTablet, () => false);
}

export function Drawing({ area, source, loadVisual, planPage, dimension, viewLabel, sourceLabel = "Plan d’affaire" }) {
    const [image, setImage] = useState(null);
    const [failed, setFailed] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        let blob;
        setImage(null);
        setFailed(false);
        loadVisual(source, controller.signal).then(data => {
            if (controller.signal.aborted) return;
            blob = URL.createObjectURL(data);
            setImage({ source, blob });
        }).catch(() => {
            if (!controller.signal.aborted) setFailed(true);
        });
        return () => {
            controller.abort();
            if (blob) URL.revokeObjectURL(blob);
        };
    }, [source, loadVisual, retry]);
    return <figure className={'panel figure-panel' + (area === 'front' ? '' : ' cut-panel') + (area === 'vertical' ? ' cut-a' : '')}>
        <header className="panel-heading"><h3>{sectionLabels[area]}</h3><p>{viewLabel || (area === 'front' ? 'Vue extérieure' : 'Cotes en mm')}</p></header>
        <div className="sheet">
            {image?.source === source && !failed ? <img src={image.blob} alt={sectionLabels[area]} onError={() => setFailed(true)} /> :
                <div className="drawing-feedback" role={failed ? 'alert' : 'status'}>
                    {failed ? <>Visuel indisponible.<button className="button" type="button" onClick={() => setRetry(value => value + 1)}>Réessayer</button></> :
                        'Chargement du plan…'}
                </div>}
        </div>
        <figcaption className="cut-caption">
            <span>{sourceLabel} · page {planPage}</span>{dimension && <span>{dimension}</span>}
        </figcaption>
    </figure>;
}

function ManufacturingWarning({ details, compact }) {
    if (!details.warnings.length) return null;
    return <aside className={'warning' + (compact ? ' debit-warning' : '')} aria-label="Alerte du bon d’atelier">
        <AlertTriangle aria-hidden="true" />
        <div>
            <h4>{details.warnings.every(item => /ferrure/i.test(item.message)) ? 'Ferrure à vérifier' : 'Point technique à vérifier'}</h4>
            {details.warnings.map(item => <strong key={item.page + item.message}>{item.message}</strong>)}
            <p>{details.bureau_decision ? 'Décision du Bureau · ' + details.bureau_decision :
                'Point à faire valider par le Bureau'} · Bon d’atelier, p. {[...new Set(details.warnings.map(item => item.page))].join(', ')}</p>
        </div>
    </aside>;
}

function Characteristics({ position, details, specs, onView }) {
    const kind = details.kind.toLocaleLowerCase('fr-FR').replace(/^./, letter => letter.toLocaleUpperCase('fr-FR'))
        .replace(/\bdofob\b/gi, 'DOFOB').replace(/\b2vtx\b/i, '2 vantaux').replace(/\b1vtl\b/i, '1 vantail');
    return <section className="panel details" aria-label="Caractéristiques">
        <h3>Caractéristiques</h3>
        <ManufacturingWarning details={details} />
        <dl className="facts-head">
            <div><dt>Largeur × hauteur hors tout</dt><dd className="dimensions">{number.format(position.width)} × {number.format(position.height)} <span>mm</span></dd></div>
            <div className="quantity"><dt>À fabriquer</dt><dd>{number.format(position.quantity)} {position.quantity === 1 ? 'ouvrage' : 'ouvrages'}</dd></div>
        </dl>
        <dl className="facts">
            <div><dt>Type d’ouvrage</dt><dd>{kind}{details.has_threshold ? ' avec seuil' : ''}<small>{details.viewpoint}{details.passive_right ? ' · Vantail droit repéré SF sur le plan' : ''}</small></dd></div>
            <div><dt>Série</dt><dd>{specs.variant}</dd></div>
            <div><dt>Finition</dt><dd>{specs.finish}</dd></div>
            {details.handle && <div><dt>Poignée</dt><dd>{details.handle.replace(/^milieu/i, 'Milieu')}</dd></div>}
            {details.glazing.map((row, index) => <div key={index}><dt>{/panneau/i.test(row.designation) ? 'Panneau' : 'Vitrage'}</dt>
                <dd>{row.designation}<small>{row.quantity} par ouvrage · {number.format(row.width)} × {number.format(row.height)} mm · {row.total} au total</small></dd></div>)}
            {(details.corner || details.joint || details.drain) && <div><dt>Assemblage</dt>
                <dd>{[details.corner, details.joint && ('Raccords en T · ' + details.joint)].filter(Boolean).join(' · ')}
                    {details.drain && <small>Drainage {details.drain}</small>}</dd></div>}
            {position.bureau_spec?.instructions && <div><dt>Consigne du Bureau</dt><dd>{position.bureau_spec.instructions}</dd></div>}
        </dl>
        <dl className="planning"><div><dt>Fin atelier</dt><dd>{dateLabel(position.due_date)}</dd></div>
            <div><dt>Priorité commande</dt><dd>{workshopPriorityLabel(position.order_priority)}</dd></div></dl>
        <nav className="panel-actions" aria-label="Documents techniques de la position">
            <button type="button" className="button button-primary" onClick={() => onView('coupes')}><PanelTop aria-hidden="true" />Voir les coupes</button>
            <button type="button" className="button" onClick={() => onView('debit')}><Table aria-hidden="true" />Voir le débit</button>
        </nav>
    </section>;
}

function CutTable({ rows, title, firstIndex }) {
    if (!rows.length) return null;
    return <section className="panel table-panel">
        <h3>{title}</h3>
        <table className="debit-table" aria-label={title}>
            <colgroup><col style={{ width:'10%' }} /><col style={{ width:'36%' }} /><col style={{ width:'13%' }} />
                <col style={{ width:'10%' }} /><col style={{ width:'10%' }} /><col style={{ width:'11%' }} /><col style={{ width:'10%' }} /></colgroup>
            <thead><tr>{['Réf.','Désignation','Longueur','Angle 1','Angle 2','Par ouvrage','Total'].map((label, index) =>
                <th scope="col" className={index > 1 ? 'number' : undefined} key={label}>{label}</th>)}</tr></thead>
            <tbody>{rows.map((row, index) => <React.Fragment key={firstIndex + index}>
                {row.family === 'beads' && rows[index - 1]?.family !== 'beads' &&
                    <tr className="group-row"><th colSpan={7}>Parcloses</th></tr>}
                <tr><th scope="row">{row.reference}</th><td>{row.designation}</td>
                    <td className="number">{row.length}</td><td className="number">{row.angles[0]}°</td><td className="number">{row.angles[1]}°</td>
                    <td className="number">{row.quantity}</td><td className="number">{row.total}</td></tr>
            </React.Fragment>)}</tbody>
        </table>
    </section>;
}

export default function WorkshopAluManufacturingSheet({ dialogRef, titleId, position, loadVisual, open, onClose, preview = false, positions, onSelect }) {
    const [view, setView] = useState('fiche');
    const [page, setPage] = useState(0);
    const title = useRef(null);
    const tablet = useManufacturingTabletLayout();
    useEffect(() => { setPage(0); }, [tablet, position.reference]);
    const { specs, views, manufacturing: details } = position.operator_sheet;
    useEffect(() => { if (open && view !== 'fiche') title.current?.focus({ preventScroll: true }); }, [view, open]);
    function changeView(next) {
        setPage(0);
        setView(next);
        if (next === 'fiche') title.current?.focus({ preventScroll: true });
    }
    const label = view === 'coupes' ? 'Coupes de la position' : view === 'debit' ? 'Débit de la position' : 'Position';
    const pageSize = tablet ? TABLET_ROWS : 2 * ROWS_PER_COLUMN;
    const pages = Math.max(1, Math.ceil(details.cuts.length / pageSize));
    const visiblePage = Math.min(page, pages - 1);
    const offset = visiblePage * pageSize;
    const displayed = details.cuts.slice(offset, offset + pageSize);
    const ticketPages = details.ticket_start === details.ticket_end ? details.ticket_start : details.ticket_start + '–' + details.ticket_end;
    const quantity = position.quantity + (position.quantity === 1 ? ' ouvrage' : ' ouvrages');
    return createPortal(<dialog ref={dialogRef} aria-labelledby={titleId} className="alu-manufacturing-sheet alu-manufacturing-tablet"
        onCancel={e => { if (view !== 'fiche') { e.preventDefault(); changeView('fiche'); } }}
        onClose={() => { setView('fiche'); setPage(0); onClose(); }}>
        {open && <div className="shell">
            <header className="topbar"><div className="brand"><img src={mmgLogo} alt="MMG" /><span>Atelier ALU</span></div>
                {tablet && positions?.length > 1 && <label className="alu-position-select">
                    Position <select aria-label="Choisir la position du dossier" value={position.reference}
                        onChange={event => onSelect(event.target.value)}>
                        {positions.map(item => <option key={item.reference} value={item.reference}>{item.reference}</option>)}
                    </select>
                </label>}
                {preview && <span className="prototype">Aperçu Bureau · fabrication non autorisée</span>}
            </header>
            <div className="view">
                <header className="view-title">
                    <div><h2 id={titleId} ref={title} tabIndex={-1}>{label} {position.reference}</h2>
                        <p>{[position.order_reference || position.internal_order_reference, view === 'debit' ?
                            quantity + ' · Longueurs en mm' : position.station_name || 'Fabrication ALU'].filter(Boolean).join(' · ')}</p>
                    </div>
                    <nav className="view-title-buttons" aria-label="Navigation de la fiche">
                        {view !== 'fiche' && <button className="button" type="button" onClick={() => changeView(view === 'coupes' ? 'debit' : 'coupes')}>
                            {view === 'coupes' ? <Table aria-hidden="true" /> : <PanelTop aria-hidden="true" />}{view === 'coupes' ? 'Voir le débit' : 'Voir les coupes'}</button>}
                        <button className="button button-primary" type="button" autoFocus={view === 'fiche'} onClick={() => view === 'fiche' ?
                            dialogRef.current?.close() : changeView('fiche')}><ArrowLeft aria-hidden="true" />
                            {view !== 'fiche' ? 'Retour à la fiche' : preview ? 'Fermer l’aperçu' : 'Retour à la tâche'}</button>
                    </nav>
                </header>
                {view === 'fiche' && <div className="overview">
                    <Drawing area="front" source={views.front} loadVisual={loadVisual} planPage={details.plan_page} />
                    <Characteristics position={position} details={details} specs={specs} onView={changeView} />
                </div>}
                {view === 'coupes' && <div className="cut-board">
                    <Drawing area="vertical" source={views.vertical} loadVisual={loadVisual} planPage={details.plan_page}
                        dimension={'Hauteur hors tout ' + number.format(position.height) + ' mm'} />
                    <Drawing area="horizontal" source={views.horizontal} loadVisual={loadVisual} planPage={details.plan_page}
                        dimension={'Largeur hors tout ' + number.format(position.width) + ' mm'} />
                </div>}
                {view === 'debit' && <div className="debit-content" data-has-warning={details.warnings.length > 0}>
                    <ManufacturingWarning details={details} compact />
                    <div className="debit-grid">
                        {tablet ? <CutTable rows={displayed}
                            title={'Débit · lignes ' + (offset + 1) + ' à ' + (offset + displayed.length)} firstIndex={offset} /> : <>
                            <CutTable rows={displayed.slice(0, ROWS_PER_COLUMN)} title="Profilés · premières lignes" firstIndex={offset} />
                            <CutTable rows={displayed.slice(ROWS_PER_COLUMN)} title="Profilés et parcloses · suite" firstIndex={offset + ROWS_PER_COLUMN} />
                        </>}
                    </div>
                </div>}
            </div>
            <footer className="sources">
                <p>{view !== 'debit' && <>Plan d’affaire p. {details.plan_page}</>}
                    {view === 'fiche' && ' · '}{view !== 'coupes' && <>Bon d’atelier p. {ticketPages}{view === 'debit' && ' · Angles repris dans l’ordre du bon'}</>}</p>
                {view === 'debit' && pages > 1 && <nav aria-label="Pages du débit" className="view-title-buttons">
                    <button className="button" type="button" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}><ChevronLeft aria-hidden="true" />Précédente</button>
                    <span aria-live="polite">{tablet ? 'Page ' + (visiblePage + 1) + ' sur ' + pages : (visiblePage + 1) + ' / ' + pages}</span>
                    <button className="button" type="button" disabled={visiblePage + 1 === pages} onClick={() => setPage(visiblePage + 1)}>Suivante<ChevronRight aria-hidden="true" /></button>
                </nav>}
            </footer>
        </div>}
    </dialog>, document.body);
}
