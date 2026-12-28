import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import { Drawing, useManufacturingTabletLayout } from './WorkshopAluManufacturingSheet';
import './workshop-pvc-proges-sheet.css';

const number = new Intl.NumberFormat('fr-FR');
const decimal = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1 });
const millimeters = value => decimal.format(Number(value.replace(',', '.')));
const measureCodes = new Set(['HFFO', 'LFFO', 'LFFOP', 'LFFOS']);
const titles = { overview: 'Position', debit: 'Débit', inventory: 'Quincaillerie et vitrages' };

function Fact({ label, children, note }) {
    return <div><dt>{label}</dt><dd>{children}{note && <small>{note}</small>}</dd></div>;
}

function factOf(rows, pattern) {
    return rows.find(row => pattern.test(row.name));
}

function Characteristics({ position, details, specs, onView }) {
    const frame = factOf(details.cuts, /^Dormant/i);
    const fitting = factOf(details.accessories, /^Compas\b/i);
    const handle = factOf(details.accessories, /^Poign[ée]e/i);
    const cremone = factOf(details.accessories, /^Cr[ée]mone/i);
    const ventilation = factOf(details.accessories, /grille de ventilation/i);
    const glass = details.glass[0];
    const glassTypes = new Set(details.glass.map(item => item.name));
    const glassQuantity = details.glass.reduce((sum, item) => sum + item.quantity, 0);
    return <section className="panel details" aria-label="Caractéristiques">
        <h3>Caractéristiques</h3>
        <dl className="facts-head">
            <div><dt>Largeur × hauteur</dt><dd className="dimensions">{number.format(position.width)} × {number.format(position.height)} <span>mm</span></dd></div>
            <div className="quantity"><dt>Quantité</dt><dd>{number.format(position.quantity)} {position.quantity === 1 ? 'pièce' : 'pièces'}</dd></div>
        </dl>
        <dl className="facts">
            <Fact label="Configuration" note={details.opening_side}>{details.kind}</Fact>
            <Fact label="Système">{specs.variant}</Fact>
            {frame && <Fact label="Dormant" note={'Réf. ' + frame.code + (frame.marked ? ' · ligne repérée dans la fiche' : '')}>{frame.name}</Fact>}
            <Fact label="Finition">{specs.finish}</Fact>
            <Fact label="Vitrage" note={glassQuantity + (details.glass.some(row => row.code === 'PANNEAU') ? ' éléments, panneaux inclus' : ' vitrages')}>
                {glassTypes.size === 1 ? glass.name.replace('Double vitr.', 'Double vitrage') + ' · ép. ' + glass.thickness + ' mm' : 'Voir les compositions dans la nomenclature'}
            </Fact>
            {fitting && <Fact label="Ferrure" note={'Réf. ' + fitting.code + (cremone ? ' · Crémone ' + cremone.code : '')}>{fitting.name}</Fact>}
            {(handle || details.handle_height_mm) && <Fact label="Poignée" note={handle && 'Réf. ' + handle.code}>
                {[handle?.name, details.handle_height_mm && number.format(details.handle_height_mm) + ' mm'].filter(Boolean).join(' · ')}
            </Fact>}
            {ventilation && <Fact label="Ventilation" note={'Réf. ' + ventilation.code + (ventilation.marked ? ' · ligne repérée dans la fiche' : '')}>
                {ventilation.quantity} × {ventilation.name.replace('m3/h', 'm³/h')}
            </Fact>}
        </dl>
        <div className="panel-actions">
            <button type="button" className="button button-primary" onClick={() => onView('debit')}>Voir le débit</button>
            <button type="button" className="button" onClick={() => onView('inventory')}>Quincaillerie et vitrages</button>
        </div>
    </section>;
}

const cutHeaders = [['Réf.',14],['Désignation',31],['Coloris',8],['Qté',6],['Débit (mm)',12],['Angles',17],['Codes',7],['Page',5]];
const accessoryHeaders = [['Réf.',16],['Désignation',57],['Coloris',11],['Qté',8],['Page',8]];

function PartsTable({ rows, title, debit = false }) {
    const headings = debit ? cutHeaders : accessoryHeaders;
    return <article className="panel table-panel">
        <h3>{title}</h3>
        <table className={'debit-table' + (debit ? ' proges-cut-table' : ' proges-accessories')}>
            <colgroup>{headings.map(([label, width]) => <col key={label} style={{ width: width + '%' }} />)}</colgroup>
            <thead><tr>{headings.map(([label]) => <th key={label} scope="col" className={['Qté', 'Débit (mm)', 'Angles'].includes(label) ? 'number' : undefined}>{label}</th>)}</tr></thead>
            <tbody>{rows.map((row, index) => <tr key={row.code + '-' + index} className={row.marked ? 'proges-marked' : undefined}>
                <th scope="row">{row.code}</th><td>{row.name || '—'}{row.unit && ' (' + row.unit + ')'}</td><td>{row.color}</td><td className="number">{row.quantity}</td>
                {debit && <>
                    <td className="number">{millimeters(row.length)}</td>
                    <td className="number proges-nowrap">{row.angles.map(angle => angle.replace('.', ',') + '°').join(' / ')}</td>
                    <td>{row.codes || '—'}</td>
                </>}
                <td>{row.page}</td>
            </tr>)}</tbody>
        </table>
    </article>;
}

function PartsColumns({ rows, firstIndex, singleTable, debit = false }) {
    const half = singleTable ? rows.length : Math.ceil(rows.length / 2);
    const suffix = debit ? 'Débit' : 'Quincaillerie et accessoires';
    const title = (first, last) => suffix + ' · lignes ' + first + ' à ' + last;
    if (!rows.length) return null;
    return <div className="proges-columns">
        <PartsTable rows={rows.slice(0, half)} title={title(firstIndex + 1, firstIndex + half)} debit={debit} />
        {rows.length > half && <PartsTable rows={rows.slice(half)} title={title(firstIndex + half + 1, firstIndex + rows.length)} debit={debit} />}
    </div>;
}

function Debit({ details, rows, firstIndex, singleTable }) {
    const measurements = details.cuts.filter(row => measureCodes.has(row.code));
    return <section className="proges-records" aria-label="Débit et cotes de feuillure">
        <div className="panel proges-summary">
            <h3>Cotes de fond de feuillure ouvrant</h3>
            {measurements.map(row => <p key={row.code}>{row.code} <strong>{millimeters(row.length)} mm</strong></p>)}
            <p className="proges-summary-note">Longueurs et angles de la fiche PROGES · codes de coupe conservés</p>
        </div>
        <PartsColumns rows={rows} firstIndex={firstIndex} singleTable={singleTable} debit />
    </section>;
}

function Inventory({ glass, rows, firstIndex, singleTable }) {
    return <section className="proges-records" aria-label="Quincaillerie et vitrages">
        <section className="panel proges-summary proges-glass">
            <div><h3>Vitrages</h3><p>Quantité · largeur × hauteur</p></div>
            <ul>{glass.map(row => <li key={[row.code, row.width, row.height, row.page].join('-')}>
                <strong>{row.quantity} × {number.format(row.width)} × {number.format(row.height)} mm</strong>
                <small>{row.code}{row.name.includes('DEPOLI') && ' · Dépoli'} · ép. {row.thickness} mm · p. {row.page}</small>
                {row.bars && <small>{row.bars} · p. {row.bars_page}</small>}
            </li>)}</ul>
        </section>
        <PartsColumns rows={rows} firstIndex={firstIndex} singleTable={singleTable} />
    </section>;
}

export default function WorkshopPvcProgesSheet({ dialogRef, titleId, position, loadVisual, open, onClose, preview = false, positions, onSelect }) {
    const [view, setView] = useState('overview');
    const [page, setPage] = useState(0);
    const tablet = useManufacturingTabletLayout();
    useEffect(() => {
        if (!open) setView('overview');
        setPage(0);
    }, [open, position.reference, tablet]);

    const sheet = position.operator_sheet;
    const details = sheet.manufacturing;
    const debitRows = details.cuts.filter(row => !measureCodes.has(row.code));
    const rows = view === 'debit' ? debitRows : details.accessories;
    const desktopPageSize = view === 'debit' ? 22 : 30;
    const perPage = tablet ? 8 : desktopPageSize;
    const glassPages = Math.ceil(details.glass.length / 4);
    const pages = Math.max(1, Math.ceil(rows.length / perPage), view === 'inventory' ? glassPages : 1);
    const visiblePage = Math.min(page, pages - 1);
    const glassPage = tablet ? Math.min(visiblePage, Math.max(0, glassPages - 1)) : visiblePage;
    const first = visiblePage * perPage;
    const visibleRows = rows.slice(first, first + perPage);
    function changeView(next) { setView(next); setPage(0); }
    return createPortal(<dialog ref={dialogRef} aria-labelledby={titleId} className="alu-manufacturing-sheet pvc-proges-sheet"
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }} onClose={onClose}>
        {open && <div className="shell">
            <header className="topbar">
                <div className="brand"><img src={mmgLogo} alt="MMG" /><span>Atelier PVC</span></div>
                {tablet && positions?.length > 4 ? <label className="proges-position-select">
                    Position <select value={position.reference} onChange={event => onSelect(event.target.value)}>
                        {positions.map(item => <option key={item.reference} value={item.reference}>{item.reference}</option>)}
                    </select>
                </label> : positions?.length > 1 ? <nav className="view-title-buttons" aria-label="Positions du dossier">
                    {positions.map(item => <button key={item.reference} type="button" className={'button' + (item.reference === position.reference ? ' button-primary' : '')}
                        aria-pressed={item.reference === position.reference} onClick={() => onSelect(item.reference)}>Position {item.reference.slice(-3)}</button>)}
                </nav> : <span aria-hidden="true" />}
                <div className="view-title-buttons proges-topbar-actions">
                    {preview && <p className="prototype">Aperçu Bureau · fabrication non autorisée</p>}
                    <button className="button" type="button" onClick={() => dialogRef.current?.close()}><ArrowLeft aria-hidden="true" />{preview ? 'Fermer l’aperçu' : 'Retour à la tâche'}</button>
                </div>
            </header>
            <main className="view">
                <div className="view-title">
                    <div><h2 id={titleId}>{titles[view]} {position.reference}</h2>
                        <p>{[preview && position.order_reference, details.kind, number.format(position.width) + ' × ' + number.format(position.height) + ' mm'].filter(Boolean).join(' · ')}</p>
                    </div>
                    <nav className="view-title-buttons" aria-label="Vues de la position">
                        {[['overview','Croquis et caractéristiques'],['debit','Voir le débit'],['inventory','Quincaillerie et vitrages']].map(([key,label]) =>
                            <button key={key} type="button" className={'button' + (view === key ? ' button-primary' : '')}
                                aria-pressed={view === key} onClick={() => changeView(key)}>{label}</button>)}
                    </nav>
                </div>
                {view === 'overview' && <div className="overview">
                    <Drawing area="front" source={sheet.views.front} loadVisual={loadVisual} planPage={details.plan_page}
                        viewLabel="Élévation · cotes en mm" sourceLabel="Croquis châssis" />
                    <Characteristics position={position} details={details} specs={sheet.specs} onView={changeView} />
                </div>}
                {view === 'debit' && <Debit details={details} rows={visibleRows} firstIndex={first} singleTable={tablet} />}
                {view === 'inventory' && <Inventory glass={details.glass.slice(glassPage * 4, glassPage * 4 + 4)}
                    rows={visibleRows} firstIndex={first} singleTable={tablet} />}
            </main>
            <footer className="sources">
                <span>Sources · Croquis châssis p. {details.plan_page} · Fiche de fabrication p. {details.pages[0]}–{details.pages.at(-1)}</span>
                {view !== 'overview' && pages > 1 && <nav className="view-title-buttons" aria-label="Pages de la position">
                    <button className="button" type="button" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}><ChevronLeft aria-hidden="true" />Précédente</button>
                    <span aria-live="polite">Page {visiblePage + 1} sur {pages}</span>
                    <button className="button" type="button" disabled={visiblePage === pages - 1} onClick={() => setPage(visiblePage + 1)}>Suivante<ChevronRight aria-hidden="true" /></button>
                </nav>}
                <span>PROGES</span>
            </footer>
        </div>}
    </dialog>, document.body);
}

