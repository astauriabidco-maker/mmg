import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, Grid, Layers, Plus, Scissors, X } from 'lucide-react';
import { OperatorChoice, Overlay, Pager } from './WorkshopAssignmentGrid';
import './folding-assignment.css';

const posts = [
    { code:'PLIAGE_COUPE', title:'Coupe', Icon:Scissors, permission:'pliage_cutting' },
    { code:'AUTRES_PLIAGE', title:'Pliage', Icon:Layers, permission:'pliage' },
];
const label = person => person.full_name || person.label || person.username;
const count = n => n+' tâche'+(n>1?'s':'');
const rows = 4;
const postFor = job => posts.find(post => post.code === job.station_code);

export default function FoldingAssignmentGrid({jobs, operators, user, writer, failed, onEdit, onAssigned}) {
    const [page,setPage] = useState(0);
    const [selection,setSelection] = useState(new Map());
    const [operator,setOperator] = useState('');
    const [confirming,setConfirming] = useState(false);
    const [detail,setDetail] = useState(null);
    const free = jobs.filter(j=>j.category==='folding' && j.status==='PENDING' && !j.assignee_id && postFor(j));
    const groups = posts.map(post=>({...post,items:free.filter(j=>postFor(j)===post)})).filter(p=>p.items.length);
    const length = Math.max(0,...groups.map(g=>g.items.length));
    const currentPage = Math.min(page,Math.max(0,Math.ceil(length/rows)-1));
    const selected = free.filter(job => selection.has(job.id));
    const team = operators.filter(person=>person.pliage || person.pliage_cutting);
    const enabled = person => selected.every(job=>person[postFor(job).permission]);
    const chosen = team.find(person=>person.username===operator);
    const stale = selection.size!==selected.length || selected.some(job=>selection.get(job.id)!==job.revision)
        || Boolean(operator && (!chosen || !enabled(chosen)));
    const dirty = Boolean(selection.size || operator);
    const locked = failed || writer.locked || stale;
    const valid = !locked && selected.length>0 && selected.length<=500 && chosen;
    const help = selected.length>0 && team.some(person=>!enabled(person))
        ? <small className="ag-help">En gris, les opérateurs non habilités à tous les postes choisis.</small> : null;
    useEffect(()=>{onEdit(dirty);return ()=>onEdit(false);},[onEdit,dirty]);

    function clear() {
        setSelection(new Map());
        setOperator('');
    }
    function toggle(list) {
        if (locked) return;
        const next=new Map(selection);
        if (list.every(job=>next.has(job.id))) list.forEach(job=>next.delete(job.id));
        else {
            for (const job of list) next.set(job.id,job.revision);
            if (chosen && list.some(job=>!chosen[postFor(job).permission])) setOperator('');
        }
        setSelection(next);
    }
    function assign() {
        if (!valid) return;
        setConfirming(false);
        writer.submit('PATCH','/folding-selection',{
            operator_id:chosen.id,
            tasks:selected.map(({id,revision})=>({id,revision})),
        },onAssigned);
    }
    if (!free.length && !dirty) return <p role="status">Aucune tâche libre à affecter.</p>;
    const summary = groups.map(group=>[group.title,group.items.filter(job=>selection.has(job.id)).length])
        .filter(([,n])=>n).map(([name,n])=>name+' · '+n).join(' / ');
    return <div className="ag-root folding-grid">
        <div className="ag-panel">
            <div className="ag-line">
                <h3>Choisir les tâches</h3>
                <Pager page={currentPage} length={length} size={rows} label="Groupes de tâches" setPage={setPage}/>
                <div className="ag-actions">
                    <button type="button" disabled={!dirty||writer.locked} onClick={clear}><X/> Effacer la sélection</button>
                    <button type="button" disabled={locked||!free.length} onClick={()=>toggle(free)}
                        aria-pressed={!!free.length && selection.size===free.length}><Grid/> Toutes les tâches libres</button>
                </div>
            </div>
            <div className="fg-columns">
                {groups.map(({code,title,Icon,items})=>{
                    const n=items.filter(job=>selection.has(job.id)).length;
                    return <section key={code} aria-label={title}>
                        <button type="button" className="fg-post" disabled={locked} onClick={()=>toggle(items)}
                            aria-pressed={n ? n===items.length || 'mixed' : false}>
                            <Icon/>{title} · {n ? n+' / '+items.length : count(items.length)}
                        </button>
                        {items.slice(currentPage*rows,(currentPage+1)*rows).map(job=>{
                            const active=selection.has(job.id);
                            return <div key={job.id} className="fg-entry">
                                <button type="button" disabled={locked} aria-pressed={active} onClick={()=>toggle([job])}>
                                    {active?<Check/>:<Plus/>}
                                    <span>{job.title}{job.estimated_minutes && <small>{job.estimated_minutes} min prévues</small>}</span>
                                </button>
                                <button type="button" aria-label={'Détails · '+job.title} onClick={()=>setDetail(job)}>Détails</button>
                            </div>;
                        })}
                    </section>;
                })}
            </div>
            <div className="ag-footer"><span>Touchez un titre de poste pour sélectionner toute la colonne.{help}</span></div>
        </div>
        <aside className="ag-side" aria-label="Préparer l’affectation">
            <section><div className="ag-line"><h3>Ma sélection</h3><b>{count(selection.size)}</b></div>
                <p>{summary || 'Choisissez une ou plusieurs tâches.'}</p>
            </section>
            <OperatorChoice team={team} username={user.username} operator={operator} enabled={enabled}
                locked={locked} onSelect={setOperator} help={help}/>
            <section className="ag-review" aria-live="polite">
                {stale ? <strong>La liste a changé. Effacez la sélection et vérifiez les tâches.</strong>
                    : selection.size>500 ? <strong>Sélectionnez au maximum 500 tâches à la fois.</strong>
                    : <b>{chosen?label(chosen):'Choisissez un opérateur'}</b>}
                <button type="button" className="ag-primary" disabled={!valid} onClick={()=>setConfirming(true)}>
                    Vérifier l’affectation <ChevronRight/>
                </button>
            </section>
        </aside>
        {detail && <Overlay title={detail.title} onClose={()=>setDetail(null)}>
            <p>{detail.station_label} · {detail.type_label}</p>
            {detail.estimated_minutes && <p>{detail.estimated_minutes} min prévues</p>}
            <p>{detail.instructions || 'Aucune consigne supplémentaire.'}</p>
        </Overlay>}
        {confirming && <Overlay title={'Confier le travail à '+(chosen ? label(chosen):operator)+' ?'} onClose={()=>setConfirming(false)}>
            {!valid ? <p role="alert">La sélection a changé. Fermez et vérifiez les tâches.</p> : <>
                <p>{count(selected.length)} · {summary}</p>
                <dl>{selected.map(job=><div key={job.id}><dt>{job.station_label}</dt><dd>{job.title}</dd></div>)}</dl>
                <p>Les tâches restent à démarrer séparément.</p>
            </>}
            <button type="button" className="ag-primary" disabled={!valid} onClick={assign}><Check/> Confirmer l’affectation</button>
        </Overlay>}
    </div>;
}
