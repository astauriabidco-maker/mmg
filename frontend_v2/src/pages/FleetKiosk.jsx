import AutoInstall from '../components/AutoInstall'
import React,{useEffect,useRef,useState} from 'react'
import {Camera,KeyRound,Undo2,AlertTriangle,Home,Delete,CheckCircle,Clock,Wrench,Ban,Truck} from 'lucide-react'
import logo from '../assets/mmg-make-metal.webp'
import {FleetPhotos} from './FleetPhotos'
import './fleet.css'

const states={available:['Disponible',CheckCircle],out:['En déplacement',Truck],review:['Retour à contrôler',Clock],maintenance:['En entretien',Wrench],incident:['Incident signalé',AlertTriangle],blocked:['Indisponible',Ban]}
const checks=['Carrosserie','Pneus et roues','Vitres et rétroviseurs','Propreté de la cabine','Papiers et équipement']
const motives=['Livraison','Approvisionnement','Intervention chantier','Garage','Déplacement professionnel','Autre']
const names={start:'Prendre un véhicule',return:'Restituer un véhicule',incident:'Signaler un incident'}
const number=n=>Number(n).toLocaleString('fr-FR')
async function api(path,body,headers={}){
 const r=await fetch('/api/fleet/'+path,{cache:'no-store',headers:{...headers,'Content-Type':'application/json'},...(body?{method:'POST',body:JSON.stringify(body)}:{})})
 const data=await r.json().catch(()=>({}))
 if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'Impossible de valider. Vérifiez les données.')
 return data
}
function van(i){let h=[9,31,10,42,6,9,26,26][i],w=i===3?54:i%2?18:0,c=['#fafcfe','#b5cada','#fff','#dde5ed','#fff','#95aec1','#fff','#dce6ec'][i];return `<svg class="auto" viewBox="0 0 340 142" aria-hidden="true"><defs><linearGradient id="b${i}" x2="0" y2="1"><stop stop-color="${c}"/><stop offset=".65" stop-color="${c}"/><stop offset="1" stop-color="#8096a6"/></linearGradient><linearGradient id="g" x2="1" y2="1"><stop stop-color="#7796ad"/><stop offset="1" stop-color="#142d40"/></linearGradient></defs><g transform="translate(${w/2} 0)"><ellipse cx="${170-w/2}" cy="128" rx="${159-w/2}" ry="7" fill="#203443" opacity=".14"/><path d="M17 107L20 ${h+9} Q21 ${h} 31 ${h}H${224-w} Q${238-w} ${h} ${245-w} ${h+10} L${279-w} 68 L${308-w} 77 Q${320-w} 81 ${319-w} 110L${309-w} 114H22Z" fill="url(#b${i})" stroke="#7991a5" stroke-width="1.5"/><path d="M20 74H${208-w}L${196-w} 91H19" fill="#056ca0"/><path d="M${214-w} 74h17l-12 17h-17z" fill="#ac232c"/><path d="M${217-w} ${h+6} h10 Q${237-w} ${h+6} ${242-w} ${h+15}L${268-w} 67H${217-w}Z" fill="url(#g)"/><path d="M${210-w} ${h+5}V100M${273-w} 68v24 M${103-w/2} ${h+6}V100" fill="none" stroke="#8195a3"/><image href="${logo}" x="${111-w/2}" y="${h+4}" width="${89-w/2}" height="${63-h}"/><path d="M14 110H${320-w} M${220-w} 72h12" stroke="#293946" stroke-width="7"/><path d="M19 66v25" stroke="#b22029" stroke-width="7"/><path d="M${300-w} 80l15 4v7h-13z" fill="#fff"/>${[69,265-w].map(x=>`<circle cx="${x}" cy="109" r="21" fill="#172430"/><circle cx="${x}" cy="109" r="13" fill="#a5b4bf" stroke="#485763" stroke-width="2"/><circle cx="${x}" cy="109" r="6" fill="#526371" stroke="#d6e1e8" stroke-width="3"/>`).join('')}</g></svg>`}

function Signature({send,busy,delivery}){
 const ref=useRef(),draw=useRef(false),ink=useRef(false)
 function trace(e,first){
  const c=ref.current,r=c.getBoundingClientRect(),ctx=c.getContext('2d')
  const x=(e.clientX-r.left)*c.width/r.width,y=(e.clientY-r.top)*c.height/r.height
  if(first){c.setPointerCapture(e.pointerId);draw.current=true;ctx.beginPath();ctx.moveTo(x,y)}
  else if(draw.current){ctx.lineWidth=5;ctx.strokeStyle='#123855';ctx.lineTo(x,y);ctx.stroke();ink.current=true}
 }
 return <div className="panel"><h2>{delivery?'Signature du destinataire':'Vérifiez puis signez'}</h2><p>{delivery?'Je confirme la réception des ouvrages indiqués sur ce bon.':'Je confirme avoir contrôlé ce véhicule et déclaré son état. Les observations correspondent à mon constat.'}</p>
 <canvas aria-label="Signature tactile" ref={ref} width="1000" height="360" onPointerDown={e=>trace(e,true)} onPointerMove={e=>trace(e,false)} onLostPointerCapture={()=>draw.current=false}/>
 <div className="line"><button onClick={()=>{ref.current.width=1000;ink.current=false}}>Effacer</button>
 <button className="primary" disabled={busy} onClick={()=>send(ink.current?ref.current.toDataURL():'')}>Signer et confirmer</button></div></div>
}
export default function FleetKiosk(){
 if (new URLSearchParams(window.location.search).get('installation') === '1') return <AutoInstall full/>;
 return <FleetKioskWorkspace/>;
}
function FleetKioskWorkspace(){
 const [step,go]=useState('home'),[cars,list]=useState([]),[page,paginate]=useState(0),[filter,show]=useState('')
 const [v,set]=useState(null),[kind,act]=useState(''),[people,users]=useState([]),[uid,user]=useState(0),[code,pin]=useState('')
 const [session,login]=useState(null),[form,edit]=useState({}),[error,warn]=useState(''),[busy,lock]=useState(false),[done,message]=useState('')
 const change=part=>edit(f=>({...f,...part}))
 async function run(fn){
  if(busy)return
  lock(true);warn('')
  try{await fn()}catch(e){warn(e.message)}finally{lock(false)}
 }
 useEffect(()=>{
  if(step!=='home')return
  let alive=true
  // A shared kiosk can stay open across deployments. Never interrupt a PIN,
  // photo transfer or signature. Only refresh an idle home screen.
  const entry=document.querySelector('script[type="module"][src]')?.getAttribute('src')
  async function checkVersion(){
   if(!entry || document.hidden || !alive)return
   try{
    const response=await fetch(location.pathname,{cache:'no-store',headers:{Accept:'text/html'}})
    if(!response.ok || response.redirected)return
    const html=await response.text()
    const next=html.match(/<script[^>]+src=["'](\/assets\/index-[\w-]+\.js)["']/)?.[1]
    if(alive && next && next!==entry && !document.hidden)location.reload()
   }catch{ /* Keep the last working shell if the network is unavailable. */ }
  }
  checkVersion()
  const versionTimer=setInterval(checkVersion,60000)
  document.addEventListener('visibilitychange',checkVersion)
  const refresh=()=>api('vehicles').then(rows=>{if(alive)list(rows)}).catch(()=>{if(alive)warn('Impossible de charger le parc.')})
  refresh();const t=setInterval(refresh,20000)
  return ()=>{alive=false;clearInterval(t);clearInterval(versionTimer);document.removeEventListener("visibilitychange",checkVersion)}
 },[step])
 function reset(msg=''){
  if(session&&!msg)api('cancel',{}, {'X-Fleet-Token':session.secret}).catch(()=>{})
  go('home');login(null);set(null);edit({});user(0);pin('');users([]);warn('');show('');paginate(0);message(msg)
 }
 useEffect(()=>{
  if(!session)return
  const timer=setTimeout(()=>reset(),Math.max(0,Date.parse(session.expires)-Date.now()))
  return ()=>clearTimeout(timer)
 },[session])
 useEffect(()=>{
  if(step!=='pin')return
  const timer=setTimeout(()=>reset(),60000)
  return ()=>clearTimeout(timer)
 },[step,uid,code])
 function choose(car,k){
  run(async()=>{
   const rows=await api('drivers?vehicle_id='+car.id+'&kind='+k)
   if(!rows.length)throw Error('Aucun conducteur autorisé pour cette opération. Contactez le Bureau.')
   users(rows);set(car);act(k);pin('');user(0);go('pin')
  })
 }
 function identify(){run(async()=>{
   const pass=code;pin('')
   const s=await api('login',{vehicle_id:v.id,kind,user_id:uid,pin:pass})
   login(s);set(s);edit({km:kind==='return'?'':s.km,fuel:kind==='return'?null:s.fuel,reason:s.reason,
     note:'',severe:false,checks:Array(5).fill(kind==='incident'?true:null),photos:{}})
   go(s.stops?.length?'stops':kind==='incident'?'issue':'check')
 })}
 async function reloadPhotos(){
  const data=await api('photo-session',null,{'X-Photo-Token':session.token})
  change({photos:data.photos})
  return data.photos
 }
 const anomaly=kind==='incident'||form.checks?.includes(false)||form.severe
 const bad=anomaly||Boolean(form.photos?.dommage)
 const extra=form.photos?.dommage?'Dommage signalé':form.photos?.complement?'Photo complémentaire':''
 function review(){run(async()=>{
  if(kind==='start'&&form.reason==='Livraison'&&session.routes?.length&&!form.route_id)throw Error('Choisissez votre tournée MMG.')
  if(kind==='start'&&!form.reason)throw Error('Choisissez le motif du déplacement.')
  if(form.km===''||!Number.isInteger(+form.km)||+form.km<v.km||form.fuel===null)throw Error('Vérifiez le compteur et le carburant.')
  if(form.checks.includes(null))throw Error('Contrôlez les cinq points.')
  const shots=await reloadPhotos()
  if(shots.dommage!==form.photos.dommage || shots.complement!==form.photos.complement)throw Error('Photo facultative modifiée. Vérifiez le choix avant de signer.')
  if(bad&&!form.note.trim())throw Error('Précisez le dommage ou le problème.')
  if(kind!=='incident'&&!(kind==='start'&&form.severe)&&!['avant','arriere','gauche','droite','compteur'].every(key=>shots[key]))throw Error('Les cinq photos sont nécessaires.')
  go('sign')
 })}
 function confirm(signature){run(async()=>{
  if(!signature)throw Error('Veuillez signer avant de valider.')
  const result=await api('confirm',{...form,stop:undefined,confirm_departure:kind==="start"&&!form.severe,km:+form.km,signature},{'X-Fleet-Token':session.secret})
  reset(v.plate+' · '+({start:'Départ enregistré',return:'Retour enregistré',incident:'Signalement enregistré'})[result.kind]+' · '+states[result.status][0])
 })}
 const visible=cars.filter(c=>!filter||filter==='incident'||c.status===(filter==='start'?'available':'out'))
 const qty=Object.keys(form.photos||{}).length
 const photoButton=<button className="primary" onClick={()=>go('photos')}><Camera/>{qty?qty+' photo(s)':'Prendre des photos'}</button>
 const notes=<><label>Observations<textarea maxLength={800} value={form.note||''} onChange={e=>change({note:e.target.value})} placeholder="Zone, dommage ou problème constaté"/></label>
 <button className={form.severe?'danger':''} onClick={()=>change({severe:!form.severe})}>{form.severe?'✓ ':''}Immobilisation nécessaire ou doute</button></>
 return <main className="park">
 <header><img src={logo} alt="MMG"/><b>Parc Auto</b><AutoInstall/><span>{session?.driver}</span><button disabled={busy} onClick={()=>reset()}><Home/> Accueil</button></header>
 {error&&<button className="danger" role="alert" onClick={()=>warn('')}>{error} ×</button>}
 {step==='home'?<>
 {done&&<button className="available" onClick={()=>message('')}>{done} ×</button>}
 <div className="line"><h1>{names[filter]||'Quel véhicule souhaitez-vous utiliser ?'}</h1>
 {filter?<button onClick={()=>{show('');paginate(0)}}>Tous les véhicules</button>:<p>Véhicules disponibles · {cars.filter(c=>c.status==='available').length} sur {cars.length}</p>}
 {visible.length>8&&<button onClick={()=>paginate((page+1)%Math.ceil(visible.length/8))}>Page {page+1} / {Math.ceil(visible.length/8)} →</button>}</div>
 {!visible.length&&<p>Aucun véhicule à afficher. Vérifiez le parc avec le Bureau.</p>}
 <div className="vehicles">{visible.slice(page*8,page*8+8).map((car,i)=>{
  const [label,Icon]=states[car.status]
  return <button key={car.id} disabled={busy} className="vehicle" onClick={()=>choose(car,filter||(car.status==='available'?'start':car.status==='out'?'return':'incident'))}>
   <div className="line"><strong className={car.status}><Icon/>{label}</strong><small>N° {car.id}</small></div>
   <div dangerouslySetInnerHTML={{__html:van((car.id-1)%8)}}/><h2>{car.name}</h2><div className="line"><b>{car.plate}</b><small>{number(car.km)} km</small></div>
  </button>
 })}</div>
 <div className="actions">{Object.keys(names).map((k,i)=><button key={k} className={['primary','navy','danger'][i]} onClick={()=>{show(k);paginate(0);message('');warn('')}}>{[<KeyRound/>,<Undo2/>,<AlertTriangle/>][i]} {k==='return'?'Mes livraisons et retour':names[k]}</button>)}</div>
 </>:<>
 <div className="line"><h1>{step==='stops'?'Mes livraisons':step==='pin'?'Qui utilise le véhicule ?':step==='photos'?'Prendre des photos':step==='sign'?'Signature du constat':kind==='return'?'État des lieux au retour':kind==='incident'?names.incident:'État des lieux au départ'}</h1><b>{v.name} · {v.plate}</b></div>
 {step==='pin'&&<div className="duo"><div className="panel"><h2>1. Choisissez votre nom</h2>{people.map(u=><button key={u.id} onClick={()=>{user(u.id);pin('')}} className={uid===u.id?'selected':''}>{u.name}</button>)}</div>
 <div className="panel"><h2>2. Saisissez votre PIN</h2><center>{'● '.repeat(code.length)+'○ '.repeat(4-code.length)}</center>
 <div className="keys">{[1,2,3,4,5,6,7,8,9,-1,0,10].map(n=><button key={n} className={n===10?'primary':''} disabled={!uid||busy||(n===10&&code.length!==4)} onClick={()=>n===10?identify():pin(n<0?code.slice(0,-1):(code+n).slice(0,4))}>{n===10?'Valider':n===-1?<Delete/>:n}</button>)}</div></div></div>}
 {step==='stops'&&<div className="duo">
  <div className="panel"><h2>Bons à remettre · {session.stops.length}</h2>
  {session.stops.map(stop=><button key={stop.id} className={form.stop?.id===stop.id?'selected':''} onClick={()=>change({stop})}>{stop.reference} · {stop.address}</button>)}
  <button className="navy" onClick={()=>go('check')}>Passer à l’état des lieux de retour</button>
  </div>
  {form.stop?<div key={form.stop.id}><h2>{form.stop.reference}</h2>
  {form.stop.lines.map(l=><p key={l.reference}>{l.reference} × {l.quantity}</p>)}
  <Signature delivery busy={busy} send={signature=>run(async()=>{
      if(!signature)throw Error('Signature du destinataire requise.')
      await api('stops/'+form.stop.id,{signature},{'X-Fleet-Token':session.secret})
      const stops=session.stops.filter(s=>s.id!==form.stop.id)
      login({...session,stops});change({stop:null});message('Réception enregistrée')
  })}/></div>:<p>{session.stops.length?'Choisissez le bon à faire signer.':'Tous les bons ont été signés.'}</p>}</div>}
 {step==='photos'&&<FleetPhotos session={session} onClose={()=>run(async()=>{go(kind==='incident'?'issue':'check');await reloadPhotos()})}/>}
 {(step==='check'||step==='issue')&&<>
 <div className="duo"><div className="panel">
 {kind==='incident'?<><h2>Où se trouve le dommage ?</h2><div dangerouslySetInnerHTML={{__html:van((v.id-1)%8)}}/><div className="keys">{['Avant','Côté','Arrière','Toit','Cabine','Autre'].map(t=><button key={t} onClick={()=>change({note:t+' · '+form.note})}>{t}</button>)}</div></>:<>
 {kind==='start' && form.reason==='Livraison' && !!session?.routes?.length && <label>Tournée MMG du jour<select value={form.route_id||''} onChange={e=>change({route_id:Number(e.target.value)||null})}><option value="">Choisir la tournée</option>{session.routes.map(r=><option key={r.id} value={r.id}>{r.reference} · {r.label}</option>)}</select></label>}
 {kind==='start'?<label>Motif du déplacement<select value={form.reason} onChange={e=>change({reason:e.target.value,route_id:null})}><option value="">Choisir un motif</option>{motives.map(m=><option key={m}>{m}</option>)}</select></label>:<p>{form.reason} · Départ {number(v.km)} km · {v.fuel} %</p>}
 <label>Compteur en km<input type="number" inputMode="numeric" min={v.km} value={form.km} onChange={e=>change({km:e.target.value})}/></label>
 <small>{kind==='return'&&form.km>=v.km?'Distance parcourue · '+number(form.km-v.km)+' km':'Dernier relevé · '+number(v.km)+' km'}</small>
 <b>Niveau de carburant</b>
 <div className="line">{[0,25,50,65,75,100].map(n=><button className={form.fuel===n?'selected':''} key={n} onClick={()=>change({fuel:n})}>{n} %</button>)}</div>
 {v.prior&&<p>Déjà signalé · {v.prior}</p>}
 </>}
 {kind!=='incident'&&notes}</div>
 <div className="panel"><div className="line"><h2>{kind==='incident'?'Signalement':'Vérifiez les 5 points'}</h2>{photoButton}</div>
 {kind==='incident'?notes:checks.map((t,i)=><div className="line test" key={t}><b>{t}</b>{[true,false].map(ok=><button key={String(ok)} className={form.checks[i]===ok?ok?'available':'review':''} onClick={()=>change({checks:form.checks.map((x,j)=>j===i?ok:x)})}>{ok?'Conforme':'Anomalie'}</button>)}</div>)}
 <p>{extra&&<strong className={form.photos.dommage?'incident':'selected'}>{extra}</strong>}{kind==='start'&&form.severe?'Immobilisation demandée · Départ suspendu.':form.severe?'Immobilisation demandée au Bureau.':bad?'Décrivez le problème. Le Bureau sera averti sans blocage automatique.':qty>=5&&!form.photos.dommage?'Vérifiez les cinq vues avant la signature.':'Prenez les cinq photos avant la signature.'}</p>
 <button className="primary" disabled={busy} onClick={review}>Relire et signer →</button></div></div></>}
 {step==='sign'&&<div className="duo"><div className="panel"><h2>{form.severe&&kind==='start'?'Incident · Départ suspendu':kind==='start'?'Décharge de prise en charge':kind==='return'?'Décharge de restitution':'Signalement'}</h2>
 <p>{new Date().toLocaleString('fr-FR')} · {form.reason} {session.routes?.find(r=>r.id===form.route_id)?.reference}</p><b>{number(form.km)} km · {form.fuel} % · {qty} photo(s) {extra&&'· '+extra}</b>
 {kind!=='incident'&&checks.map((t,i)=><div key={t} className="line">{t}<b>{form.checks[i]?'Conforme':'Anomalie'}</b></div>)}
 <p>{form.note}</p>{bad&&!form.severe&&kind==='start'&&<b>Vous confirmez le départ avec signalement au Bureau.</b>}{form.severe&&<b>Immobilisation demandée</b>}<button onClick={()=>{warn('');go(kind==='incident'?'issue':'check')}}>Modifier le contrôle</button></div>
 <Signature send={confirm} busy={busy}/></div>}
 </>}</main>
}
