import React, { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {useAuth} from '../context/AuthContext';
import {userHasPermission,userHasAnyRole} from '../utils/roleNavigation';
import api from '../services/api';
import { Truck, Plus, RefreshCw, ArrowLeft, ArrowRight, Search } from 'lucide-react';
import './logistics-workspace.css';
import FleetSources from '../components/FleetSources';

const states = {
  available: 'Disponible', maintenance: 'Entretien', blocked: 'Indisponible',
  review: 'À vérifier', out: 'En sortie', incident: 'Incident',
};
const checks = ['Carrosserie', 'Pneus et roues', 'Vitres et rétroviseurs', 'Propreté de la cabine', 'Papiers et équipement'];
const blank = {
  id: null, revision: null, name: '', plate: '', km: 0, fuel: 100, status: 'available',
  insurance: '', service: '', note: '', drivers: [],
};
const date = value => value ? new Date(value).toLocaleString('fr-FR') : 'En cours';
const day = value => value ? value.split('-').reverse().join('/') : 'Non renseigné';

function Deadline({ label, value }) {
  const late = value && value < new Date().toLocaleDateString('sv-SE');
  return <p className={late ? 'fo-warning' : ''}>{label} · {day(value)}{late && ' · Échéance dépassée'}</p>;
}

function Photo({ id }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    let src;
    api.get('/fleet/photos/' + encodeURIComponent(id), { responseType: 'blob', signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          src = URL.createObjectURL(data);
          setUrl(src);
        }
      }).catch(() => { if (!controller.signal.aborted) setUrl('error'); });
    return () => { controller.abort(); if (src) URL.revokeObjectURL(src); };
  }, [id]);
  if (!url || url === 'error') return <span>{url ? 'Photo indisponible' : 'Chargement…'}</span>;
  return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="État du véhicule" /></a>;
}

const views = {avant:'Avant',arriere:'Arrière',gauche:'Côté gauche',droite:'Côté droit',compteur:'Compteur',complement:'Photo complémentaire',dommage:'Dommage signalé'};
function Inspection({ title, data }) {
  if (!data) return <p>{title} en attente</p>;
  return <section>
    <h3>{title} · {data.km} km · {data.fuel} %</h3>
    {title!=="Signalement" && data.checks?.map((ok, i) => <div key={i} style={{ color: ok ? '#166534' : '#b91c1c' }}>
      {ok ? '✓' : '✗'} {checks[i]}
    </div>)}
    <p>{data.note}</p>{data.severe && <strong>Immobilisation demandée</strong>}
    <div className="fo-row">{data.photos?.map(id => <figure key={id}><figcaption>{views[Object.keys(data.views || {}).find(k => data.views[k]===id)] || 'Photo'}</figcaption><Photo id={id} /></figure>)}</div>
    {data.signature && <figure><figcaption>Signature</figcaption><img src={data.signature} alt="Signature du conducteur" /></figure>}
  </section>;
}

function Trip({ trip }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{trip.driver} · {trip.reason} · {date(trip.start)} — {date(trip.end)}</summary>
    {open && <div className="fo-grid">
      <Inspection title={trip.reason==="Incident"?"Signalement":"Départ"} data={trip.departure} />
      {trip.reason!=="Incident" && <Inspection title="Retour" data={trip.arrival} />}
    </div>}
  </details>;
}

export default function FleetOffice() {
  const {user}=useAuth();
  const office=userHasAnyRole(user,['ADMIN','MANAGER','SUPER_ADMIN'])&&userHasPermission(user,'SALES_EDIT');
  const [tab, setTab] = useState('info');
  const [v, edit] = useState(null);
  const formHeading = React.useRef(null);
  const lastVehicle = React.useRef(null);
  useEffect(() => {
    if (v) formHeading.current?.focus();
    else if (lastVehicle.current) (document.querySelector(`[data-fleet-id="${lastVehicle.current}"]`) || document.querySelector('[data-fleet-id="new"]'))?.focus();
  }, [Boolean(v), v?.id]);
  const [fleetSearch, searchFleet] = useState('');
  const [fleetStatus, filterFleet] = useState('');
  const query = useQuery({
    queryKey: ['fleet-office'], gcTime: 0,
    queryFn: async () => (await api.get('/fleet/office')).data,
  });
  const revisionsQuery = useQuery({
    queryKey: ['fleet-office-revisions'], gcTime: 0, refetchInterval: 10000,
    queryFn: async () => (await api.get('/fleet/office/revisions')).data,
  });
  const { refetch } = query;
  useEffect(() => {
    if (revisionsQuery.data) refetch();
  }, [revisionsQuery.data, refetch]);
  const save = useMutation({
    mutationFn: body => body.holdId
      ? api.post('/fleet/vehicles/' + body.holdId + '/hold', { revision: body.revision })
      : api.post('/fleet/vehicles', body),
    onSuccess: async () => { edit(null); await query.refetch(); },
  });
  const { vehicles = [], users = [], trips = [], changes = [], resources = [] } = query.data || {};
  const change = patch => edit({ ...v, ...patch, dirty: true });
  const choose = (item, next="info") => { setTab(next); if (item) lastVehicle.current = String(item.id ?? 'new'); save.reset(); edit(item); };
  const current = vehicles.find(item => item.id === v?.id);
  const alerts = vehicles.filter(item => item.pending_review || item.office_hold);
  useEffect(() => {
    if (current && !v.dirty && v.revision !== current.revision) edit(current);
  }, [current, v]);
  const closing = current?.status === 'available' && v?.closing;
  const release = v?.status === 'available' && (closing || (current?.status !== 'available' &&
    (current?.pending_review || current?.status === 'blocked')));
  const out = v?.status === 'out' || current?.status === 'out';
  const stale = v?.id && current?.revision !== v.revision;
  const locked = out || stale || save.isPending;
  const history = trips.filter(t => t.vehicle_id === v?.id);
  const revisions = changes.filter(c => c.vehicle_id === v?.id);
  const detail = save.error?.response?.data?.detail;
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
  const until = new Date(Date.parse(today)+30*86400000).toISOString().slice(0,10);
  const due = vehicles.flatMap(item=>['service','insurance'].filter(key=>item[key]&&item[key]<=until).map(key=>({date:item[key],key,item}))).sort((a,b)=>a.date.localeCompare(b.date));
  const shownVehicles = vehicles.filter(item => (!fleetStatus || (fleetStatus==='alerts' ? alerts.includes(item) : fleetStatus === 'unavailable' ? !['available', 'out'].includes(item.status) : item.status === fleetStatus)) && `${item.name} ${item.plate}`.toLowerCase().includes(fleetSearch.toLowerCase()));
  return <div className="fo fleet-workspace">
    <header className="fo-top"><div><a className="fo-back" href={office?'/bureau':'/manager'}><ArrowLeft size={17}/>{office?'Mon Bureau':'Menu général'}</a><h1>Parc automobile</h1><p>Véhicules, conducteurs autorisés et historique des trajets.</p></div><div className="lg-actions">{!v && <button data-fleet-id="new" className="lg-button lg-primary" disabled={save.isPending || !query.data} onClick={() => choose(blank)}><Plus size={18}/>Ajouter un véhicule</button>}<button className="lg-button lg-secondary" disabled={query.isFetching} onClick={() => query.refetch()}><RefreshCw size={17}/>Actualiser</button></div></header>
    <nav className="lg-tabs" aria-label="Navigation du parc"><a href="/manager?view=logistics&amp;logisticsMenu=ship"><Truck size={18}/>Logistique &amp; Expédition</a><a href="/manager?view=logistics&amp;logisticsMenu=routes">Planning des tournées</a><a href="/parc" aria-current="page">Parc automobile</a><a href="/parc-auto">Ouvrir la borne</a></nav>
    {!v && <div className="lg-summary park-stats" aria-label="Synthèse du parc">{[['Tous les véhicules', '', vehicles.length], ['Disponibles', 'available', vehicles.filter(i => i.status==='available').length], ['En sortie', 'out', vehicles.filter(i => i.status==='out').length], ['Signalements','alerts',alerts.length],['Indisponibles', 'unavailable', vehicles.filter(i => !['available','out'].includes(i.status)).length]].map(([label, value, count]) => <button key={label} aria-pressed={fleetStatus===value} disabled={!query.data} onClick={() => filterFleet(value)}><strong>{query.data ? count : '—'}</strong><span>{label}</span></button>)}</div>}
    {!v && <details className="park-install"><summary>Installer une application</summary><div className="fo-apps"><span>Applications à installer</span><a href="/parc-auto?installation=1">Installer MMG Auto<ArrowRight size={15}/></a><a href="/atelier?installation=1">Installer MMG Atelier<ArrowRight size={15}/></a></div></details>}
    {revisionsQuery.isError && <p role="alert">Suivi automatique interrompu. Actualisez le parc.</p>}
    {alerts.filter(item => !v || item.id === v.id).map(item => <div role="alert" key={item.id} className={item.status === "available" ? "fo-alert fo-info fo-row" : "fo-alert fo-row"}>
      <div><strong>{item.name} · {item.plate} — {item.status === 'available' ? 'Anomalie signalée · Disponible' : item.status === 'out' ? (item.office_hold || item.unsafe ? 'Indisponible au retour' : 'Signalement en cours de trajet') : 'Départ suspendu'}</strong>
        <p>{item.damage || 'Décision du Bureau · contrôle requis'}</p></div>
      {!v && <button onClick={() => choose(item)}>Examiner le signalement</button>}
    </div>)}
    {query.isLoading && <p>Chargement du parc…</p>}
    {query.isError && <p role="alert">Impossible de charger le parc.</p>}
    {save.isSuccess && <p role="status">Véhicule enregistré.</p>}
    {!v && due.length>0 && <div className="park-due"><strong>Échéances à 30 jours</strong>
      {due.map(({date,key,item})=><button type="button" className={date<=today?'urgent':''} key={key+item.id} onClick={()=>choose(item)}>{item.name} · {key==='insurance'?'Assurance':'Entretien'} · {day(date)}</button>)}</div>}
    {!v && <section className="lg-content"><div className="lg-toolbar"><label className="lg-search"><Search size={18}/><input aria-label="Rechercher un véhicule" placeholder="Nom ou immatriculation…" value={fleetSearch} onChange={e => searchFleet(e.target.value)}/></label><select aria-label="Filtrer les véhicules" value={fleetStatus} onChange={e => filterFleet(e.target.value)}><option value="">Tous les véhicules</option>{Object.entries(states).map(([value,label]) => <option key={value} value={value}>{label}</option>)}<option value="alerts">Signalements</option><option value="unavailable">Tous les indisponibles</option></select></div>
      <div role="table" aria-label="Véhicules du parc"><div role="row" className="fo-vehicle-row lg-table-head">{['Véhicule','État','Relevés','Échéances','Action'].map(label => <span role="columnheader" key={label}>{label}</span>)}</div>
      {shownVehicles.map(item => <div role="row" className="fo-vehicle-row" key={item.id}>
        <div role="cell" data-label="Véhicule"><h2>{item.name}</h2><span className="fo-plate">{item.plate}</span></div>
        <div role="cell" data-label="État"><span className={`lg-status lg-status-${item.status}`}>{states[item.status]}</span>{item.pending_review && <small>Signalement à examiner</small>}</div>
        <div role="cell" data-label="Relevés"><strong>{Number(item.km).toLocaleString('fr-FR')} km</strong><small>Carburant · {item.fuel} %</small></div>
        <div role="cell" data-label="Échéances"><Deadline label="Assurance" value={item.insurance}/><Deadline label="Entretien" value={item.service}/></div>
        <div role="cell" className="lg-row-actions"><button data-fleet-id={item.id} className="lg-button lg-soft" disabled={save.isPending} onClick={() => choose(item)}>Fiche et trajets<ArrowRight size={16}/></button>{office && <button className="lg-button lg-primary" onClick={()=>choose(item,'cost')}>Entretien</button>}</div>
      </div>)}</div>
      {query.isSuccess && !shownVehicles.length && <div className="lg-empty"><Truck size={28}/><h2>{vehicles.length ? 'Aucun véhicule pour ce filtre' : 'Aucun véhicule enregistré'}</h2><p>{vehicles.length ? 'Modifiez la recherche ou l’état sélectionné.' : 'Ajoutez le premier véhicule, puis ses conducteurs autorisés.'}</p></div>}
      <footer className="lg-list-footer"><span>{shownVehicles.length} véhicule(s)</span>{Boolean(fleetSearch || fleetStatus) && <button className="lg-text-button" onClick={() => { searchFleet(''); filterFleet(''); }}>Réinitialiser les filtres</button>}</footer>
    </section>}
    {v?.id && <div className="park-tabs">
      <button disabled={save.isPending} onClick={()=>choose(null)}><ArrowLeft size={17}/> Parc</button>
      { [['info','Fiche véhicule'],['trips','Trajets et constats'],['log','Historique'],...(office?[['cost','Entretien et dépenses']]:[])].map(([key,l])=>
        <button key={key} aria-pressed={tab===key} onClick={()=>setTab(key)}>{l}</button>) }
    </div>}
    {v && tab==='info' && <form onSubmit={e => {
      e.preventDefault();
      if (locked) return;
      const body = Object.fromEntries(Object.keys(blank).map(k => [k, v[k] ?? blank[k]]));
      if (!v.id && v.resource_id) body.resource_id = v.resource_id;
      if (release) body.review_note = v.review_note?.trim();
      save.mutate(body);
    }}>
      <div className="fo-row">
        <h2 ref={formHeading} tabIndex={-1} style={{ marginRight: 'auto' }}>{v.id ? current?.name || v.name : 'Nouveau véhicule'}</h2>
        <button type="button" className="fo-secondary" disabled={save.isPending} onClick={() => choose(null)}>Retour au parc</button>
      </div>
      {current && ['available','out'].includes(current.status) && !current.office_hold && !current.unsafe &&
        <div className="fo-row">
          <button type="button" className="fo-hold" disabled={Boolean(stale || save.isPending || v.dirty)}
            onClick={() => save.mutate({holdId: current.id, revision: current.revision})}>
            {out ? 'Rendre indisponible au retour' : 'Rendre indisponible'}
          </button>
          <span>{v.dirty ? 'Enregistrez vos modifications avant de suspendre les départs.' : out ? 'Le conducteur pourra terminer sa restitution.' : 'Bloque immédiatement les nouveaux départs.'}</span>
        </div>}
      {out && <p>Véhicule en sortie. Modification possible après le retour.</p>}
      {Boolean(stale) && <p role="alert">La fiche a changé. Revenez au parc et rouvrez-la.</p>}
      <fieldset disabled={Boolean(locked)}>
        {!v.id && <label>Ressource existante<select value={v.resource_id || ''} onChange={e => {
          const resource = resources.find(r => r.id === Number(e.target.value));
          change({ resource_id: resource?.id, name: resource?.name || v.name });
        }}>
          <option value="">Créer une ressource</option>
          {resources.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select></label>}
        <div className="fo-grid">
          {[
            ['name','Nom'],['plate','Immatriculation'],['km','Kilométrage','number'],
            ['fuel','Carburant (%)','number'],['insurance','Échéance assurance','date'],
            ['service','Prochain entretien','date'],
          ].map(([k,label,type = 'text']) => <label key={k}>{label}
            <input type={type} required={k !== 'service'} min={type === 'number' ? 0 : undefined}
              max={k === 'fuel' ? 100 : undefined} value={v[k] ?? ''}
              onChange={e => change({ [k]: type === 'number' && e.target.value ? Number(e.target.value) : e.target.value })} />
          </label>)}
          <label>État<select value={v.status} onChange={e => change({ status: e.target.value })}>
            {Object.entries(states).map(([k,s]) => <option key={k} value={k} disabled={k === 'out'}>{s}</option>)}
          </select></label>
        </div>
        {(current?.pending_review || current?.status === 'blocked') && !out && <div>
          {release ? <label>{closing ? "Traitement du signalement" : "Contrôle effectué avant remise en service"}
            <textarea required maxLength={1000} value={v.review_note || ''} onChange={e => change({ review_note: e.target.value })} />
          </label> : current.status === 'available' ?
            <button type="button" onClick={() => change({closing: true, status:'available'})}>Traiter sans immobiliser</button>
            : <button type="button" onClick={() => change({status: 'available'})}>Préparer la remise en service</button>}
        </div>}
        <label>Notes<textarea value={v.note || ''} onChange={e => change({ note: e.target.value })} /></label>
        <h3>Conducteurs autorisés</h3>
        <div className="fo-grid">{users.map(u => <label key={u.id}>
          <input type="checkbox" disabled={!u.pin && !v.drivers.includes(u.id)} checked={v.drivers.includes(u.id)} onChange={e => change({
            drivers: e.target.checked ? [...v.drivers,u.id] : v.drivers.filter(id => id !== u.id),
          })} /> {u.name}{!u.pin && ' · sans PIN'}
        </label>)}</div>
        {!out && !stale && <div><button type="submit" disabled={release && !v.review_note?.trim()}>{save.isPending ? 'Enregistrement…' : release ? (closing ? 'Clôturer le signalement' : 'Confirmer la remise en service') : 'Enregistrer'}</button></div>}
      </fieldset>
      {save.isError && <p role="alert">{typeof detail === 'string' ? detail : 'Enregistrement impossible. Vérifiez la fiche et les autorisations.'}</p>}
    </form>}
    {office && tab==='cost' && current && <FleetSources key={current.id} vehicle={current} history={history} />}
    {v?.id && <>
      <section hidden={tab!=='trips'}>
        <h2>{current?.name} · Historique des trajets et contrôles</h2>
        {!history.length && <p>Aucun trajet enregistré.</p>}
        {history.map(t => <Trip key={t.id} trip={t} />)}
      </section>
      <section hidden={tab!=='log'}>
        <h2>{current?.name} · Historique des modifications · assurance et entretien</h2>
        {!revisions.length && <p>Aucune modification enregistrée.</p>}
        {revisions.map((c,i) => <article key={i}>
          <strong>{date(c.at)} · {c.actor} · {states[c.status]}</strong>
          <p>Assurance · {day(c.insurance)} · Entretien · {day(c.service)}</p>
          {c.hold_action && <p>Départs suspendus par le Bureau{c.office_hold && ' au retour'}</p>}
          {c.review_note && <p><b>{c.review_action === 'close' ? 'Signalement traité' : 'Remise en service'}</b> · {c.resolved_damage && <>{c.resolved_damage} — </>}{c.review_note}</p>}
          <p>{c.note}</p>
        </article>)}
      </section>
    </>}
  </div>;
}

