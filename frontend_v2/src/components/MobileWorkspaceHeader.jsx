import React from 'react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import './mobile-workspace-header.css';

export default function MobileWorkspaceHeader({ title, subtitle, titleRef, actions, children }) {
    return (
        <header
            data-workspace-part="mobile-header"
            className="sticky top-0 z-30 border-b border-[var(--line)] border-t-[3px] border-t-[var(--accent)] bg-[var(--bar)] text-[var(--bar-fg)]"
        >
            <div className="mx-auto max-w-lg px-4 pb-2 pt-[max(0.375rem,env(safe-area-inset-top))]">
                <div className="flex min-h-12 items-center justify-between gap-3">
                    <img
                        src={mmgLogo}
                        alt="MMG Make Metal"
                        width="528"
                        height="180"
                        className="block h-auto w-[116px] max-w-full mix-blend-multiply brightness-[1.02]"
                    />
                    {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
                </div>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="min-w-0 break-words text-lg font-bold leading-tight">
                        {title}
                    </h1>
                    <p className="min-w-0 break-words text-xs font-medium text-[var(--muted)]">{subtitle}</p>
                </div>
            </div>
            {children}
        </header>
    );
}
