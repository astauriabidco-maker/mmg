import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { InternalActivitiesManager } from '../components/WorkshopInternalActivities';
import Button from '../components/ui/Button';
import { useAuth } from '../context/AuthContext';
import { PLIAGE_HOME, PVC_HOME } from '../utils/roleNavigation';
import mmgLogo from '../assets/mmg-make-metal.webp';
import WorkshopDispatchPage from './WorkshopDispatchPage';
import WorkshopTasksPage from './WorkshopTasksPage';
import './workshop-supervisor.css';

export default function WorkshopPvcPliagePage({ workshop, personal = false }) {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [assignmentDraft, setAssignmentDraft] = useState({ dirty: false, busy: false });
    const pvc = workshop === 'PVC';
    const workshopPath = pvc ? PVC_HOME : PLIAGE_HOME;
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
        <Workspace className={'min-h-dvh bg-slate-50 p-4 text-slate-900 md:p-8' + (personal ? ' mmg-supervisor-operator-shell' : '')}>
            <div className="mx-auto max-w-screen-2xl">
                <header className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-300 pb-4">
                    <div className="flex items-center gap-4">
                        <img src={mmgLogo} alt="MMG Make Metal" width="160" className="w-28 mix-blend-multiply md:w-40" />
                        <h1 className="text-xl font-black md:text-2xl">Mon espace chef d’atelier</h1>
                    </div>
                    <nav aria-label="Ateliers autorisés" className="flex flex-wrap gap-2">
                        <Button className="min-h-12" aria-current={pvc ? 'page' : undefined}
                            variant={pvc ? 'primary' : 'secondary'} disabled={assignmentDraft.busy}
                            onClick={() => open(PVC_HOME + personalSuffix)}>Atelier PVC</Button>
                        <Button className="min-h-12" aria-current={!pvc ? 'page' : undefined}
                            variant={!pvc ? 'primary' : 'secondary'} disabled={assignmentDraft.busy}
                            onClick={() => open(PLIAGE_HOME + personalSuffix)}>AUTRES · Pliage</Button>
                    </nav>
                    <Button className="min-h-12" variant="secondary" disabled={assignmentDraft.busy} onClick={() => {
                        if (!canLeave()) return;
                        logout();
                        navigate(user.kiosk ? '/atelier' : '/login', { replace: true });
                    }}>{user.kiosk ? 'Terminé sur cet écran' : 'Se déconnecter'}</Button>
                </header>
                {user.workshopOperatorEnabled && <nav aria-label="Mode de travail" className="mb-4 flex flex-wrap gap-3">
                    <Button className="min-h-12" variant={personal ? 'secondary' : 'primary'} aria-pressed={!personal}
                        disabled={assignmentDraft.busy} onClick={() => { if (personal) open(workshopPath); }}>
                        Affecter les tâches
                    </Button>
                    <Button className="min-h-12" variant={personal ? 'primary' : 'secondary'} aria-pressed={personal}
                        disabled={assignmentDraft.busy} onClick={() => { if (!personal) open(workshopPath + '/mes-taches'); }}>Mes tâches</Button>
                </nav>}
                {personal ? <WorkshopTasksPage embedded workshop={workshop} onDraftChange={setAssignmentDraft} />
                    : pvc ? <WorkshopDispatchPage scopedPVC onScopedDraftChange={setAssignmentDraft} /> : (
                    <section className="mx-auto max-w-6xl">
                        <h2 className="mb-4 text-2xl font-black">AUTRES · Pliage</h2>
                        <InternalActivitiesManager user={user} pliageOnly onDraftChange={setAssignmentDraft} />
                    </section>
                )}
            </div>
        </Workspace>
    );
}
