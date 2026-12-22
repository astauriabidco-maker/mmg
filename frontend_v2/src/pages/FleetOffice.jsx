import React, { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {useAuth} from '../context/AuthContext';
import {userHasPermission,userHasAnyRole} from '../utils/roleNavigation';
import api from '../services/api';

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
  const [v, edit] = useState(null);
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
  const choose = item => { save.reset(); edit(item); };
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
  return <div className="fo">
    <style>{`
.fo{color:#193755;padding:clamp(12px,2vw,28px);display:grid;gap:16px;overflow-wrap:anywhere;max-width:1440px;margin:auto}
.fo .fo-alert{border-left:6px solid #aa261e;background:#fff2ec;color:#85251d;padding:16px;border-radius:10px}
.fo .fo-alert button{margin-left:auto;background:#982923}
.fo .fo-alert.fo-info{background:#fff5da;border-color:#bc6700;color:#7a4000}
.fo .fo-info button{background:#935000}.fo button.fo-hold{background:#a32229;min-height:48px}
.fo h1,.fo h2,.fo h3{font-weight:700}
.fo h1{font-size:24px}.fo h2{font-size:19px;margin-bottom:12px}
.fo-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.fo-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px}
.fo article,.fo details,.fo form{padding:18px;border:1px solid #d6e1ee;border-radius:12px;background:white}
.fo input:not([type=checkbox]),.fo select,.fo textarea{display:block;width:100%;border:1px solid #aebfd2;border-radius:7px;padding:9px;background:white}
.fo button{background:#1559ad;color:white;padding:10px 15px;border-radius:8px;font-weight:600}
.fo a,.fo button.fo-secondary{color:#1559ad;background:white;text-decoration:underline;text-underline-offset:3px}
.fo button:disabled,.fo label:has(input:disabled){opacity:.6}.fo summary{cursor:pointer;font-weight:600;padding:6px}
.fo img{max-width:100%;width:170px;max-height:140px;object-fit:contain}
.fo fieldset{display:grid;gap:14px;min-width:0}.fo [role=alert],.fo-warning{color:#b91c1c;font-weight:600}
.fo article button{margin-top:14px}.fo article strong{color:#1559ad}
.fo p{margin:5px 0}.fo input[type=checkbox]{width:18px;height:18px;vertical-align:middle}
`}</style>
    <div className="fo-row">
      <a href={office?'/bureau':'/manager'}>← {office?'Mon Bureau':'Menu général'}</a>
      <a href="/manager?view=logistics&amp;logisticsMenu=ship">Logistique &amp; Expédition</a>
      <h1 style={{ marginRight: 'auto' }}>Parc automobile</h1>
      <a href="/parc-auto">Ouvrir la borne</a>
      <a href="/parc-auto?installation=1">Installer MMG Auto</a>
      <a href="/atelier?installation=1">Installer MMG Atelier</a>
      {!v && <button disabled={save.isPending || !query.data} onClick={() => choose(blank)}>Ajouter un véhicule</button>}
      <button className="fo-secondary" disabled={query.isFetching} onClick={() => query.refetch()}>Actualiser</button>
    </div>
    {revisionsQuery.isError && <p role="alert">Suivi automatique interrompu. Actualisez le parc.</p>}
    {alerts.filter(item => !v || item.id === v.id).map(item => <div role="alert" key={item.id} className={item.status === "available" ? "fo-alert fo-info fo-row" : "fo-alert fo-row"}>
      <div><strong>{item.name} · {item.plate} — {item.status === 'available' ? 'Anomalie signalée · Disponible' : item.status === 'out' ? (item.office_hold || item.unsafe ? 'Indisponible au retour' : 'Signalement en cours de trajet') : 'Départ suspendu'}</strong>
        <p>{item.damage || 'Décision du Bureau · contrôle requis'}</p></div>
      {!v && <button onClick={() => choose(item)}>Examiner le signalement</button>}
    </div>)}
    {query.isLoading && <p>Chargement du parc…</p>}
    {query.isError && <p role="alert">Impossible de charger le parc.</p>}
    {save.isSuccess && <p role="status">Véhicule enregistré.</p>}
    {!v && query.isSuccess && !vehicles.length && <p>Aucun véhicule enregistré.</p>}
    {!v && <div className="fo-grid">{vehicles.map(item => <article key={item.id}>
      <h2>{item.name} · {item.plate}</h2>
      <strong>{states[item.status]}</strong>
      <p>{item.km} km · Carburant {item.fuel} %</p>
      <Deadline label="Assurance" value={item.insurance} />
      <Deadline label="Entretien" value={item.service} />
      <button disabled={save.isPending} onClick={() => choose(item)}>Fiche et trajets</button>
    </article>)}</div>}
    {v && <form onSubmit={e => {
      e.preventDefault();
      if (locked) return;
      const body = Object.fromEntries(Object.keys(blank).map(k => [k, v[k] ?? blank[k]]));
      if (!v.id && v.resource_id) body.resource_id = v.resource_id;
      if (release) body.review_note = v.review_note?.trim();
      save.mutate(body);
    }}>
      <div className="fo-row">
        <h2 style={{ marginRight: 'auto' }}>{v.id ? current?.name || v.name : 'Nouveau véhicule'}</h2>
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
    {v?.id && <>
      <section>
        <h2>Historique des trajets et contrôles</h2>
        {!history.length && <p>Aucun trajet enregistré.</p>}
        {history.map(t => <Trip key={t.id} trip={t} />)}
      </section>
      <section>
        <h2>Historique des modifications · assurance et entretien</h2>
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
