import React, { useState } from 'react';
import { AlertOctagon, Check, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Layers, PlayCircle, UserPlus } from 'lucide-react';
import { coordinationPriority, orderGuidance, workshopLabel } from '../utils/workshopCoordination';
import { orderSignals, workshopDay } from '../utils/workshopSignals';
import WorkshopOrderThumbnail from './WorkshopOrderThumbnail';

const icons = { assign: UserPlus, running: PlayCircle, blocked: AlertOctagon, history: CheckCircle2, ALL: ClipboardList };

export function WorkFilters({ options, value, onChange }) {
    return <div className="ws-filters" role="group" aria-label="Travail à traiter">
        {options.map(([id, label, count]) => {
            const Icon = icons[id] || Layers;
            return <button type="button" key={id} data-state={id} aria-pressed={value === id}
                onClick={() => onChange(value === id ? 'ALL' : id)}>
                <Icon aria-hidden size={22} /><b>{count}</b>{label}
            </button>;
        })}
    </div>;
}

export function People({ people, value, onChange, disabled }) {
    return <div role="group" aria-label="Choisir un opérateur" className="ws-people">
        {people.map(person => {
            const label = person.full_name || person.label || person.username;
            const selected = person.username === value;
            return <button type="button" key={person.username} disabled={disabled} aria-pressed={selected}
                title={person.username} onClick={() => onChange(person)}>
                <span aria-hidden>{label.charAt(0).toUpperCase()}</span>
                <span>{label}{people.some(p => p.username !== person.username && (p.full_name || p.label || p.username) === label)
                    && <small> · {person.username}</small>}</span>
                {selected && <Check size={18} aria-hidden />}
            </button>;
        })}
    </div>;
}

// Keep a selection stable when polling reorders rows. Changing page selects its first item.
export function WorkList({ items, renderRow, renderDetail, size = 5, disabled, beforeChange, empty }) {
    const [id, setId] = useState(items[0]?.id);
    React.useEffect(() => {
        if (items.length && !items.some(item => item.id === id)) setId(items[0].id);
    }, [items, id]);
    const detail = React.useRef(null);
    const index = Math.max(0, items.findIndex(item => item.id === id));
    const page = Math.floor(index / size);
    const pages = Math.ceil(items.length / size);
    const selected = items[index];
    function pick(item) {
        if (disabled || (item.id !== selected.id && beforeChange && !beforeChange())) return;
        setId(item.id);
        if (window.matchMedia('(max-width: 900px)').matches) {
            requestAnimationFrame(() => detail.current?.scrollIntoView({block:'start'}));
        }
    }
    if (!selected) return empty || null;
    return <div className="ws-board">
        <div className="ws-stack">
            {items.slice(page * size, (page + 1) * size).map(item =>
                renderRow(item, selected.id === item.id, () => pick(item)))}
            {pages > 1 && <div className="ws-pager">
                <button type="button" disabled={disabled || page === 0} onClick={() => pick(items[(page - 1) * size])}><ChevronLeft aria-hidden />Précédent</button>
                <span aria-live="polite">{page + 1} / {pages}</span>
                <button type="button" disabled={disabled || page + 1 === pages} onClick={() => pick(items[(page + 1) * size])}>Suivant<ChevronRight aria-hidden /></button>
            </div>}
        </div>
        <div ref={detail} className="ws-detail" key={selected.id}>{renderDetail(selected)}</div>
    </div>;
}

function PositionList({ order, open, disabled }) {
    const [start, setStart] = useState(0);
    const positions = order.positions || [];
    const offset = start >= positions.length ? 0 : start;
    if (!positions.length) return null;
    return <div className="ws-positions">
        <div className="ws-line"><h4>Positions ({positions.length})</h4>
            {positions.length > 6 && <div className="ws-pager">
                <button type="button" disabled={!offset} aria-label="Positions précédentes" onClick={() => setStart(offset - 6)}><ChevronLeft /></button>
                {offset + 1}–{Math.min(offset + 6, positions.length)}
                <button type="button" disabled={offset + 6 >= positions.length} aria-label="Positions suivantes" onClick={() => setStart(offset + 6)}><ChevronRight /></button>
            </div>}
        </div>
        <div>{positions.slice(offset, offset + 6).map(position => {
            const tasks = position.operations || [];
            const hold = position.technical_hold || tasks.find(task => task.technical_hold)?.technical_hold;
            const summary = orderGuidance({ ...order, positions: [position] }).summary;
            return <button key={position.id} type="button" data-state={hold || summary.blocked ? 'blocked' : undefined}
                disabled={disabled || order.status === 'DRAFT'} onClick={() => open(order, position.id)}>
                <strong>{position.reference} · {position.quantity} p.</strong>
                <span>{hold ? 'Validation Bureau requise' : summary.blocked ? 'Blocage' :
                    summary.unassigned ? summary.unassigned + ' à affecter' : summary.open ? 'Affectée' : tasks.length ? 'Terminée' : 'Sans poste'}</span>
                <ChevronRight size={17} aria-hidden />
            </button>;
        })}</div>
    </div>;
}

export function OrderList({ orders, open, renderOrder, loading, canAssign }) {
    const day = workshopDay();
    return <WorkList items={orders} size={4} renderRow={(order, active, pick) => {
        const { summary, kind, label, action } = orderGuidance(order);
        const alerts = orderSignals(order, day).filter(s => ['priority','today','tomorrow','late','risk','blocked','overrun'].includes(s.key));
        const tone = alerts.some(s => s.tone === 'critical') || summary.blocked ? 'blocked' : alerts.length ? 'warning' : kind;
        const positions = order.positions || [];
        const date = order.due_date?.slice(0,10).split('-').reverse().join('/');
        return <article className="ws-order" key={order.id} data-state={tone} data-picked={active}
            aria-label={'Dossier reçu ' + order.reference}>
            <button type="button" className="ws-pick" aria-pressed={active} onClick={pick}>
                {positions.some(p => p.visual_url)
                    ? <WorkshopOrderThumbnail position={positions.find(p => p.visual_url)} />
                    : <span className="ws-icon"><Layers aria-hidden /></span>}
                <span><strong>{workshopLabel(order)}</strong>
                    <small>{summary.positions} pos. · {summary.quantity} p. · {coordinationPriority(order.priority)}{date && ' · ' + date}</small>
                    <span className="ws-tag">{label}</span>
                </span>
            </button>
            <button className="ws-open" type="button" disabled={loading || order.status === 'DRAFT'} onClick={() => open(order)}>
                {canAssign ? kind === 'assign' ? 'Affecter les tâches' : action : 'Consulter la répartition'}
            </button>
        </article>;
    }} renderDetail={order => <>
        {renderOrder(order, true)}
        <PositionList order={order} open={open} disabled={loading} />
    </>} />;
}
