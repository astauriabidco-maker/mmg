import React, { useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { canAssignTogether, relayOwner, relayStatus, stationLabel } from '../utils/workshopRelay';
import { isBlocked } from '../utils/workshopSignals';

function suggestedTask(tasks, operators) {
    return tasks.find(task => isBlocked(task.status)) ||
        tasks.find(task => canAssignTogether(task) && task.available_quantity > 0) ||
        tasks.find(task => canAssignTogether(task) && operators.some(operator => operator.stations?.includes(task.station))) ||
        tasks.find(relayOwner) ||
        tasks.find(canAssignTogether) ||
        tasks[0];
}

export default function WorkshopChiefTaskPicker({ positions, firstPositionId, operators, renderTask, renderPosition }) {
    const initialPosition = positions.find(item => item.id === firstPositionId) || positions[0];
    const [positionId, setPositionId] = useState(initialPosition?.id);
    const [taskId, setTaskId] = useState(() => suggestedTask(initialPosition?.operations || [], operators)?.id);
    const taskHeading = useRef(null);
    const [visitedTasks, setVisitedTasks] = useState([]);
    const [visitedPositions, setVisitedPositions] = useState([]);
    const position = positions.find(item => item.id === positionId) || positions[0];
    const operations = position?.operations || [];
    const currentTask = operations.find(task => task.id === taskId) || suggestedTask(operations, operators);
    function rememberCurrent() {
        if (currentTask) setVisitedTasks(ids => ids.includes(currentTask.id) ? ids : [...ids, currentTask.id]);
    }
    function choosePosition(event) {
        rememberCurrent();
        const nextPosition = positions.find(item => String(item.id) === event.target.value);
        setPositionId(nextPosition?.id);
        setTaskId(suggestedTask(nextPosition?.operations || [], operators)?.id);
    }
    function chooseTask(id) {
        rememberCurrent();
        setTaskId(id);
        window.requestAnimationFrame(() => taskHeading.current?.focus());
    }
    function ownerLabel(task) {
        const owner = relayOwner(task);
        const operator = operators.find(item => item.username === owner);
        return operator?.full_name || operator?.display_name || owner || 'Sans opérateur';
    }
    if (!position) return <p>Aucune position dans ce dossier pour cet atelier.</p>;
    const openTasks = positions.flatMap(item => (item.operations || [])
        .filter(task => task.id === currentTask?.id || visitedTasks.includes(task.id))
        .map(task => ({task, position:item})));
    const technicalPositions = positions.filter(item => item.id === position.id || visitedPositions.includes(item.id));
    return <div className="mmg-chief-task-picker">
        <label className="mmg-chief-task-position">
            <span>Position à répartir</span>
            <select value={position.id} onChange={choosePosition}>
                {positions.map(item => <option key={item.id} value={item.id}>{item.reference}</option>)}
            </select>
        </label>
        <div className="mmg-chief-task-columns">
            <section aria-label="Tâches de la position" className="mmg-chief-task-queue">
                <h4>Choisir une tâche</h4>
                {operations.length === 0 && <p>Aucune tâche prévue pour cette position.</p>}
                <ul>{operations.map(task => <li key={task.id}>
                    <button type="button" className="mmg-chief-task-choice"
                        aria-label={`Choisir ${stationLabel(task)}`} aria-pressed={task.id === currentTask?.id}
                        data-blocked={isBlocked(task.status) || undefined} onClick={() => chooseTask(task.id)}>
                        <span><strong>{stationLabel(task)}</strong><small>{relayStatus(task)} · {ownerLabel(task)}</small></span>
                        <ArrowRight size={17} aria-hidden="true" />
                    </button>
                </li>)}</ul>
            </section>
            <div className="mmg-chief-task-panes">
                {openTasks.map(({task, position: context}) =>
                    <section key={task.id} aria-label={`Tâche ${stationLabel(task)}`} hidden={task.id !== currentTask?.id}
                        className="mmg-chief-task-editor">
                        <h4 tabIndex={-1} ref={task.id === currentTask?.id ? taskHeading : null}>{stationLabel(task)}</h4>
                        <p>{context.reference} · {ownerLabel(task)}</p>
                        {renderTask(task)}
                    </section>
                )}
            </div>
        </div>
        {technicalPositions.map(item => <details key={item.id} className="mmg-chief-secondary" hidden={item.id !== position.id}
            onToggle={event => {
                if (event.target === event.currentTarget && event.currentTarget.open) {
                    setVisitedPositions(ids => ids.includes(item.id) ? ids : [...ids, item.id]);
                }
            }}>
            <summary>Fiche technique et options de la position</summary>
            {visitedPositions.includes(item.id) && renderPosition(item)}
        </details>)}
    </div>;
}
