import React, { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import { workshopCodeLabel, workshopMaterials } from '../utils/workshopCoordination';
import './workshop-operator-position-sheet.css';

const numberFormat = new Intl.NumberFormat('fr-FR');
const positionTypes = {
    FABRICATION: 'Fabrication',
    ACCESSOIRE: 'Accessoire',
    NEGOCE: 'Négoce',
};

export default function WorkshopOperatorPositionSheet({ dialogRef, position, visualUrl, visualStatus, loadVisual }) {
    const titleId = useId();
    const viewerId = useId();
    const [enlarged, setEnlarged] = useState(false);
    const [showDetails, setShowDetails] = useState(false);
    const [details, setDetails] = useState(null);
    const [retry, setRetry] = useState(0);
    const detailsSource = showDetails ? position.details_visual_url : null;
    const displayedDetails = details?.source === detailsSource ? details : null;

    useEffect(() => {
        if (!detailsSource) return undefined;
        const controller = new AbortController();
        let blobUrl;
        loadVisual(detailsSource, controller.signal).then(image => {
            if (controller.signal.aborted) return;
            blobUrl = URL.createObjectURL(image);
            setDetails({ source: detailsSource, url: blobUrl });
        }).catch(() => {
            if (!controller.signal.aborted) setDetails({ source: detailsSource, failed: true });
        });
        return () => {
            controller.abort();
            if (blobUrl) URL.revokeObjectURL(blobUrl);
        };
    }, [detailsSource, loadVisual, retry]);

    function showView(toDetails) {
        if (toDetails === showDetails) return;
        setDetails(null);
        setEnlarged(false);
        setShowDetails(toDetails);
    }

    const reference = position.reference || position.id;
    const workshop = workshopMaterials.find(material => material.code === position.material);
    const order = position.internal_order_reference || position.order_reference;
    const subtitle = ['Fiche technique', order, workshopCodeLabel(position.material)].filter(Boolean).join(' · ');
    const hasDimensions = position.width != null || position.height != null;
    const dimensions = [position.width, position.height].map(value => value == null ? '—' : numberFormat.format(value));
    const quantity = position.quantity == null ? null : numberFormat.format(position.quantity)
        + (Number(position.quantity) > 1 ? ' pièces' : ' pièce');
    const opening = position.bureau_spec?.opening;
    const attributes = [
        ['Quantité', quantity],
        [position.material === 'VOLET_ROULANT' ? 'Atelier' : 'Matière', workshop?.label || workshopCodeLabel(position.material)],
        ['Couleur', position.color],
        ['Système', position.system_type],
        ['Type de position', positionTypes[position.position_type] || workshopCodeLabel(position.position_type)],
        [/^vue\b/i.test(opening || '') ? 'Vue du croquis' : 'Ouverture / vue', opening],
        ['Préparation accessoire', position.bureau_spec?.accessory_preparation],
    ].filter(([, value]) => value != null && value !== '');

    return createPortal(
        <dialog ref={dialogRef} className="operator-position-sheet" aria-labelledby={titleId} onClose={() => { setEnlarged(false); setShowDetails(false); setDetails(null); }}>
            <div className="position-sheet-layout">
                <header className="position-sheet-header">
                    <img className="position-sheet-brand" src={mmgLogo} alt="MMG Make Metal" />
                    <div className="position-sheet-identity">
                        <h2 id={titleId}>Position {reference}</h2>
                        <p>{subtitle}</p>
                    </div>
                    <button className="position-sheet-button" type="button" autoFocus onClick={() => dialogRef.current?.close()}>
                        <ArrowLeft aria-hidden="true" size={24} /> Retour à la tâche
                    </button>
                </header>
                <div className="position-sheet-content">
                    <section className="position-sheet-panel position-sheet-drawing" aria-label={detailsSource ? "Coupes et détails" : "Croquis coté"}>
                        <div className="position-sheet-drawing-bar">
                            <h3>{detailsSource ? 'Coupes et détails' : 'Croquis coté'}</h3>
                            {position.details_visual_url && <div className="position-sheet-views" role="group" aria-label="Vue technique">
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={!detailsSource} onClick={() => showView(false)}>Croquis</button>
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={Boolean(detailsSource)} onClick={() => showView(true)}>Coupes et détails</button>
                            </div>}
                            {(visualUrl || detailsSource) && <div className="position-sheet-controls" role="group" aria-label="Affichage du croquis">
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={!enlarged} onClick={() => setEnlarged(false)}>Vue entière</button>
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={enlarged} onClick={() => setEnlarged(true)}>Agrandir</button>
                            </div>}
                        </div>
                        <div className="position-sheet-viewer" id={viewerId} data-enlarged={enlarged}>
                            {detailsSource ? displayedDetails?.url ?
                                <img src={displayedDetails.url} alt={`Coupes et détails de la position ${reference}`} /> :
                                <div className="position-sheet-visual-feedback">
                                    {displayedDetails?.failed ? <>
                                        <p role="alert">Coupes et détails indisponibles.</p>
                                        <button className="position-sheet-button" type="button"
                                            onClick={() => { setDetails(null); setRetry(value => value + 1); }}>Réessayer</button>
                                    </> : <p role="status">Chargement des coupes et détails…</p>}
                                </div> : visualUrl ? <img src={visualUrl} alt={`Croquis coté de la position ${reference}`} /> :
                                <div className="position-sheet-visual-feedback"><p>{visualStatus}</p></div>}
                        </div>
                    </section>
                    <section className="position-sheet-panel position-sheet-properties" aria-label="Caractéristiques">
                        <h3>Caractéristiques</h3>
                        {hasDimensions && <>
                            <p className="position-sheet-dimension-heading">Largeur × hauteur</p>
                            <p className="position-sheet-dimensions">
                                <span>{dimensions.join(' × ')}</span> <span className="position-sheet-unit">mm</span>
                            </p>
                        </>}
                        {attributes.length > 0 ? <dl className="position-sheet-attributes">
                            {attributes.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                        </dl> : !hasDimensions && <p className="position-sheet-empty">Caractéristiques non renseignées.</p>}
                        {position.bureau_spec?.instructions &&
                            <p className="position-sheet-instructions">{position.bureau_spec.instructions}</p>}
                    </section>
                </div>
            </div>
        </dialog>,
        document.body,
    );
}
