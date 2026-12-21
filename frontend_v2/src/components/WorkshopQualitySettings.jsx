import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCheck, Plus, Trash2 } from 'lucide-react';
import Button from './ui/Button';
import api from '../services/api';
import './workshop-quality-settings.css';

const endpoint = '/v2/workshop/quality-settings';
const names = {ALU:'ALU', PVC:'PVC', ACIER:'Acier', VOLET_ROULANT:'Volet roulant', PLIAGE:'Pliage'};

function validate(rules) {
    if (!rules.length || rules.length > 16) return 'Prévoyez de 1 à 16 critères.';
    if (!rules.some(rule=>rule.required)) return 'Gardez au moins un contrôle obligatoire.';
    const labels = rules.map(rule=>rule.label.trim().toLocaleLowerCase('fr'));
    if (labels.includes('')) return 'Renseignez chaque intitulé.';
    if (new Set(labels).size !== labels.length) return 'Choisissez des intitulés différents.';
    return '';
}

export default function WorkshopQualitySettings() {
    const [open, setOpen] = useState(false);
    return <>
        <Button variant="secondary" className="flex items-center gap-2" onClick={()=>setOpen(true)}>
            <ClipboardCheck size={18} aria-hidden="true"/>Qualité atelier
        </Button>
        {open && createPortal(<Editor close={()=>setOpen(false)}/>, document.body)}
    </>;
}

function Editor({close}) {
    const dialog = useRef(null);
    const list = useRef(null);
    const [selected, select] = useState('ALU');
    const [data, setData] = useState(null);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const [notice, setNotice] = useState('');
    const [reload, retry] = useState(0);
    useEffect(()=>{
        const el = dialog.current;
        el.showModal();
        return ()=>el.close();
    },[]);
    useEffect(()=>{
        const controller = new AbortController();
        setProblem('');
        setData(null);
        setDirty(false);
        api.get(endpoint,{signal:controller.signal}).then(({data})=>{
            if (!controller.signal.aborted) setData(data);
        }).catch(()=>{
            if (!controller.signal.aborted) setProblem('Impossible de charger les contrôles qualité.');
        });
        return ()=>controller.abort();
    },[reload]);

    const rules = data?.catalog[selected] || [];
    const invalid = data && Object.keys(names).find(code=>validate(data.catalog[code]));
    function edit(next) {
        setData({...data,catalog:{...data.catalog,[selected]:next}});
        setNotice('');
        setDirty(true);
    }
    function update(id, patch) {
        edit(rules.map(rule=>rule.id===id?{...rule,...patch}:rule));
    }
    function add() {
        edit([...rules,{id:crypto.randomUUID(),label:'',required:true,photo:false}]);
        requestAnimationFrame(()=>list.current?.lastElementChild?.querySelector('input')?.focus());
    }
    function discard() {
        return !busy && (!dirty || window.confirm('Abandonner les modifications non enregistrées de tous les ateliers ?'));
    }
    async function save() {
        if (busy || !dirty || invalid) return;
        setBusy(true);
        setNotice('');
        setProblem('');
        const catalog = Object.fromEntries(Object.entries(data.catalog).map(([code,items])=>
            [code,items.map(rule=>({...rule,label:rule.label.trim()}))]));
        try {
            const response = await api.put(endpoint,{revision:data.revision,catalog});
            if (response.data?.catalog) setData(response.data);
            else retry(n=>n+1);
            setDirty(false);
            setNotice('Contrôles enregistrés pour les prochains dossiers.');
        } catch(error) {
            const detail = error.response?.data?.detail;
            setProblem(error.response?.status===409
                ? 'Les critères ont changé ailleurs. Rechargez avant de refaire vos modifications.'
                : typeof detail==='string'? detail : 'Enregistrement impossible. Vos modifications restent visibles.');
        } finally {
            setBusy(false);
        }
    }

    return <dialog className="mmg-qset" ref={dialog} aria-labelledby="qset-title"
        onCancel={event=>{event.preventDefault();if(discard()) close();}}>
        <div className="qset-bar">
            <h2 id="qset-title">Qualité atelier</h2>
            <button type="button" disabled={busy} onClick={()=>{if(discard()) close();}}>Fermer</button>
        </div>
        <p>Ces contrôles s’appliqueront aux prochains dossiers. Une photo commune peut justifier plusieurs contrôles.</p>
        {data && <>
            {selected==='PLIAGE'&&<p>Les activités Coupe et Pliage hors chantier restent sans visa de livraison.</p>}
            <nav aria-label="Atelier à configurer">
                {Object.entries(names).map(([code,name])=><button type="button" key={code}
                    disabled={busy} aria-pressed={selected===code} onClick={()=>select(code)}>{name}</button>)}
            </nav>
            <fieldset disabled={busy}>
                <legend>{names[selected]} · {rules.length} / 16 critères</legend>
                <div ref={list} key={selected}>
                    {rules.map((rule,index)=><div className="qset-rule" key={rule.id}>
                        <input type="text" aria-label={'Critère '+(index+1)} value={rule.label} maxLength={80}
                            placeholder="Intitulé du contrôle" onChange={e=>update(rule.id,{label:e.target.value})}/>
                        <button type="button" aria-pressed={rule.required} aria-label={'Obligatoire · '+rule.label}
                            onClick={()=>update(rule.id,{required:!rule.required,photo:false})}>
                            {rule.required?'✓ Obligatoire':'Facultatif'}</button>
                        <button type="button" aria-pressed={rule.photo} aria-label={'Photo requise · '+rule.label}
                            onClick={()=>update(rule.id,{photo:!rule.photo,required:!rule.photo||rule.required})}>
                            {rule.photo?'✓ Photo requise':'Sans photo'}</button>
                        <button type="button" className="qset-trash" disabled={rules.length===1}
                            aria-label={'Retirer · '+rule.label} onClick={()=>edit(rules.filter(x=>x.id!==rule.id))}>
                            <Trash2 size={20} aria-hidden="true"/></button>
                    </div>)}
                </div>
            </fieldset>
            <button type="button" disabled={busy||rules.length>=16} onClick={add}>
                <Plus size={18} aria-hidden="true"/>Ajouter un contrôle</button>
        </>}
        {problem && <div role="alert">{problem} <button type="button" disabled={busy}
            onClick={()=>{if(discard()) retry(n=>n+1);}}>Recharger</button></div>}
        <div className="qset-bar">
            <span role="status">{invalid ? names[invalid]+' · '+validate(data.catalog[invalid]) :
                notice || (dirty?'Modifications non enregistrées':!data&&!problem?'Chargement…':'')}</span>
            <button type="button" className="qset-save" disabled={busy||!dirty||!!invalid} onClick={save}>
                {busy?'Enregistrement…':'Enregistrer'}</button>
        </div>
    </dialog>;
}
