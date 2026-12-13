import React, { useId, useState } from 'react';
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

export default function WorkshopOperatorPositionSheet({ dialogRef, position, visualUrl }) {
    const titleId = useId();
    const viewerId = useId();
    const [enlarged, setEnlarged] = useState(false);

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
        <dialog ref={dialogRef} className="operator-position-sheet" aria-labelledby={titleId} onClose={() => setEnlarged(false)}>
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
                    <section className="position-sheet-panel position-sheet-drawing" aria-label="Croquis coté">
                        <div className="position-sheet-drawing-bar">
                            <h3>Croquis coté</h3>
                            <div className="position-sheet-controls" role="group" aria-label="Affichage du croquis">
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={!enlarged} onClick={() => setEnlarged(false)}>Vue entière</button>
                                <button className="position-sheet-button" type="button" aria-controls={viewerId}
                                    aria-pressed={enlarged} onClick={() => setEnlarged(true)}>Agrandir</button>
                            </div>
                        </div>
                        <div className="position-sheet-viewer" id={viewerId} data-enlarged={enlarged}>
                            {visualUrl && <img src={visualUrl} alt={`Croquis coté de la position ${reference}`} />}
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
