import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Factory, X } from 'lucide-react';
import api from '../services/api';
import './workshop-subcontract.css';

const states = { REQUESTED: 'À valider par le Bureau', REFUSED: 'Demande refusée', APPROVED: 'Envoi autorisé', SENT: 'Chez le prestataire', DONE: 'Contrôle terminé' };
const labels = {
    request:'Soumettre la demande', approve:'Valider au Bureau', refuse:'Refuser la demande',
    send:'Confirmer la sortie', receive:'Enregistrer le retour', accept:'Valider la conformité',
    reject:'Signaler un défaut', rework:'Demander la reprise', resend:'Renvoyer en reprise', invoice:'Rattacher la facture',
};
const history = {request:'Demande', approve:'Validation Bureau', refuse:'Refus', send:'Sortie', receive:'Retour',
    accept:'Conformes', reject:'Non conformes', rework:'Reprise demandée', resend:'Renvoi en reprise', invoice:'Facture liée'};
const limits = {receive:'outside', accept:'inspection', reject:'inspection', rework:'rejected', resend:'rework'};
const number = (lines,key) => lines.reduce((total,row)=>total+row[key],0);
const formatDate = d => d?.split('-').reverse().join('/');
const lineText = line => [
    [line.accepted,'conformes'], [line.outside,'en attente de retour'], [line.inspection,'à contrôler'],
    [line.rejected,'à reprendre'], [line.rework,'en attente de renvoi'],
].filter(([qty])=>qty).map(([qty, label])=>qty+' '+label).join(' · ');
const status = job => job.state !== 'SENT' ? states[job.state]
    : job.lines.some(l=>l.rejected || l.rework) ? 'Reprise nécessaire'
    : job.lines.some(l=>l.inspection) ? 'À contrôler'
    : job.lines.some(l=>l.accepted) ? 'Retour partiel' : states.SENT;

function Request({data,submit}) {
    const [selections,set] = useState({});
    const [material,setMaterial] = useState(data.choices[0]?.material);
    const materials = [...new Set(data.choices.map(c=>c.material))];
    const options = data.choices.filter(c=>c.material===material);
    const positions = [...new Set(options.map(c=>c.position_id))];
    if (!positions.length) return <p>Aucune position disponible avant un poste de fabrication. Vérifiez les retenues, les opérations et les prestations en cours.</p>;
    return <form onSubmit={e=>{
        e.preventDefault();
        const fields=new FormData(e.currentTarget);
        submit({action:'request',service:fields.get('service'),specification:fields.get('specification'),
            lines:Object.values(selections).map(task_id=>({task_id,quantity:Number(fields.get('qty'+task_id))}))});
    }}>
        <h3>Nouvelle demande</h3>
        <div className="st-grid">
            <section>
                <h4>Pièces à traiter</h4>
                {materials.length>1 && <label>Atelier<select value={material} onChange={e=>{set({});setMaterial(e.target.value);}}>{materials.map(m=><option key={m}>{m}</option>)}</select></label>}
                {positions.map(id=>{
                    const list=options.filter(c=>c.position_id===id);
                    const row=list[0];
                    return <div key={id} className="st-pick">
                        <label>Position {row.position} · {row.quantity} pièce(s)
                            <select value={selections[id]||''} onChange={e=>{
                                const next={...selections};
                                if(e.target.value) next[id]=Number(e.target.value);else delete next[id];
                                set(next);
                            }}>
                                <option value="">Non sélectionnée</option>
                                {list.map(t=><option key={t.id} value={t.id}>Avant {t.station}</option>)}
                            </select>
                        </label>
                        {selections[id] && <label>Quantité<input required type="number" min="1" max={row.quantity} name={'qty'+selections[id]} defaultValue={row.quantity}/></label>}
                    </div>;
                })}
            </section>
            <section>
                <label>Prestation<select name="service" required>{data.services.map(s=><option key={s}>{s}</option>)}</select></label>
                <label>Consigne technique<textarea name="specification" placeholder="Finition, teinte, tolérance…" required maxLength={320}/></label>
                <p className="st-note">Indiquez uniquement les détails techniques. Les quantités choisies seront réservées dès la demande. Seul le Bureau autorise la sortie.</p>
                <button className="st-main" disabled={!Object.keys(selections).length}>{labels.request}</button>
            </section>
        </div>
    </form>;
}

function ActionForm({data,job,action,line,close,submit}) {
    const max=line?.[limits[action]];
    const dispatch=action==='send'||action==='resend';
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
    const minimum=data.today||today;
    const expired=dispatch && (!job.expected || job.expected<minimum);
    const [expected,setExpected]=useState(dispatch&&!expired?job.expected:'');
    const invalid=!!expected && expected<minimum;
    return <form className="st-action" onSubmit={event=>{
        event.preventDefault();
        const fields=Object.fromEntries(new FormData(event.currentTarget));
        for (const key of ['quantity','supplier_id','invoice_line_id']) if(fields[key]) fields[key]=Number(fields[key]);
        submit({action,job_id:job.id,...(line ? {line_id:line.id}:{}),...fields});
    }}>
        <h4>{labels[action]} {line && '· Position '+line.position}</h4>
        {max>0 && <label>Quantité sur {max}<input name="quantity" type="number" min="1" max={max} required defaultValue={max}/></label>}
        {action==='approve' && <>
            <label>Prestataire<select required name="supplier_id"><option value="">Choisir un fournisseur actif</option>{data.suppliers.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            {!data.suppliers.length && <p>Ajoutez le prestataire dans Achats avant de valider.</p>}
            <label>Coût total HT (€)<input type="number" min="0" step="0.01" name="cost_ht" required/></label>
        </>}
        {(action==='approve'||dispatch) && <>
            <label>Retour prévu<input type="date" name="expected" min={minimum} required
                value={expected} onChange={e=>setExpected(e.target.value)}/></label>
            {(invalid || (expired && !expected)) &&
                <p role="alert">Choisissez une date de retour à partir du {formatDate(minimum)}. Le retour le jour de la sortie est possible.</p>}
        </>}
        {action==='invoice' && <label>Ligne de facture existante
            <select name="invoice_line_id" required><option value="">Choisir une ligne non rattachée</option>{job.invoices.map(i=><option key={i.id} value={i.id}>{i.reference} · {i.description} · {i.amount} €</option>)}</select></label>}
        {['refuse','reject','rework'].includes(action) && <label>Motif technique, sans coordonnées ni prix<textarea required name="note" maxLength={320}/></label>}
        {['send','resend','receive'].includes(action) && <label>Référence du bon {action==='receive'?'de retour':'de sortie'}<input name="document" required maxLength={100}/></label>}
        {action==='accept' && <p>Vérifiez la référence, l’aspect et la conformité à la consigne. Les pièces validées seront libérées pour le poste suivant.</p>}
        {action==='send' && <p>Confirmer la sortie physique des {number(job.lines,'quantity')} pièce(s) du bon {job.reference}.</p>}
        <div className="st-row"><button type="submit" disabled={(dispatch||action==='approve')&&(!expected||invalid)} className="st-main">{labels[action]}</button><button type="button" onClick={close}>Annuler</button></div>
    </form>;
}

function Details({data,job,submit}) {
    const [form,setForm]=useState(null);
    const [slip,showSlip]=useState(false);
    const action=(key,line)=> <button key={key} className={['reject','refuse','rework'].includes(key)?'st-danger':'st-main'}
        onClick={()=>setForm({action:key,line})}>{labels[key]}</button>;
    const total=number(job.lines,'quantity'), ok=number(job.lines,'accepted');
    return <>
        <div className="st-row"><h3>{job.reference} · {job.service}</h3><span className={'st-status '+job.state}>{status(job)}</span></div>
        <div className="st-grid">
            <section>
                <h4>{job.material} · {job.specification}</h4>
                {job.expected && <p>Retour prévu le <b>{formatDate(job.expected)}</b></p>}
                {data.office && job.supplier && <p>{job.supplier} · {job.cost_ht} € HT</p>}
                {job.history.map((event,i)=><div key={i} className="st-event"><b>{history[event.action]}</b>
                    {event.line_id && ' · '+job.lines.find(l=>l.id===event.line_id)?.position+' × '+event.quantity}
                    <small>{new Date(event.at).toLocaleString('fr-FR')}{event.by && ' · '+event.by}{event.document && ' · '+event.document}</small>
                    {event.note && <span>{event.note}</span>}
                </div>)}
                {data.office && <div className="st-row">
                    {job.state==='REQUESTED' && <>{action('approve')}{action('refuse')}</>}
                    {job.state==='APPROVED' && (job.can_send?action('send'):<p>En attente des pièces ou de la levée de la retenue technique.</p>)}
                    {job.supplier && <button onClick={()=>showSlip(!slip)}>{slip?'Fermer le bon':'Voir le bon de sortie'}</button>}
                    {job.invoices && (job.invoice_line_id?<p>Facture liée · {job.invoices[0]?.reference||'À vérifier'} · {job.invoices[0]?.amount} €</p>:
                        job.invoices.length?action('invoice'):<p>Aucune ligne de facture disponible pour ce prestataire.</p>)}
                </div>}
                {slip && <div className="st-note"><h4>Bon de sortie {job.reference}</h4>
                    <p>{data.order} · {job.supplier} · {job.service}</p><p>{job.specification}</p>
                    {job.lines.map(l=><p key={l.id}>{l.position} · {l.quantity} pièce(s)</p>)}
                    <p>Retour prévu le {formatDate(job.expected)}</p>
                    {job.history.filter(e=>['send','resend'].includes(e.action)).map((e,i)=><p key={i}>{history[e.action]} · {e.document} · {new Date(e.at).toLocaleDateString('fr-FR')}</p>)}
                </div>}
            </section>
            <section>
                <h4>{job.state==='SENT'||job.state==='DONE'?'Contrôle au retour':'Pièces à traiter'}</h4>
                {['SENT','DONE'].includes(job.state)&&<><strong className="st-total">{ok} / {total}</strong> pièces conformes
                    <progress value={ok} max={total} aria-label="Pièces conformes"/></>}
                {job.lines.map(line=><div key={line.id} className="st-line">
                    <b>Position {line.position} · {line.quantity} pièce(s)</b>
                    <p>Avant {line.station}</p>
                    {job.state==='SENT'&&<>
                        <p className={line.rejected||line.rework?'st-alert':''}>{lineText(line)}</p>
                        <div className="st-row">{Object.entries(limits).filter(([key,field])=>line[field]>0 && (key!=='resend'||data.office)).map(([key])=>action(key,line))}</div>
                    </>}
                </div>)}
                {!['DONE','REFUSED'].includes(job.state) && <p className="st-note">Seules les pièces conformes passent au poste suivant. Le visa des positions en attente reste bloqué.</p>}
            </section>
        </div>
        {form && <ActionForm key={job.id+'-'+form.action} {...form} data={data} job={job} close={()=>setForm(null)} submit={submit}/>}
    </>;
}

export default function WorkshopSubcontract({orderId,workshop,onChange}) {
    const [open,setOpen]=useState(false);
    return <>
        <button type="button" className="st-open" onClick={()=>setOpen(true)}><Factory size={20}/>Sous-traitance</button>
        {open && createPortal(<Panel key={orderId+'-'+workshop} orderId={orderId} workshop={workshop} onChange={onChange} close={()=>setOpen(false)}/>,document.body)}
    </>;
}

function Panel({orderId,workshop,onChange,close}) {
    const modal=useRef(null), lock=useRef(false);
    const [data,setData]=useState(null), [chosen,select]=useState(null), [busy,setBusy]=useState(false), [error,setError]=useState('');
    const path='/v2/workshop/orders/'+orderId+'/subcontract';
    const options=workshop==='VOLET_ROULANT'?{params:{atelier_chef:workshop}}:{};
    const load=async id=>{
        setError('');
        try {
            const {data:result}=await api.get(path,options);
            setData(result);select(id??result.jobs[0]?.id??0);
        } catch {setData(null);setError('Lecture impossible. Actualisez le dossier pour vérifier son état.');}
    };
    useEffect(()=>{
        const el=modal.current;
        el.showModal();
        load();
        return ()=>el.close();
    },[]);
    async function submit(payload) {
        if(lock.current) return;
        lock.current=true;setBusy(true);setError('');
        try {
            const {data:receipt}=await api.post(path,{...payload,request_id:crypto.randomUUID(),expected_revision:data.revision},options);
            await load(receipt.id);
            onChange?.();
        } catch(e) {
            const detail=e.response?.data?.detail;
            setError(typeof detail==='string'?detail:'Enregistrement non confirmé. Actualisez avant de réessayer.');
        } finally {lock.current=false;setBusy(false);}
    }
    const job=data?.jobs.find(j=>j.id===chosen);
    return <dialog ref={modal} className="st-panel" aria-label="Sous-traitance" onCancel={e=>{e.preventDefault();if(!busy)close();}}>
        <header><h2>Sous-traitance · AT-{orderId}</h2><button disabled={busy} onClick={()=>load(chosen)}>Actualiser</button>
            <button disabled={busy} onClick={close}><X size={18}/>Fermer</button></header>
        {error && <p role="alert">{error}</p>}
        {!data && !error && <p>Chargement…</p>}
        {data && <fieldset disabled={busy}>
            <nav aria-label="Demandes">
                <button aria-pressed={!job} onClick={()=>select(0)}>Nouvelle demande</button>
                {data.jobs.map(j=><button key={j.id} aria-pressed={j.id===chosen} onClick={()=>select(j.id)}>{j.reference} · {j.service} · {status(j)}</button>)}
            </nav>
            {job?<Details key={job.id+'-'+data.revision} job={job} data={data} submit={submit}/>:<Request key={data.revision} data={data} submit={submit}/>}
        </fieldset>}
    </dialog>;
}
