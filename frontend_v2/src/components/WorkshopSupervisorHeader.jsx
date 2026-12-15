import React from 'react';
import { LogOut } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import Button from './ui/Button';
import '../pages/workshop-supervisor.css';

export default function WorkshopSupervisorHeader({
    title, subtitle, children, onExit, exitLabel = 'Se déconnecter', busy = false,
}) {
    return <header className="mmg-supervisor-header">
        <div className="mmg-supervisor-frame mmg-supervisor-bar">
            <div className="mmg-supervisor-identity">
                <img src={mmgLogo} alt="MMG Make Metal" width="528" height="180" />
                <div>
                    <h1>{title}</h1>
                    {subtitle && <p>{subtitle}</p>}
                </div>
            </div>
            {children}
            <Button className="mmg-supervisor-exit min-h-12" variant="secondary" aria-label={exitLabel}
                disabled={busy} onClick={onExit}>
                <LogOut size={18} aria-hidden="true" />
                <span>{exitLabel}</span>
            </Button>
        </div>
    </header>;
}
