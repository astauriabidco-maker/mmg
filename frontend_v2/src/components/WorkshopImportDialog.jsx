import React, { useEffect, useRef, useState } from 'react';
import { X, Upload, Trash2, FileCheck, AlertTriangle } from 'lucide-react';
import './workshop-receipt.css';
import './bureau-reception.css';
import api from '../services/api';
import { workshopMaterials } from '../utils/workshopCoordination';
import WorkshopPrivateDocument from './WorkshopPrivateDocument';
import WorkshopManufacturingPreview from './WorkshopManufacturingPreview';

const materialOptions = [...workshopMaterials].sort((a, b) => a.label.localeCompare(b.label, 'fr'));
const inputClass = 'w-full border border-slate-300 rounded-lg px-3 py-2 bg-white text-slate-900';
const nullable = value => value === '' || value == null ? null : value;
const errorMessage = error => {
    const detail = error?.response?.data?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map(item => `${(item.loc || []).slice(1).join('.')}: ${item.msg}`).join(' ; ');
    return 'Import impossible. Vérifiez le PDF et la connexion, puis réessayez.';
};

const formats = [
    ['alu', 'ALU', 'Plan d’affaire + bon d’atelier'],
    ['pvc-proges', 'PVC PROGES', 'Croquis + fiche de fabrication'],
    ['order', 'PDF de commande', 'Un seul document'],
];
const normalized = text => String(text ?? '').trim().toLowerCase();
function checkFile(file) {
    if (!file) return '';
    if (!/\.pdf$/i.test(file.name)) return 'Sélectionnez un fichier PDF.';
    if (!file.size) return 'Le fichier est vide.';
    if (file.size > 10 * 1024 * 1024) return 'Le PDF dépasse 10 Mo.';
    return '';
}
function reviewPositions(rows) {
    const counts = new Map();
    for (const p of rows) {
        const key = normalized(p.reference);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return rows.map(p => {
        const errors = [];
        const key = normalized(p.reference);
        if (!key) errors.push('Repère manquant');
        else if (counts.get(key) > 1) errors.push('Repère en double');
        const q = Number(p.quantity);
        if (!Number.isInteger(q) || q < 1 || q > 1000000) errors.push('Quantité invalide');
        if (!materialOptions.some(m => m.code === p.material)) errors.push('Atelier à préciser');
        const dims = [p.width, p.height];
        if ((p.position_type !== 'ACCESSORY' || dims.some(v => nullable(v) != null)) &&
            !dims.every(v => Number(v) >= 0.01 && Number(v) <= 1000000)) errors.push('Dimensions à corriger');
        return errors;
    });
}

function DocumentSlot({id, label, file, onFile, busy, inputRef, guided}) {
    const issue = checkFile(file);
    return <div className="receipt-slot">
        <label htmlFor={id}>{label}</label>
        <input ref={inputRef} id={id} type="file" accept=".pdf,application/pdf" disabled={busy} required={!guided} hidden={guided && !!file}
            onChange={event => {onFile(event.target.files?.[0] || null); if(guided)event.target.value="";}} />
        {issue ? <strong role="alert">{issue}</strong> : file ?
            <span>{guided ? file.name : 'Fichier sélectionné'} · {Math.ceil(file.size / 1024)} Ko</span> : <span>PDF obligatoire · 10 Mo maximum</span>}
        {guided && file && <button className="br-change" type="button" disabled={busy} onClick={()=>document.getElementById(id)?.click()}>Remplacer</button>}
    </div>;
}

function PrivateVisual({ url, thumb=false }) {
    const host = useRef(null);
    const [blob, setBlob] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!url || !/^\/v2\/workshop-imports\/[a-f0-9]{64}\/visual\/\d+$/.test(url)) return undefined;
        setBlob(null); setError('');
        const controller = new AbortController();
        let objectUrl;
        let started = false;
        const load = async () => {
            if (started) return;
            started = true;
            try {
                const response = await api.get(`${url}/atelier-suggestion`, { responseType: 'blob', signal: controller.signal });
                if (response.data.type !== 'image/png') throw new Error('Format inattendu');
                if (controller.signal.aborted) return;
                objectUrl = URL.createObjectURL(response.data);
                setBlob(objectUrl);
            } catch (err) {
                if (!controller.signal.aborted) setError('Croquis coté non isolé : consultez le PDF source et préparez un recadrage au contrôle bureau.');
            }
        };
        let observer;
        if (typeof IntersectionObserver !== 'undefined') {
            observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) load(); });
            observer.observe(host.current);
        } else load();
        return () => {
            controller.abort();
            observer?.disconnect();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [url]);
    return <div ref={host} className="min-h-20 rounded-lg bg-slate-100 p-2" aria-hidden={thumb||undefined}>
        {blob ? <img src={blob} alt={thumb?"":"Croquis coté de la position"} className="max-h-80 max-w-full mx-auto object-contain" />
            : <p className="text-sm text-slate-500">{error || (url ? 'Chargement du visuel…' : 'Aucun visuel extrait')}</p>}
    </div>;
}

export default function WorkshopImportDialog({ bureau=false, open, onClose, onImported, orders = [], onExisting, initialMode = 'order' }) {
    const [file, setFile] = useState(null);
    const [mode, setMode] = useState(initialMode);
    const pair = mode !== 'order';
    const pvc = mode === 'pvc-proges';
    const [ticket, setTicket] = useState(null);
    const [ticketOpen, setTicketOpen] = useState(false);
    const switchMode = code => {
        if (mode === code || busy) return;
        setMode(code);
        setFile(null);
        setTicket(null);
        setError('');
    };
    const [preview, setPreview] = useState(null);
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [created, setCreated] = useState(null);
    const [sourceOpen, setSourceOpen] = useState(false);
    const request = useRef(null);
    const fileInput = useRef(null);
    const scroller = useRef(null);
    const cards = useRef(new Map());
    const jump = index => {
        const card = cards.current.get(index);
        card?.focus({preventScroll:true});
        card?.scrollIntoView({block:'start'});
    };
    useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [preview,error]);
    useEffect(() => {
        if (!open) {
            request.current?.abort();
            setSourceOpen(false); setTicketOpen(false); setMode(initialMode); setTicket(null); setFile(null); setPreview(null); setForm(null); setError(''); setBusy(false); setCreated(null);
        }
        return () => request.current?.abort();
    }, [open]);
    useEffect(() => {
        if (open) fileInput.current?.focus();
    }, [open]);
    if (!open) return null;

    const rows = form?.positions || [];
    const checks = reviewPositions(rows);
    const invalid = checks.flatMap((errors,i) => errors.length ? [i] : []);
    const total = rows.reduce((sum,p) => sum + (Number(p.quantity) || 0), 0);
    const warningCount = rows.filter(p => p.warnings?.length).length;
    const existing = form?.reference.trim() && orders.find(o=>normalized(o.reference)===normalized(form.reference));
    const canSave = form?.reference.trim() && form.client_name.trim() && !existing && rows.length && !invalid.length;
    const previewPositions = form?.positions.map(position => ({
        ...position, order_reference: form.reference, order_priority: Number(form.priority), due_date: form.due_date,
        operator_sheet: preview.operator_previews?.[position.source_position_index],
    }));
    const editPosition = (index, field, value) => setForm(current => ({ ...current,
        positions: current.positions.map((position, offset) => offset === index ? { ...position, [field]: value } : position),
    }));
    const upload = async event => {
        event.preventDefault();
        if (!file || busy || checkFile(file) || (pair && (!ticket || checkFile(ticket)))) return;
        setBusy(true); setError('');
        const controller = new AbortController(); request.current = controller;
        const data = new FormData();
        if (pair && file.size === ticket.size) {
            try {
                const [a,b] = await Promise.all([file.arrayBuffer(), ticket.arrayBuffer()]);
                if (controller.signal.aborted) return;
                const other = new Uint8Array(b);
                if (new Uint8Array(a).every((v,i)=>v===other[i])) {
                    setBusy(false); setError('Les deux fichiers sont identiques. Choisissez le second document de fabrication.'); return;
                }
            } catch {
                if (!controller.signal.aborted) { setBusy(false); setError('Lecture impossible. Sélectionnez à nouveau les deux documents.'); }
                return;
            }
        }
        data.append(pair ? 'plan' : 'file', file);
        if (pair) data.append('workshop_ticket', ticket);
        if (pvc) data.append('source_format', mode);
        try {
            const response = await api.post(pair ? '/v2/workshop-imports/manufacturing-preview' : '/v2/workshop-imports/preview', data, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setPreview(response.data);
            setForm({ reference: response.data.reference || '', client_name: response.data.client_name || '',
                priority: 25, due_date: response.data.workshop_due_date || '', notes: '', positions: response.data.positions.map((position, index) => ({
                    ...position, source_position_index: index, position_type: position.position_type || 'FABRICATION',
                })) });
        } catch (err) { if (!controller.signal.aborted) setError(errorMessage(err)); }
        finally { if (!controller.signal.aborted) setBusy(false); }
    };
    const confirm = async event => {
        event.preventDefault();
        if (busy || created || !canSave) return;
        setBusy(true); setError('');
        const controller = new AbortController(); request.current = controller;
        try {
            const payload = { ...form, source_id: preview.source_id,
                priority: Number(form.priority), due_date: nullable(form.due_date),
                positions: form.positions.map(position => ({ ...position,
                    quantity: Number(position.quantity), width: nullable(position.width) == null ? null : Number(position.width),
                    height: nullable(position.height) == null ? null : Number(position.height),
                    color: nullable(position.color), system_type: nullable(position.system_type), notes: nullable(position.notes),
                })) };
            const response = await api.post('/v2/workshop-imports/confirm', payload, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setCreated(response.data);
            // Parent owns navigation/refresh. Preserve success if its refresh fails,
            // so a confirmed PDF is never accidentally submitted a second time.
            try { await onImported?.(response.data); }
            catch { setError('Dossier créé. Actualisez la liste des commandes pour le retrouver.'); }
        } catch (err) { if (!controller.signal.aborted) setError(errorMessage(err)); }
        finally { if (!controller.signal.aborted) setBusy(false); }
    };

    function selectPair(files){
        if(busy)return;
        if(files.length!==2)return setError('Choisissez deux PDF ensemble, ou utilisez les champs séparés.');
        const [a,b]=files;
        if(checkFile(a)||checkFile(b))return setError(checkFile(a)||checkFile(b));
        const first=pvc?/croquis/i:/plan/i;
        const second=pvc?/fab/i:/bon/i;
        const reverse=(first.test(b.name)&&!first.test(a.name))||(second.test(a.name)&&!second.test(b.name));
        setFile(reverse?b:a);setTicket(reverse?a:b);setError('');
    }
    const firstWarning=rows.findIndex(p=>p.warnings?.length);
    return <div className="fixed inset-0 z-[250] bg-slate-950/70 flex items-center justify-center p-4"
        onKeyDown={event => { if (event.key === 'Escape' && !busy && !event.target.closest('dialog')) onClose?.(); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="workshop-import-title"
            data-guided={bureau} className="mmg-receipt bg-white rounded-2xl shadow-xl max-w-6xl w-full max-h-[94vh] flex flex-col overflow-hidden">
            <header className="flex justify-between items-center p-5 border-b">
                <div><h2 id="workshop-import-title" className="text-xl font-bold">{bureau?'Importer un chantier':'Importer un dossier atelier'}</h2>
                    {bureau?<ol className="br-steps">{['Documents','Analyse et vérification','Organisation','Contrôle et transmission'].map((title,i)=><li key={title} aria-current={i===(preview?1:0)?'step':undefined}>{i+1} · {title}</li>)}</ol>:<p className="text-sm text-slate-500">{preview ? '2 sur 3 · Vérifier les positions avant le contrôle Bureau' : '1 sur 3 · Choisir les documents'}</p>}</div>
                <button type="button" aria-label="Fermer" disabled={busy} onClick={onClose} className="p-2 disabled:opacity-40"><X /></button>
            </header>
            <div ref={scroller} className="overflow-y-auto p-5 space-y-5">
                {error && <div role="alert" className="p-3 rounded-lg bg-red-50 text-red-800 whitespace-pre-wrap">{error}</div>}
                {created ? <div role="status" className="rounded-xl bg-green-50 p-5 text-green-900">
                    <FileCheck className="mb-2" /><p className="font-bold">Dossier {created.reference} créé en brouillon.</p>
                    <p>Le bureau peut maintenant le libérer pour répartition.</p>
                    <button type="button" onClick={onClose} className="mt-4 px-4 py-2 rounded-lg bg-green-800 text-white">Fermer</button>
                </div> : !preview ? <form onSubmit={upload} className="receipt-upload">
                    <fieldset disabled={busy}>
                        <legend>Type de documents</legend>
                        <div className="receipt-modes">
                            {formats.map(([code, title, description]) => <button key={code} type="button"
                                aria-pressed={mode === code} onClick={() => switchMode(code)}>
                                <b>{title}</b><span>{description}</span>
                            </button>)}
                        </div>
                    </fieldset>
                    {bureau&&pair&&<div className="br-drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();selectPair([...e.dataTransfer.files])}}>
                        <strong>Déposez les deux PDF ensemble</strong>
                        <label className="br-browse">Choisir les PDF<input type="file" multiple accept=".pdf,application/pdf" disabled={busy} onChange={e=>{selectPair([...e.target.files]);e.target.value='';}}/></label>
                        {file&&ticket?<><span>Vérifiez le rôle de chaque document avant l’analyse.</span><button type="button" disabled={busy} onClick={()=>{setFile(ticket);setTicket(file);setError('')}}>Inverser les PDF</button></>:<span>10 Mo par fichier · Sélection séparée possible ci-dessous</span>}
                    </div>}
                    <div className="receipt-files" key={mode}>
                        <DocumentSlot guided={bureau && pair} id="workshop-pdf" inputRef={fileInput} busy={busy} file={file}
                            label={pvc ? 'Croquis des châssis (PDF)' : pair ? 'Plan d’affaire (PDF)' : 'PDF de commande (10 Mo maximum)'}
                            onFile={value => { setFile(value); setError(''); }} />
                        {pair && <DocumentSlot guided={bureau && pair} id="workshop-ticket" busy={busy} file={ticket}
                            label={pvc ? 'Fiche de fabrication (PDF)' : 'Bon d’atelier (PDF)'}
                            onFile={value => { setTicket(value); setError(''); }} />}
                    </div>
                    <div className="receipt-bottom">
                        <p>{pair ? 'Choisissez deux PDF de la même affaire et de la même révision.' : 'Le PDF reste privé au Bureau.'}<br/>L’aperçu ne transmet rien à l’atelier.</p>
                        <button className="receipt-primary" type="submit" disabled={!file || busy || !!checkFile(file) || (pair && (!ticket || !!checkFile(ticket)))}>
                            <Upload size={19} />{busy ? 'Analyse en cours…' : 'Extraire et prévisualiser'}</button>
                    </div>
                </form> : <form id="receipt-review" onSubmit={confirm} className="space-y-5">
                    <div className="receipt-summary">
                        <strong>{rows.length} position{rows.length>1?'s':''} · {total} pièce{total>1?'s':''}</strong>
                        <span>{invalid.length} à corriger · {warningCount} avec avertissement</span>
                        {invalid.length > 0 && <button type="button" onClick={()=>jump(invalid[0])}>Voir la première erreur</button>}
                        {bureau&&invalid.length===0&&firstWarning>=0&&<button type="button" onClick={()=>jump(firstWarning)}>Voir le premier avertissement</button>}
                    </div>
                    {existing && <div role="alert" className="receipt-conflict">
                        <span>Référence déjà enregistrée · AT-{existing.id}. Le dossier existant reste inchangé.</span>
                        {onExisting && <button type="button" onClick={() => onExisting(existing.id)} disabled={busy}>Ouvrir le dossier existant</button>}
                    </div>}
                    <h3 className="font-bold">Aller à une position</h3>
                    <nav className={bureau?'receipt-index br-cards':'receipt-index'} aria-label="Aller à une position">
                        {rows.map((p,i)=><button type="button" key={p.source_position_index} onClick={()=>jump(i)}
                            className={checks[i].length?'fix':p.warnings?.length?'warn':''}>
                            {bureau?<><PrivateVisual thumb url={p.visual_url}/><span><b>Position {p.reference||i+1}</b><br/>{p.width && p.height ? p.width+' × '+p.height+' mm':'Dimensions à vérifier'}<br/>Qté {p.quantity??'—'} · {checks[i].length?'À corriger':p.warnings?.length?'À vérifier':'Voir la position'}</span></>:<span>{p.reference || 'N° '+(i+1)} · {checks[i].length?'À corriger':p.warnings?.length?'À vérifier':'Qté '+(p.quantity ?? '—')}</span>}
                        </button>)}
                    </nav>
                    {pair && <p>Les repères, cotes, matériaux et quantités viennent des deux PDF. Pour les modifier, chargez les documents corrigés.</p>}
                    <details className="rounded-lg border p-3" onToggle={event => setSourceOpen(event.currentTarget.open)}><summary className="cursor-pointer font-medium">{pvc ? 'Consulter le croquis des châssis' : pair ? 'Consulter le plan d’affaire' : 'Consulter le PDF source'}</summary>{sourceOpen && <WorkshopPrivateDocument sourceId={preview.source_id} />}</details>
                    {pair && <details className="rounded-lg border p-3" onToggle={event => setTicketOpen(event.currentTarget.open)}>
                        <summary className="cursor-pointer font-medium">{pvc ? 'Consulter la fiche de fabrication' : 'Consulter le bon d’atelier'}</summary>{ticketOpen && <WorkshopPrivateDocument sourceId={preview.source_id} workshopTicket />}
                    </details>}
                    <div className="space-y-5">
                    {!!preview.warnings?.length && <div role="status" className="bg-amber-50 text-amber-900 rounded-lg p-3">
                        <AlertTriangle size={18} className="inline mr-2" />{preview.warnings.join(' ')}
                    </div>}
                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <label>Référence<input required maxLength={200} className={inputClass} value={form.reference} onChange={e => setForm({ ...form, reference: e.target.value })} /></label>
                        <label>Client<input required maxLength={300} className={inputClass} value={form.client_name} onChange={e => setForm({ ...form, client_name: e.target.value })} /></label>
                        <label>Priorité<select required className={inputClass} value={form.priority} onChange={e => setForm({ ...form, priority: Number(e.target.value) })}><option value={0}>Basse</option><option value={25}>Normale</option><option value={50}>Haute</option><option value={100}>Urgente</option></select></label>
                        <div>
                            <label htmlFor="workshop-import-due-date">Fin atelier</label>
                            <input id="workshop-import-due-date" type="date" className={inputClass} value={form.due_date}
                                aria-describedby={preview.workshop_due_date ? 'workshop-import-due-date-source' : undefined}
                                onChange={e => setForm({ ...form, due_date: e.target.value })} />
                            {preview.workshop_due_date && <small id="workshop-import-due-date-source" className="block text-slate-600">
                                Date lue dans le PDF : {preview.workshop_due_date.split('-').reverse().join('/')}. À vérifier par le Bureau.
                            </small>}
                        </div>
                    </div>
                    {bureau&&<p>Le brouillon reste au Bureau. Après enregistrement, ouvrez le contrôle Bureau pour valider ou retenir les positions avant toute transmission.</p>}
                    <label className="block">Notes bureau<textarea maxLength={10000} className={inputClass} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>

                    {form.positions.map((position, index) => <article tabIndex={-1} ref={node=>{ if(node) cards.current.set(index,node); else cards.current.delete(index); }} key={position.source_position_index} className="border rounded-xl p-4 space-y-3">
                        <div className="flex justify-between items-center"><h4 className="font-semibold">Position {position.reference} · page {position.source_page}</h4>
                            <button type="button" hidden={pair} aria-label={`Retirer la position ${position.reference}`} disabled={busy} onClick={() => setForm({ ...form, positions: form.positions.filter((_, offset) => offset !== index) })} className="p-2 text-red-700"><Trash2 size={18} /></button></div>
                        {!!checks[index].length && <p className="receipt-problem">{checks[index].join(' · ')}{pair && ' · Chargez les PDF corrigés.'}</p>}
                        {!!position.warnings?.length && <p className="text-sm text-amber-800 bg-amber-50 p-2 rounded-lg">{position.warnings.join(' ')}</p>}
                        {previewPositions[index].operator_sheet && <WorkshopManufacturingPreview position={previewPositions[index]}
                            positions={pair ? previewPositions : undefined} />}
                        <div className="grid lg:grid-cols-2 gap-4">
                            <PrivateVisual url={position.visual_url} />
                            <div className="grid grid-cols-2 gap-3">
                                <label>Repère<input readOnly={pair} required maxLength={100} className={inputClass} value={position.reference} onChange={e => editPosition(index, 'reference', e.target.value)} /></label>
                                <label>Quantité<input readOnly={pair} required type="number" min="1" max="1000000" step="1" className={inputClass} value={position.quantity ?? ''} onChange={e => editPosition(index, 'quantity', e.target.value)} /></label>
                                <label>Type<select disabled={pair} className={inputClass} value={position.position_type} onChange={e => editPosition(index, 'position_type', e.target.value)}>
                                    <option value="FABRICATION">Ouvrage à fabriquer</option><option value="ACCESSORY">Accessoire à préparer</option></select></label>
                                <label>Matériau / atelier<select disabled={pair} required className={inputClass} value={position.material || ''} onChange={e => editPosition(index, 'material', e.target.value)}>
                                    <option value="">À préciser</option>{materialOptions.map(({code,label})=><option key={code} value={code}>{label}</option>)}</select></label>
                                <label>Largeur (mm)<input readOnly={pair} required={position.position_type !== 'ACCESSORY' || !!position.height} type="number" min="0.01" max="1000000" step="any" className={inputClass} value={position.width ?? ''} onChange={e => editPosition(index, 'width', e.target.value)} /></label>
                                <label>Hauteur (mm)<input readOnly={pair} required={position.position_type !== 'ACCESSORY' || !!position.width} type="number" min="0.01" max="1000000" step="any" className={inputClass} value={position.height ?? ''} onChange={e => editPosition(index, 'height', e.target.value)} /></label>
                                <label>Couleur<input readOnly={pair} maxLength={500} className={inputClass} value={position.color || ''} onChange={e => editPosition(index, 'color', e.target.value)} /></label>
                                <label>Système<input readOnly={pair} maxLength={500} className={inputClass} value={position.system_type || ''} onChange={e => editPosition(index, 'system_type', e.target.value)} /></label>
                            </div>
                        </div>
                        <label className="block">Informations techniques<textarea maxLength={4000} className={inputClass} rows={3} value={position.description || ''} onChange={e => editPosition(index, 'description', e.target.value)} /></label>
                        <label className="block">Consignes de fabrication<textarea maxLength={4000} className={inputClass} rows={4} value={position.instructions || ''} placeholder="Aucune consigne repérée dans cette position ; vérifier le PDF source." onChange={e => editPosition(index, 'instructions', e.target.value)} /></label>
                        <label className="block">Notes privées bureau / longueur accessoire<textarea maxLength={4000} className={inputClass} value={position.notes || ''} onChange={e => editPosition(index, 'notes', e.target.value)} /></label>
                        <div className="receipt-index">
                            <button type="button" onClick={()=>{scroller.current.scrollTop=0;}}>Retour au résumé</button>
                            {index+1<rows.length && <button type="button" onClick={()=>jump(index+1)}>Position suivante</button>}
                        </div>
                    </article>)}
                    {!form.positions.length && <p role="alert" className="text-amber-800">Aucune position à confirmer. Choisissez un autre PDF.</p>}

                    </div>
                </form>}
            </div>
            {preview && !created && <footer className="receipt-bottom">
                <button type="button" disabled={busy} onClick={()=>{
                    if (!window.confirm('Abandonner cet aperçu et ses modifications pour choisir de nouveaux PDF ?')) return;
                    setSourceOpen(false); setTicketOpen(false); setFile(null); setTicket(null); setPreview(null); setForm(null); setError('');
                }}>Changer de PDF</button>
                <span aria-live="polite">{!form.reference.trim() || !form.client_name.trim() ? 'Complétez la référence et le client.' :
                    existing ? 'Cette référence existe déjà.' : invalid.length ? invalid.length+' position(s) à corriger' : 'Aucun envoi à l’atelier'}</span>
                <button type="submit" form="receipt-review" className="receipt-primary" disabled={busy || !canSave}>
                    {busy ? 'Création…' : 'Enregistrer le brouillon'}</button>
            </footer>}
        </section>
    </div>;
}

