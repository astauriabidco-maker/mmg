import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { InternalActivitiesManager } from '../components/WorkshopInternalActivities';
import Button from '../components/ui/Button';
import { useAuth } from '../context/AuthContext';
import { PLIAGE_HOME, PVC_HOME } from '../utils/roleNavigation';
import mmgLogo from '../assets/mmg-make-metal.webp';
import WorkshopDispatchPage from './WorkshopDispatchPage';

export default function WorkshopPvcPliagePage({ workshop }) {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const [assignmentDraft, setAssignmentDraft] = useState({ dirty: false, busy: false });
    const pvc = workshop === 'PVC';

    function open(path) {
        if (assignmentDraft.busy) return;
        if (assignmentDraft.dirty && !window.confirm('Quitter la répartition sans enregistrer ?')) return;
        setAssignmentDraft({ dirty: false, busy: false });
        navigate(path);
    }

    return (
        <main className="min-h-dvh bg-slate-50 p-4 text-slate-900 md:p-8">
            <div className="mx-auto max-w-screen-2xl">
                <header className="mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-slate-300 pb-4">
                    <div className="flex items-center gap-4">
                        <img src={mmgLogo} alt="MMG Make Metal" width="160" className="w-28 mix-blend-multiply md:w-40" />
                        <h1 className="text-xl font-black md:text-2xl">Mon espace chef d’atelier</h1>
                    </div>
                    <nav aria-label="Ateliers autorisés" className="flex flex-wrap gap-2">
                        <Button className="min-h-12" aria-current={pvc ? 'page' : undefined}
                            variant={pvc ? 'primary' : 'secondary'} disabled={assignmentDraft.busy}
                            onClick={() => open(PVC_HOME)}>Atelier PVC</Button>
                        <Button className="min-h-12" aria-current={!pvc ? 'page' : undefined}
                            variant={!pvc ? 'primary' : 'secondary'} disabled={assignmentDraft.busy}
                            onClick={() => open(PLIAGE_HOME)}>AUTRES · Pliage</Button>
                    </nav>
                    <Button className="min-h-12" variant="secondary" disabled={assignmentDraft.busy} onClick={() => {
                        if (assignmentDraft.dirty && !window.confirm('Quitter la répartition sans enregistrer ?')) return;
                        logout();
                        navigate('/login', { replace: true });
                    }}>Se déconnecter</Button>
                </header>
                {pvc ? <WorkshopDispatchPage scopedPVC onScopedDraftChange={setAssignmentDraft} /> : (
                    <section className="mx-auto max-w-6xl">
                        <h2 className="mb-4 text-2xl font-black">AUTRES · Pliage</h2>
                        <InternalActivitiesManager user={user} pliageOnly />
                    </section>
                )}
            </div>
        </main>
    );
}
