import React, { useEffect, useState } from 'react';
import api from '../services/api';
import './delivery-week.css';

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Paris' }).format(new Date());
function monday(day, offset = 0) {
    const d = new Date(day + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay()+6)%7 + offset);
    return d.toISOString().slice(0,10);
}
export function hhmm(n) {
    return n == null ? '' : String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
}
export const slotText = r => r.start_minute == null ? 'Journée' : hhmm(r.start_minute)+' – '+hhmm(r.end_minute);
const short = d => d.slice(8)+'/'+d.slice(5,7);

export default function DeliveryWeek({routes, onPlan, week, setWeek, onDetail}) {
    const [vehicles,setVehicles] = useState([]);
    const [byVan,setByVan] = useState(true);
    const [error,setError] = useState(false);
    const days = Array.from({length:7},(_,i)=>monday(week,i));
    const visible = routes.filter(r=>days.includes(r.planned_date?.slice(0,10)));
    useEffect(()=>{
        const ctrl = new AbortController();
        setError(false);
        api.get('/v2/logistics/dispatch-options',{params:{planned_date:days[0]},signal:ctrl.signal})
            .then(({data})=>{if(!ctrl.signal.aborted)setVehicles(data.vehicles || []);})
            .catch(()=>{if(!ctrl.signal.aborted){setVehicles([]);setError(true);}});
        return ()=>ctrl.abort();
    },[week,routes]);
    const rows = new Map();
    for(const v of vehicles) {
        if(byVan) rows.set(v.id,v.name+' · '+v.plate);
        else for(const d of v.drivers) rows.set(d.id,d.name+' · '+d.username);
    }
    const key = r => (byVan?r.fleet_vehicle_id:r.driver_user_id) ?? (byVan?r.vehicle:r.driver_name);
    for(const r of visible) if(!rows.has(key(r)))rows.set(key(r),byVan?r.vehicle:r.driver_name);
    return <section className="dw" aria-label="Planning hebdomadaire">
        <div className="dw-tools">
            <button aria-label="Semaine précédente" onClick={()=>setWeek(monday(week,-7))}>←</button>
            <b>{short(days[0])} – {short(days[6])} {days[6].slice(0,4)}</b>
            <button aria-label="Semaine suivante" onClick={()=>setWeek(monday(week,7))}>→</button>
            <button onClick={()=>setWeek(today())}>Aujourd’hui</button>
            <button aria-pressed={byVan} onClick={()=>setByVan(true)}>Véhicules</button>
            <button aria-pressed={!byVan} onClick={()=>setByVan(false)}>Chauffeurs</button>
        </div>
        {error&&<p role="alert">Parc non chargé. Seules les tournées enregistrées sont affichées.</p>}
        <div className="dw-grid dw-axis"><b>{visible.length} tournée(s)</b>{days.map((day,i)=><b key={day} className={day===today()?'dw-current':''}>{['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'][i]} {day.slice(8)}</b>)}</div>
        {[...rows].map(([id,name])=>{
            const van = byVan && vehicles.find(v=>v.id===id);
            return <div key={id} className="dw-grid"><strong>{name}{van?.suspended&&<small>Départs suspendus</small>}</strong>
            {days.map(day=>{
                const items=visible.filter(r=>key(r)===id&&r.planned_date.slice(0,10)===day).sort((a,b)=>a.start_minute-b.start_minute);
                return <div key={day}><span>{short(day)}</span>{items.map(r=>{
                    const held=r.status==='PLANNED'&&vehicles.some(v=>v.id===r.fleet_vehicle_id&&v.suspended);
                    return <button key={r.id} className={'dw-trip '+(held?'dw-held':r.status)} onClick={()=>onDetail(r)}>
                        {slotText(r)}<small>{byVan?r.driver_name:r.vehicle}</small><small>{held?'À réaffecter':r.status==='COMPLETED'?'Terminée':r.status==='IN_TRANSIT'?'En cours':'Prévue'}</small>
                    </button>;
                })}
                {!items.length&&day>=today()&&!van?.suspended&&<button className="dw-free" aria-label={'Planifier le '+short(day)+' pour '+name} onClick={()=>onPlan(day,byVan?van:null,byVan?null:id)}>+</button>}</div>;
            })}</div>;
        })}
        {!rows.size&&<p>Aucune ressource à afficher.</p>}
        <small>Heures de Paris · Les disponibilités sont vérifiées à la sélection du créneau. Les anciennes tournées sans horaire réservent la journée.</small>
    </section>;
}
export {today};
