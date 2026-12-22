import React, { useEffect, useState, memo } from 'react'
import { BarcodeFormat, QRCodeWriter } from '@zxing/library'
import logo from '../assets/mmg-make-metal.webp'

const labels = { avant: 'Avant', arriere: 'Arrière', gauche: 'Côté gauche', droite: 'Côté droit', compteur: 'Compteur', extra: 'Photo facultative' }
const slots = Object.keys(labels)
const required = slots.slice(0, 5)
const missing = photos => required.find(key => !photos?.[key])
const card = { background: 'white', color: '#113967', padding: 'clamp(14px,3vw,26px)', maxWidth: 660, margin: 'auto', textAlign: 'center', borderRadius: 18, boxShadow: '0 6px 26px #12386015', lineHeight: 1.4 }
const button = { background: '#075db3', color: 'white', border: 0, borderRadius: 10, padding: '13px 18px', margin: 4, fontSize: 17, fontWeight: 600, cursor: 'pointer' }
const secondary = { ...button, background: '#eaf3ff', color: '#103d73' }

async function api(token, body, id) {
  if (!token) throw Error('Scannez le QR code de la borne.')
  const response = await fetch('/api/fleet/' + (id ? 'photos/' + encodeURIComponent(id) : 'photo-session'), {
    cache: 'no-store',
    headers: { 'X-Photo-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
  }).catch(() => { throw Error('Connexion interrompue. Réessayez.') })
  if (!response.ok) throw Error([401,403,404,410].includes(response.status)
    ? 'Session indisponible. Scannez le nouveau QR code de la borne.'
    : 'Échec du transfert. Réessayez.')
  return id ? response.blob() : response.json()
}

function Thumb({ token, id, label }) {
  const [src, set] = useState()
  const [failed, fail] = useState(false)
  useEffect(() => {
    let live = true, url, timer, attempts = 0
    async function fetchPreview() {
      try {
        const blob = await api(token, null, id)
        if (!live) return
        const thumb = new Image()
        url = URL.createObjectURL(blob)
        thumb.src = url
        await thumb.decode()
        if (live) { fail(false); set(url) }
      } catch {
        if (url) URL.revokeObjectURL(url)
        if (!live) return
        fail(true)
        if (++attempts < 5) timer = setTimeout(fetchPreview, 1000 * attempts)
      }
    }
    fetchPreview()
    return () => { live = false; clearTimeout(timer); if (url) URL.revokeObjectURL(url) }
  }, [token, id])
  return src ? <img src={src} alt={label} style={{width:'100%',height:66,objectFit:'cover',borderRadius:6}} />
    : <small>{failed ? 'Aperçu indisponible' : 'Chargement…'}</small>
}

function Summary({ photos }) {
  const count = required.filter(key => photos?.[key]).length
  const extra = Boolean(photos?.complement || photos?.dommage)
  return <>
    <div role="status" style={{color:'#075379',fontWeight:700}}>
      {count} / 5 vues obligatoires{extra && ' · +1 facultative'}
    </div>
    <progress aria-label="Vues obligatoires reçues" value={count} max={5} style={{width:'100%',accentColor:'#008266'}} />
  </>
}

function Header({ plate, name, photos }) {
  return <>
    <img src={logo} alt="MMG" style={{ width: 106, margin: '0 auto', display: 'block' }} />
    <h2 style={{ margin: '10px 0 0' }}>{plate}</h2>
    <div>{name}</div>
    <Summary photos={photos} />
  </>
}

function Photos({ token, photos, choose }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 6, margin: '16px 0' }}>
    {slots.map(slot => {
      const key = slot === "extra" ? (photos?.dommage ? "dommage" : photos?.complement ? "complement" : slot) : slot
      const label = key === 'complement' ? 'Photo complémentaire' : key === 'dommage' ? 'Dommage signalé' : labels[key]
      const warning = key === 'dommage'
      return <button type="button" key={key} disabled={!choose} onClick={() => choose(slot)}
      style={{ border: 0, borderRadius: 10, padding: 6, background: warning ? '#ffebeb' : '#edf5ff', color: warning ? '#982029' : '#123b68', minHeight: 52, fontSize: 14, overflowWrap: 'anywhere' }}>
      {photos?.[key] && <Thumb key={photos[key]} token={token} id={photos[key]} label={label} />}
      <div>{photos?.[key] && '✓ '}{label}</div>
      {key === 'dommage' && <small style={{color:'#a6232c'}}>À préciser sur la borne</small>}
    </button>})}
  </div>
}

const QR = memo(function QR({ token }) {
  const matrix = new QRCodeWriter().encode(location.origin + '/parc-photo#' + encodeURIComponent(token), BarcodeFormat.QR_CODE, 0, 0, new Map())
  const n = matrix.getWidth()
  let d = ''
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (matrix.get(x,y)) d += 'M' + x + ' ' + y + 'h1v1h-1z'
  }
  return <svg aria-label="QR code de prise de photos" width="260" style={{ display: 'block', margin: 'auto', maxWidth: '100%', background: 'white' }} viewBox={'0 0 ' + n + ' ' + n} shapeRendering="crispEdges"><path fill="black" d={d} /></svg>
})

export function FleetPhotos({ session, onClose }) {
  const { token, plate, name } = session
  const [data, set] = useState()
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true, timer
    set(null)
    async function poll() {
      try {
        const result = await api(token)
        if (live) { set(result); warn('') }
      } catch (e) { if (live) warn(e.message) }
      if (live) timer = setTimeout(poll, 3000)
    }
    poll()
    return () => { live = false; clearTimeout(timer) }
  }, [token])
  return <div className="duo capture">
    <section className="panel">
      <h2>Scannez avec votre téléphone</h2>
      <p>Ouvrez l’appareil photo et visez ce code.</p>
      <QR token={token} />
      <small>Code individuel valable jusqu’à {new Date(session.expires).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'})}</small>
    </section>
    <section className="panel">
      <h2>Photos reçues</h2>
      <Summary photos={data?.photos} />
      {error && <p role="alert">{error}</p>}
      <Photos token={token} photos={data?.photos} />
      <p>Pour refaire une vue, touchez-la sur le téléphone.</p>
      <button className="primary" onClick={onClose}>Retour à la fiche</button>
    </section>
  </div>
}

async function compress(file) {
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    for (const limit of [1440, 1080, 800]) {
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      for (const quality of [.84, .72, .6, .48]) {
        const image = canvas.toDataURL('image/jpeg', quality)
        if (image.startsWith('data:image/jpeg;base64,') && image.length <= 600000) return image
      }
    }
    throw Error()
  } finally { bitmap.close() }
}

export function FleetPhone() {
  const token = new URLSearchParams('t=' + location.hash.slice(1)).get('t')
  const [data, set] = useState()
  const [slot, select] = useState()
  const [image, preview] = useState()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  async function load(body) {
    lock(true); warn('')
    try {
      const result = await api(token, body)
      set(result); select(missing(result.photos)); preview(null)
    } catch (e) { warn(e.message) } finally { lock(false) }
  }
  useEffect(() => { load() }, [token])
  async function take(e) {
    const file = e.target.files[0]
    if (!file) return
    e.target.value = ''
    lock(true); warn('')
    try { preview(await compress(file)) }
    catch { warn('Photo illisible ou trop volumineuse. Reprenez la photo.') }
    finally { lock(false) }
  }
  return <main style={{ background: '#eff6ff', minHeight: '100dvh', padding: 10 }}>
    <section style={card}>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Traitement en cours…</p>}
      {!data && !busy && <button style={button} onClick={() => load()}>Réessayer</button>}
      {data && <>
        <Header {...data} />
        {slot ? <>
          <h3>{slot !== 'extra' && (slots.indexOf(slot) + 1) + '/5 · '}{labels[slot]}</h3>
          <p>{slot === 'compteur' ? 'Cadrez le kilométrage total et vérifiez sa lisibilité.' :
            slot === 'extra' ? 'Une seule photo facultative. Une nouvelle photo remplace la précédente.' :
            'Cadrez le véhicule en entier, sans couper les roues ni le toit.'}</p>
          {image && <img src={image} alt={labels[slot]} style={{ display: 'block', margin: 'auto', maxWidth: '100%', maxHeight: slot === "extra" ? "21dvh" : "34dvh" }} />}
          <input id="fleet-camera" hidden type="file" accept="image/*" capture="environment" disabled={busy} onChange={take} />
          <button style={image ? secondary : button} disabled={busy} onClick={() => document.getElementById('fleet-camera').click()}>
            {image ? 'Refaire' : 'Prendre la photo'}
          </button>
          {image && (slot === 'extra' ? <div>
            <p>Que montre cette photo ?</p>
            <button style={button} disabled={busy} onClick={() => load({ slot:'complement', image })}>Photo complémentaire</button>
            <button style={{...button, background:'#aa252c'}} disabled={busy} onClick={() => load({ slot:'dommage', image })}>Signaler un dommage</button>
            <p>Décrivez le dommage sur la borne. Le signalement seul ne bloque pas le départ.</p>
          </div> : <button style={button} disabled={busy} onClick={() => load({ slot, image })}>Valider</button>)}
          {(image || slot !== missing(data.photos)) && <button style={secondary} disabled={busy} onClick={() => { preview(null); select(missing(data.photos)); warn('') }}>Annuler</button>}
        </> : <p>Les cinq vues sont enregistrées. {data.photos.dommage ? 'Dommage signalé. Décrivez-le sur la borne.' : data.photos.complement ? 'Photo complémentaire reçue. Revenez à la borne.' : 'Ajoutez une photo facultative ou revenez à la borne.'}</p>}
        {!image && <Photos token={token} photos={data.photos} choose={busy ? null : select} />}
      </>}
    </section>
  </main>
}
