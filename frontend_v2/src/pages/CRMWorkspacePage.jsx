import React from 'react';
import { LogOut } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import mmgLogo from '../assets/mmg-make-metal.webp';
import { useAuth } from '../context/AuthContext';
import Button from '../components/ui/Button';
import '../components/mobile-workspace-header.css';
import CRMClientsDashboard from './CRMClientsDashboard';

export default function CRMWorkspacePage() {
    const { logout, user } = useAuth();
    const navigate = useNavigate();

    const signOut = () => {
        logout();
        navigate('/login', { replace: true });
    };

    return (
        <div className="min-h-screen bg-[var(--canvas)]">
            <header
                data-workspace-part="mobile-header"
                className="sticky top-0 z-40 border-b border-[var(--line)] border-t-[3px] border-t-[var(--accent)] bg-[var(--bar)] text-[var(--bar-fg)]"
            >
                <div className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-5 sm:px-6 sm:py-3">
                    <img
                        src={mmgLogo}
                        alt="MMG Make Metal"
                        width="528"
                        height="180"
                        className="block h-auto w-[116px] max-w-full mix-blend-multiply brightness-[1.02] sm:w-36"
                    />
                    <div className="col-span-2 row-start-2 flex min-w-0 flex-wrap items-baseline gap-x-2 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:block">
                        <h1 className="text-lg font-bold leading-tight">CRM Avant-vente</h1>
                        <p className="text-xs font-medium text-[var(--muted)]">Espace commercial</p>
                    </div>
                    <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-3 sm:col-start-3">
                        {user?.username && (
                            <span className="hidden max-w-44 truncate text-sm font-medium text-[var(--muted)] sm:inline">
                                {user.username}
                            </span>
                        )}
                        <Button variant="secondary" onClick={signOut}>
                            <LogOut aria-hidden="true" className="size-4" />
                            Déconnexion
                        </Button>
                    </div>
                </div>
            </header>
            <main className="min-w-0">
                <CRMClientsDashboard />
            </main>
        </div>
    );
}
