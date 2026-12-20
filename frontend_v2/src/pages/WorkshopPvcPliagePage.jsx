import React, { useEffect, useRef, useState } from 'react';
import { ClipboardList, UserRoundCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { InternalActivitiesManager } from '../components/WorkshopInternalActivities';
import Button from '../components/ui/Button';
import { useAuth } from '../context/AuthContext';
import { ACIER_HOME, SHUTTERS_HOME, ALU_HOME, PLIAGE_HOME, PVC_HOME } from '../utils/roleNavigation';
import WorkshopSupervisorHeader from '../components/WorkshopSupervisorHeader';
import './workshop-worklist.css';
import WorkshopDispatchPage from './WorkshopDispatchPage';
import WorkshopTasksPage from './WorkshopTasksPage';

export default function WorkshopPvcPliagePage({ workshop, personal = false }) {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [assignmentDraft, setAssignmentDraft] = useState({ dirty: false, busy: false });
    const pvc = workshop === 'PVC';
    const folding = workshop === 'PLIAGE';
    const shutters = workshop === 'VOLET_ROULANT';
    const workshopPath = { ALU: ALU_HOME, ACIER: ACIER_HOME, PVC: PVC_HOME, PLIAGE: PLIAGE_HOME, VOLET_ROULANT: SHUTTERS_HOME }[workshop];
    const personalSuffix = personal ? '/mes-taches' : '';
    const Workspace = personal ? 'div' : 'main';
    const assignmentBusy = useRef(false);
    assignmentBusy.current = assignmentDraft.busy;

    useEffect(() => {
        if (!user.kiosk || personal) return undefined;
        let lastActivity = Date.now();
        const activity = () => { lastActivity = Date.now(); };
        const events = ['pointerdown', 'keydown', 'wheel'];
        events.forEach(event => window.addEventListener(event, activity));
        const interval = window.setInterval(() => {
            if (!assignmentBusy.current && Date.now() - lastActivity >= 90000) {
                logout();
                navigate('/atelier', { replace: true });
            }
        }, 1000);
        return () => {
            window.clearInterval(interval);
            events.forEach(event => window.removeEventListener(event, activity));
        };
    }, [user.kiosk, personal, logout, navigate]);

    function canLeave() {
        return !assignmentDraft.busy && (!assignmentDraft.dirty || window.confirm('Quitter cet écran sans enregistrer ?'));
    }

    function open(path) {
        if (!canLeave()) return;
        setAssignmentDraft({ dirty: false, busy: false });
        navigate(path);
    }

    return (
        <Workspace className={'mmg-supervisor-workspace ws-home' + (personal ? ' mmg-supervisor-operator-shell' : '')}
            data-mmg-brand-view="workshop_supervisor">
            <WorkshopSupervisorHeader title={folding ? 'Atelier Pliage' : shutters ? 'Volet roulant' : 'Atelier ' + workshop}
                exitLabel={user.kiosk ? 'Terminé sur cet écran' : 'Se déconnecter'}
                busy={assignmentDraft.busy} onExit={() => {
                    if (!canLeave()) return;
                    logout();
                    navigate(user.kiosk ? '/atelier' : '/login', { replace: true });
                }}>
                {(pvc || folding || shutters) && <nav aria-label="Ateliers autorisés" className="mmg-supervisor-workshops">
                    <Button className="min-h-12" aria-current={pvc ? 'page' : undefined}
                        variant="secondary" disabled={assignmentDraft.busy}
                        onClick={() => open(PVC_HOME + personalSuffix)}>Atelier PVC</Button>
                    <Button className="min-h-12" aria-current={folding ? 'page' : undefined}
                        variant="secondary" disabled={assignmentDraft.busy}
                        onClick={() => open(PLIAGE_HOME + personalSuffix)}>Atelier Pliage</Button>
                    {user.managesShutters && <Button className="min-h-12" aria-current={shutters ? 'page' : undefined}
                        variant="secondary" disabled={assignmentDraft.busy}
                        onClick={() => open(SHUTTERS_HOME + personalSuffix)}>Volet roulant</Button>}
                </nav>}
                {user.workshopOperatorEnabled && <nav aria-label="Mode de travail" className="mmg-supervisor-modes">
                    <Button aria-label="Affecter les tâches" className="min-h-12" variant={personal ? 'secondary' : 'primary'} aria-pressed={!personal}
                        disabled={assignmentDraft.busy} onClick={() => { if (personal) open(workshopPath); }}>
                        <ClipboardList size={19} aria-hidden="true" /> Mon atelier
                    </Button>
                    <Button className="min-h-12" variant={personal ? 'primary' : 'secondary'} aria-pressed={personal}
                        disabled={assignmentDraft.busy} onClick={() => { if (!personal) open(workshopPath + '/mes-taches'); }}>
                        <UserRoundCheck size={19} aria-hidden="true" /> Mes tâches
                    </Button>
                </nav>}
                <div className="ws-profile"><b>{user.display_name || user.username}</b><small>Chef d’atelier</small></div>
            </WorkshopSupervisorHeader>
            <div className="mmg-supervisor-frame mmg-supervisor-content">
                {personal ? <WorkshopTasksPage key={workshop} embedded workshop={workshop} onDraftChange={setAssignmentDraft} />
                    : !folding ? <WorkshopDispatchPage key={workshop} scopedWorkshop={workshop} onScopedDraftChange={setAssignmentDraft} /> : (
                    <section>
                        <InternalActivitiesManager supervisorBoard user={user} workshop="PLIAGE" onDraftChange={setAssignmentDraft} />
                    </section>
                )}
            </div>
        </Workspace>
    );
}
