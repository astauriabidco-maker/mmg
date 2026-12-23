import { useEffect, useRef } from 'react';

const OPERATOR_IDLE_MINUTES = 15;
const SUPERVISOR_IDLE_SECONDS = 90;
const events = ['pointerdown', 'pointermove', 'keydown', 'input', 'wheel'];

export function kioskInactivity(user) {
    return user?.role === 'OPERATOR' && !user.workshopAssignmentEnabled
        ? { delay: OPERATOR_IDLE_MINUTES * 60_000, label: OPERATOR_IDLE_MINUTES + ' min' }
        : { delay: SUPERVISOR_IDLE_SECONDS * 1000, label: SUPERVISOR_IDLE_SECONDS + ' s' };
}

// Seules les actions sur la borne renouvellent le délai, jamais les lectures périodiques.
export function useKioskInactivity(user, onIdle) {
    const callback = useRef(onIdle);
    useEffect(() => { callback.current = onIdle; }, [onIdle]);
    const { delay } = kioskInactivity(user);
    useEffect(() => {
        if (!user?.kiosk) return;
        let lastActivity = Date.now();
        const activity = event => {
            if (event.type === 'pointermove' && !event.movementX && !event.movementY) return;
            lastActivity = Date.now();
        };
        const check = () => {
            if (Date.now() - lastActivity >= delay) callback.current();
        };
        const options = { capture: true, passive: true };
        for (const event of events) window.addEventListener(event, activity, options);
        const timer = window.setInterval(check, 1000);
        document.addEventListener('visibilitychange', check);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', check);
            for (const event of events) window.removeEventListener(event, activity, options);
        };
    }, [user?.kiosk, user?.username, delay]);
}
