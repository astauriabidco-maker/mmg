import React, { useState, useEffect } from 'react';
import { Plus, Trash2, ArrowUp, ArrowDown, Save, RefreshCw, Edit2, X } from 'lucide-react';
import api from '../services/api';
import Alert from './ui/Alert';

function stationWorkshop(station) {
    return station.material === 'AUTRES' && ['AUTRES_PLIAGE', 'PLIAGE_COUPE'].includes(station.code)
        ? 'PLIAGE' : station.material;
}

export default function StationManager() {
    const obsolete = ['ALU_CONTROLE','ALU_EMBALLAGE','PVC_SOUDURE','PVC_VITRAGE','PVC_CONTROLE','PVC_EMBALLAGE'];
    const [retiring,setRetiring] = useState(false);
    const [notice,setNotice] = useState('');
    async function retire() {
        if (!window.confirm("Archiver ces six anciens postes ALU et PVC ? Les opérations existantes et leurs affectations restent inchangées.")) return;
        setRetiring(true);
        try {
            await api.post('/v2/config/stations/retire-defaults',obsolete);
            setNotice('Six postes archivés. Historique conservé.');
            await fetchStations();
        } catch(e) {setNotice(String(e.response?.data?.detail || 'Archivage impossible. Actualisez la gamme.'));}
        finally {setRetiring(false);}
    }
    const [coverage, setCoverage] = useState(null);
    const [coverageError, setCoverageError] = useState('');
    async function checkCoverage() {
        setCoverageError('');
        setCoverage(null);
        try {
            const response = await api.get('/v2/config/stations/coverage');
            setCoverage(response.data);
        } catch (e) {
            setCoverageError(e.response?.status === 403 ? 'Accès administrateur requis.' : 'Vérification indisponible.');
        }
    }
    async function updateStations(code, person) {
        const description = person
            ? 'Ajouter à ' + person.username + ' dans ' + code.replaceAll('_',' ') + ' les postes suivants ? ' + person.missing.join(' · ')
            : 'Archiver « Préparation » et conserver « Préparation volet roulant » pour les nouvelles commandes ?';
        if (retiring || !window.confirm(description)) return;
        setRetiring(true);
        setNotice('');
        try {
            if (person) {
                await api.post('/v2/config/stations/complete/'+code+'/'+person.id,person.pending);
                setNotice('Rattachements complétés · '+person.username+' · '+code.replaceAll('_',' '));
            } else {
                await api.post('/v2/config/stations/retire-shutter-duplicate');
                setNotice('Préparation archivée · Préparation volet roulant conservée');
                await fetchStations();
            }
            await checkCoverage();
        } catch(e) {setNotice(String(e.response?.data?.detail || 'Modification impossible. Vérifiez les postes.'));}
        finally {setRetiring(false);}
    }
    const [stations, setStations] = useState([]);
    const [ranges, setRanges] = useState([]);
    const [loadError, setLoadError] = useState(false);
    const [loading, setLoading] = useState(true);
    const [newStation, setNewStation] = useState({ code: '', display_name: '', material: 'PVC' });
    const [editingStation, setEditingStation] = useState(null);

    const fetchStations = async () => {
        setLoading(true);
        setCoverage(null);
        setLoadError(false);
        try {
            const [stationResponse, rangesResponse] = await Promise.all([
                api.get('/v2/config/stations'),
                api.get('/v2/config/station-ranges'),
            ]);
            setStations(stationResponse.data);
            setRanges(rangesResponse.data);
        } catch {
            setLoadError(true);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchStations();
    }, []);

    const handleCreate = async () => {
        if (!newStation.code || !newStation.display_name) return alert("Remplissez tous les champs");
        try {
            const indexes = stations.filter(station => station.material === newStation.material).map(station => station.order_index);
            const order_index = Math.max(0, ...indexes) + 10;
            await api.post('/v2/config/stations', { ...newStation, order_index });
            setNewStation({ code: '', display_name: '', material: 'PVC' });
            fetchStations();
        } catch (err) {
            alert(err.response?.data?.detail || "Erreur de création");
        }
    };

    const handleUpdate = async () => {
        if (!editingStation.code || !editingStation.display_name) return alert("Remplissez tous les champs");
        try {
            await api.put(`/v2/config/stations/${editingStation.id}`, editingStation);
            setEditingStation(null);
            fetchStations();
        } catch (err) {
            alert(err.response?.data?.detail || "Erreur de mise à jour");
        }
    };

    const handleDelete = async (id) => {
        if (!window.confirm("Supprimer ce poste ?")) return;
        try {
            await api.delete(`/v2/config/stations/${id}`);
            fetchStations();
        } catch (err) {
            console.error(err);
        }
    };

    const handleMove = async (id, direction) => {
        const workshop = stationWorkshop(stations.find(station => station.id === id));
        const materialStations = stations.filter(station => stationWorkshop(station) === workshop);
        const index = materialStations.findIndex(s => s.id === id);

        if (direction === 'up' && index === 0) return;
        if (direction === 'down' && index === materialStations.length - 1) return;

        const otherIndex = direction === 'up' ? index - 1 : index + 1;
        const otherStation = materialStations[otherIndex];
        const currentStation = materialStations[index];

        const orderMap = {
            [currentStation.id]: otherStation.order_index,
            [otherStation.id]: currentStation.order_index
        };

        try {
            await api.post('/v2/config/stations/reorder', orderMap);
            fetchStations();
        } catch (err) {
            console.error(err);
        }
    };

    const renderMaterialGroup = ({ code, label }) => {
        const groupStations = stations.filter(station => stationWorkshop(station) === code);
        return (
            <section key={code} aria-label={'Gamme ' + label} className="min-w-0 rounded-2xl border border-slate-200 bg-slate-50/50 p-4 sm:p-6">
                <h3 className="text-xl font-bold text-slate-800 mb-6 flex items-center justify-between">
                    Gamme {label}
                    <span className="text-xs font-medium bg-blue-100 text-blue-600 px-2 py-1 rounded-full uppercase tracking-wider">
                        {groupStations.length} {groupStations.length === 1 ? 'poste' : 'postes'}
                    </span>
                </h3>
                {coverage?.[code] && <div className="mb-4 rounded-xl bg-white p-3">
                    {code==='VOLET_ROULANT' && ['VR__PREPARATION','VOLET_ROULANT_PREPARATION'].every(k=>groupStations.some(s=>s.code===k)) &&
                        <button type="button" className="block rounded-lg bg-[#066b9f] p-3 mb-2 text-white font-bold" disabled={retiring||loading} onClick={()=>updateStations(code)}>Archiver le doublon Préparation</button>}
                    <strong>Comptes actifs rattachés · {coverage[code].length}</strong>
                    {coverage[code].map(person => <p key={person.username} className="py-2 break-words">
                        <b>{person.username}{person.lead ? ' · Chef' : ''}</b><br/>
                        {person.missing.length ? 'Postes manquants · ' + person.missing.join(' · ') : 'Tous les postes'}
                    {person.missing.length>0 && <button type="button" className="block rounded-lg bg-[#066b9f] p-3 mt-2 text-white font-bold" disabled={retiring||loading} onClick={()=>updateStations(code,person)}>Compléter les postes de {person.username}</button>}
                    </p>)}
                </div>}
                <div className="space-y-3">
                    {!groupStations.length && <p className="text-sm text-slate-600">Aucun poste configuré</p>}
                    {groupStations.map((s, i, arr) => (
                        <div key={s.id} className="bg-white p-4 rounded-xl shadow-sm border border-slate-100 flex items-center justify-between group hover:border-blue-200 transition-all">
                            <div className="flex flex-col">
                                <span className="font-bold text-slate-700">{s.display_name}</span>
                                <span className="text-[10px] text-slate-400 font-mono tracking-wider">{s.code}</span>
                            </div>
                            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button onClick={() => handleMove(s.id, 'up')} disabled={i === 0} className="p-1.5 hover:bg-slate-100 rounded text-slate-400 hover:text-blue-500 disabled:opacity-20">
                                    <ArrowUp className="w-4 h-4" />
                                </button>
                                <button onClick={() => handleMove(s.id, 'down')} disabled={i === arr.length - 1} className="p-1.5 hover:bg-slate-100 rounded text-slate-400 hover:text-blue-500 disabled:opacity-20">
                                    <ArrowDown className="w-4 h-4" />
                                </button>
                                <button onClick={() => setEditingStation(s)} className="p-1.5 hover:bg-indigo-50 rounded text-slate-400 hover:text-indigo-600">
                                    <Edit2 className="w-4 h-4" />
                                </button>
                                <button onClick={() => handleDelete(s.id)} className="p-1.5 hover:bg-red-50 rounded text-slate-400 hover:text-red-500 ml-2">
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            </section>
        );
    };

    return (
        <div className="mt-12 animate-fade-in-up" style={{ animationDelay: '600ms' }}>
            <div className="flex items-center justify-between mb-8">
                <div>
                    <h2 className="text-2xl font-black text-slate-800 tracking-tight">Configuration des Postes</h2>
                    <p className="text-slate-400 text-sm mt-1">Personnalisez votre workflow de production par gamme.</p>
                </div>
                <button
                    onClick={fetchStations}
                    className="p-3 bg-white border border-slate-200 text-slate-400 hover:text-blue-500 hover:border-blue-200 rounded-xl transition-all shadow-sm"
                >
                    <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
                </button>
            </div>

            <button type="button" className="mb-4 rounded-xl bg-[#066b9f] p-3 font-bold text-white" onClick={checkCoverage} disabled={loading}>Vérifier les rattachements par atelier</button>
            {coverageError && <p role="alert">{coverageError}</p>}
            {notice && <p role="status">{notice}</p>}
            {!editingStation && [...obsolete,'ALU_CONTROLES_EMBALLAGES','PVC_SOUDURE_BAVURE','PVC_VITRAGE_CONTROLE','PVC_COLIS_ACCESSOIRES'].every(code=>stations.some(s=>s.code===code)) &&
            <section className="mb-4 rounded-xl border bg-white p-4">
                <h3 className="font-bold">Anciens postes réapparus après personnalisation</h3>
                <p>{stations.filter(s=>obsolete.includes(s.code)).map(s=>s.display_name).join(' · ')}</p>
                <button className="wr-trigger" style={{background:'#066b9f',color:'white',padding:12,borderRadius:8}} disabled={retiring||loading} onClick={retire}>Archiver les six anciens postes</button>
            </section>}
            {/* CREATE / EDIT FORM */}
            <div className={`bg-white p-6 rounded-2xl border ${editingStation ? 'border-indigo-200 bg-indigo-50/10' : 'border-slate-100'} shadow-sm mb-10`}>
                <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-4 flex items-center gap-2">
                    {editingStation ? <Edit2 className="w-3 h-3 text-indigo-500" /> : <Plus className="w-3 h-3 text-blue-500" />}
                    {editingStation ? `Modifier le poste: ${editingStation.display_name}` : 'Nouveau Poste'}
                </h3>
                <div className="flex flex-wrap gap-4 items-end">
                    <div className="flex-1 min-w-[150px]">
                        <label className="block text-[10px] uppercase font-bold text-slate-400 mb-2">Code Technique</label>
                        <input
                            type="text"
                            placeholder="ex: PVC_FINITION"
                            className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-xl focus:ring-2 ring-blue-500/20 outline-none font-mono text-sm"
                            value={editingStation ? editingStation.code : newStation.code}
                            onChange={e => editingStation ? setEditingStation({ ...editingStation, code: e.target.value }) : setNewStation({ ...newStation, code: e.target.value })}
                        />
                    </div>
                    <div className="flex-1 min-w-[200px]">
                        <label className="block text-[10px] uppercase font-bold text-slate-400 mb-2">Nom Affiché</label>
                        <input
                            type="text"
                            placeholder="ex: Finition & Nettoyage"
                            className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-xl focus:ring-2 ring-blue-500/20 outline-none"
                            value={editingStation ? editingStation.display_name : newStation.display_name}
                            onChange={e => editingStation ? setEditingStation({ ...editingStation, display_name: e.target.value }) : setNewStation({ ...newStation, display_name: e.target.value })}
                        />
                    </div>
                    {!editingStation && (
                        <div className="w-full sm:w-44">
                            <label htmlFor="station-range" className="block text-[10px] uppercase font-bold text-slate-400 mb-2">Gamme</label>
                            <select
                                id="station-range"
                                disabled={!ranges.length}
                                className="w-full px-4 py-2.5 bg-white border border-slate-200 rounded-xl focus:ring-2 ring-blue-500/20 outline-none font-bold text-slate-700"
                                value={newStation.material}
                                onChange={e => setNewStation({ ...newStation, material: e.target.value })}
                            >
                                {ranges.map(range => <option key={range.code} value={range.code}>{range.label}</option>)}
                            </select>
                        </div>
                    )}
                    <div className="flex gap-2">
                        <button
                            onClick={editingStation ? handleUpdate : handleCreate}
                            disabled={!ranges.length}
                            className={`px-6 py-2.5 ${editingStation ? 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-500/20' : 'bg-blue-600 hover:bg-blue-500 shadow-blue-500/20'} text-white font-bold rounded-xl transition-all shadow-lg active:scale-95 flex items-center gap-2`}
                        >
                            {editingStation ? <Save className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                            {editingStation ? 'Sauvegarder' : 'Ajouter'}
                        </button>
                        {editingStation && (
                            <button
                                onClick={() => setEditingStation(null)}
                                className="p-2.5 bg-slate-100 text-slate-500 hover:bg-slate-200 rounded-xl transition-all"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* STATION LISTS */}
            {loadError && <Alert tone="error" description="Les gammes et les postes n’ont pas pu être chargés." />}
            <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
                {ranges.map(renderMaterialGroup)}
                {stations.some(station => stationWorkshop(station) === 'PLIAGE') && renderMaterialGroup({ code: 'PLIAGE', label: 'PLIAGE' })}
            </div>
        </div>
    );
}
