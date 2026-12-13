import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import mmgLogo from '../assets/mmg-make-metal.webp';
import { workshopCodeLabel } from '../utils/workshopCoordination';
import './workshop-enriched-operator-sheet.css';
import { PvcCharacteristics } from './WorkshopPvcProductionSheet';

const numberFormat = new Intl.NumberFormat('fr-FR');

function Drawing({ area, title, direction, source, open, loadVisual, onZoom }) {
    const [image, setImage] = useState(null);
    const [failed, setFailed] = useState(false);
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        setImage(null);
        setFailed(false);
        if (!open || !source) return undefined;
        const request = new AbortController();
        let url;
        loadVisual(source, request.signal).then(blob => {
            if (request.signal.aborted) return;
            url = URL.createObjectURL(blob);
            setImage({ source, url });
        }).catch(() => {
            if (!request.signal.aborted) setFailed(true);
        });
        return () => {
            request.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [source, open, loadVisual, retry]);

    const url = image?.source === source && !failed ? image.url : null;
    const visual = url ? <img src={url} alt={title} onError={() => setFailed(true)} /> :
        <div className="drawing-status" role={failed ? 'alert' : 'status'}>
            {failed ? <><span>Visuel indisponible.</span><button type="button" onClick={() => setRetry(value => value + 1)}>Réessayer</button></> : 'Chargement du visuel…'}
        </div>;
    return <figure className="drawing">
        <figcaption className="panel-heading">
            <div className="drawing-name"><strong>{title}</strong>{direction && <span>{direction}</span>}</div>
            <button type="button" disabled={!url} onClick={() => onZoom({ title, url, isCut: area !== 'front' })}>
                {area === 'front' ? 'Agrandir le croquis' : 'Agrandir ' + title.replace('Coupe ', '')}
            </button>
        </figcaption>
        {visual}
    </figure>;
}

function SpecGroup({ title, rows, parts = false }) {
    const visible = rows.filter(([, value]) => value);
    if (!visible.length) return null;
    return <section className={'group' + (parts ? ' parts' : '')}>
        <h3>{title}</h3>
        <dl>{visible.map(([label, value, detail], index) => <div className="spec-row" key={label + index}>
            <dt>{label}</dt><dd>{value}{detail && <small>{detail}</small>}</dd>
        </div>)}</dl>
    </section>;
}

export default function WorkshopEnrichedOperatorSheet({ dialogRef, position, open, close, loadVisual, titleId }) {
    const cutsDialog = useRef(null);
    const zoomDialog = useRef(null);
    const [cutsOpen, setCutsOpen] = useState(false);
    const [zoom, setZoom] = useState(null);
    const { specs, views, pvc } = position.operator_sheet;
    const type = { FABRICATION: 'Fabrication', ACCESSORY: 'Accessoire', ACCESSOIRE: 'Accessoire', NEGOCE: 'Négoce' }[position.position_type];
    const summary = [
        position.quantity == null ? null : numberFormat.format(position.quantity) + (position.quantity === 1 ? ' pièce' : ' pièces'),
        position.material === 'ALU' ? 'Aluminium' : workshopCodeLabel(position.material),
        type,
    ].filter(Boolean).join(' · ');
    const dimensions = [position.width, position.height].map(value => value == null ? '—' : numberFormat.format(value));
    function showZoom(view) {
        setZoom(view);
        zoomDialog.current?.showModal();
    }
    const planView = position.bureau_spec?.opening?.match(/\bvue (?:extérieure|intérieure)\b/i)?.[0];
    const hardware = (specs.hardware ?? []).map(item => {
        const match = item.match(/^(\d+\s*×)\s*(.+)$/);
        return match ? [match[1], match[2]] : ['—', item];
    });

    const specHeader = <header className="spec-lead">
        <h3 className="panel-title">Caractéristiques</h3>
        {(position.width != null || position.height != null) && <>
            <p className="dim-label">Largeur × hauteur</p>
            <p className="dimensions">{dimensions.join(' × ')} <span>mm</span></p>
        </>}
        {summary && <p className="summary">{summary}</p>}
    </header>;

    return createPortal(<dialog ref={dialogRef} aria-labelledby={titleId} className={'operator-position-sheet operator-enriched-sheet' + (pvc ? ' operator-pvc-sheet' : '')}
        onClose={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="sheet">
            <header className="top">
                <img className="brand" src={mmgLogo} alt="MMG Make Metal" />
                <div className="identity"><h2 className="sheet-title" id={titleId}>Position {position.reference}</h2>
                    <p className="subtitle">{['Fiche technique', position.internal_order_reference, position.station_name || workshopCodeLabel(position.material)].filter(Boolean).join(' · ')}</p>
                </div>
                <button className="primary" type="button" autoFocus onClick={() => dialogRef.current?.close()}>Retour à la tâche</button>
            </header>
            <div className="workspace">
                <section className="technical" aria-label="Croquis de la position">
                    <Drawing area="front" title="Croquis coté" direction={planView && 'Plan en ' + planView}
                        source={views.front} open={open} loadVisual={loadVisual} onZoom={showZoom} />
                </section>
                {pvc ? <PvcCharacteristics data={pvc} specs={specs} position={position} header={specHeader} Group={SpecGroup} /> :
                    <section className="specs" aria-label="Caractéristiques">
                        {specHeader}
                        <SpecGroup title="Configuration" rows={[
                            ['Système', position.system_type || specs.variant, position.system_type ? specs.variant : null],
                            ['Ouverture', specs.opening || position.bureau_spec?.opening],
                            ['Finition', specs.finish || position.color],
                            ['Cotes du croquis', specs.handle || specs.other_dimensions, specs.handle ? specs.other_dimensions : null],
                        ]} />
                        <SpecGroup title="Vitrage et panneau" rows={[
                            ['Double vitrage', specs.glazing || specs.glazing_detail, specs.glazing ? specs.glazing_detail : null],
                            ['Panneau bas', specs.panel || specs.panel_detail, specs.panel ? specs.panel_detail : null],
                            ['Porte complète', specs.performance],
                        ]} />
                        <SpecGroup title="Quincaillerie" rows={hardware} parts />
                        <SpecGroup title="Consignes du bureau" rows={[
                            ['Préparation accessoire', position.bureau_spec?.accessory_preparation],
                            ['Consignes de fabrication', position.bureau_spec?.instructions],
                        ]} />
                        <div className="specs-actions">
                            <button type="button" aria-haspopup="dialog" onClick={() => {
                                cutsDialog.current?.showModal();
                                setCutsOpen(true);
                            }}>Voir les coupes</button>
                        </div>
                    </section>}
            </div>
        </div>
        {!pvc && <dialog ref={cutsDialog} className="drawing-zoom cuts-dialog" aria-label="Coupes de la position"
            onClose={event => { if (event.target === event.currentTarget) setCutsOpen(false); }}>
            <header className="panel-heading">
                <h3 className="panel-title">Coupes de la position</h3>
                <form method="dialog"><button className="primary" type="submit">Revenir à la fiche</button></form>
            </header>
            <div className="cut-drawings">
                <Drawing area="vertical" title="Coupe A–A" direction="Verticale" source={views.vertical}
                    open={open && cutsOpen} loadVisual={loadVisual} onZoom={showZoom} />
                <Drawing area="horizontal" title="Coupe B–B" direction="Horizontale" source={views.horizontal}
                    open={open && cutsOpen} loadVisual={loadVisual} onZoom={showZoom} />
            </div>
        </dialog>}
        <dialog ref={zoomDialog} className="drawing-zoom" aria-label={zoom?.title || 'Dessin agrandi'}>
            <header className="panel-heading"><h3 className="panel-title">{zoom?.title}</h3>
                <form method="dialog"><button className="primary" type="submit">{zoom?.isCut ? 'Revenir aux coupes' : 'Revenir à la fiche'}</button></form>
            </header>
            {zoom && <img src={zoom.url} alt={zoom.title} />}
        </dialog>
    </dialog>, document.body);
}
