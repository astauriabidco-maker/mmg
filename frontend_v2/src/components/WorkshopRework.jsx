import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import api from '../services/api';

function duration(job, now) {
    const start = Date.parse(job.started_at);
    const live = job.state === 'RUNNING' && Number.isFinite(start)
        ? Math.max(0, Math.floor((now-start)/1000)) : 0;
    const total = Number(job.seconds || 0) + live;
    return [Math.floor(total/3600), Math.floor(total/60)%60, total%60]
        .map(n => String(n).padStart(2,'0')).join(':');
}

export default function WorkshopRework({ username, workshop, tasks, active, online, locked, now, onBusy }) {
    const client = useQueryClient();
    const modal = useRef(null);
    const attempt = useRef(null);
    const [orderId, setOrderId] = useState(null);
    const [note, setNote] = useState('');
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const query = useQuery({
        queryKey: ['workshop','reworks',username],
        queryFn: async ({signal}) => {
            const {data} = await api.get('/v2/workshop/reworks',{signal});
            if (!Array.isArray(data)) throw new Error('Réponse indisponible');
            return data.filter(r => r.operator === username);
        },
        refetchInterval: 10000, retry: 1, refetchOnMount: 'always',
    });
    const mine = query.data || [];
    const running = mine.find(r=>r.state==='RUNNING');
    const jobs = mine.filter(r => !workshop || r.material===workshop)
        .sort((a,b)=>['RUNNING','ASSIGNED','SUBMITTED'].indexOf(a.state)-['RUNNING','ASSIGNED','SUBMITTED'].indexOf(b.state));
    const current = jobs.find(r=>r.order_id===orderId);
    React.useEffect(()=>{
        if (orderId!=null && !current) {
            modal.current?.close(); setOrderId(null); setNote(''); setError('');
        }
    },[current,orderId]);
    const job = current || jobs[0];
    if (!job) return query.isError ? <small role="status">Reprises indisponibles · nouvelle tentative automatique</small> : null;
    const started = job.state==='RUNNING';
    const sent = job.state==='SUBMITTED';
    const blocked = !started && !sent && (running || active);
    const disabled = pending || locked || !online || query.isError;
    const title = sent ? 'Reprise à vérifier' : started ? 'Reprise en cours' : 'Reprise prioritaire';
    const station = code => tasks.find(t=>t.station===code)?.station_name || ({ALU_DEBIT:'Débit ALU',PVC_DEBIT:'Débit PVC'}[code] || code.replaceAll('_',' '));
    async function apply() {
        if (disabled || blocked || sent || (started && !note.trim())) return;
        const action = started ? 'submit' : 'start';
        const text = started ? note.trim() : '';
        const key = JSON.stringify([job.order_id, job.revision, action, text]);
        if (attempt.current?.key!==key) attempt.current={key,id:crypto.randomUUID()};
        setError(''); setPending(true); onBusy(true);
        try {
            await api.post('/v2/workshop/orders/'+job.order_id+'/rework',{
                action, request_id:attempt.current.id, expected_revision:job.revision, note:text,
            });
            attempt.current=null;
            setNote('');
            await client.invalidateQueries({queryKey:['workshop']});
        } catch (e) {
            const detail = e.response?.data?.detail;
            setError(typeof detail==='string' ? detail : 'Enregistrement non confirmé. Vérifiez la reprise avant de réessayer.');
            await query.refetch();
        } finally {
            setPending(false); onBusy(false);
        }
    }
    return <div>
        <button type="button" disabled={locked} style={{width:'100%',background:sent?'#075c92':'#99330a',color:'white',minHeight:46,padding:8}}
            onClick={()=>{setOrderId(job.order_id);modal.current.showModal();}}>
            <Wrench aria-hidden="true"/>{title} · {job.reference} · {started ? duration(job, now) : job.positions.join(', ')}
            {jobs.length>1 && ' · '+jobs.length+' dossiers'}
        </button>
        <dialog ref={modal} aria-label="Reprises atelier" onCancel={e=>{if(pending)e.preventDefault();}}>
            <div className="operator-dialog-heading"><h2>{title}</h2>
                <button disabled={pending} onClick={()=>modal.current.close()}>Fermer</button>
            </div>
            {jobs.length>1 && <label>Dossier <select value={job.order_id} disabled={pending || Boolean(note)} onChange={e=>{
                setOrderId(jobs.find(r=>String(r.order_id)===e.target.value).order_id);setError('');
            }}>{jobs.map(r=><option key={r.order_id} value={r.order_id}>{r.reference} · {r.positions.join(', ')}</option>)}</select></label>}
            <h3>{job.reference} · {job.positions.join(', ')}</h3>
            <p>{[...new Set(job.stations)].map(station).join(', ')} · {job.quantity} pièce{job.quantity>1?'s':''} par position</p>
            <p style={{borderLeft:'5px solid #c75012',padding:12,marginBlock:12,overflowWrap:'anywhere'}}>{job.note}</p>
            <p>Temps de reprise <strong style={{fontSize:'1.5em',fontVariantNumeric:'tabular-nums'}}>{duration(job,now)}</strong> · Quantités produites inchangées</p>
            {sent ? <p role="status">Correction envoyée au contrôle. {job.correction}</p> : <>
                {blocked && <p role="status">Terminez ou suspendez le travail en cours avant de démarrer cette reprise.</p>}
                {started && <label>Correction effectuée
                    <textarea style={{width:'100%',padding:12}} rows={3} value={note} required disabled={pending}
                        onChange={e=>setNote(e.target.value)} placeholder="Décrivez la correction avant le nouveau contrôle"/>
                </label>}
                <button style={{width:'100%',marginTop:16,background:'#066b9f',color:'white',minHeight:54}} disabled={disabled || Boolean(blocked) || (started && !note.trim())} onClick={apply}>
                    {pending ? 'Enregistrement…' : started ? 'Renvoyer au contrôle' : 'Démarrer la reprise'}
                </button>
            </>}
            {error && <p role="alert">{error}</p>}
            {(!online || query.isError) && <p role="status">Synchronisation nécessaire avant toute action.</p>}
        </dialog>
    </div>;
}
