import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Link, useNavigate } from 'react-router-dom';
import { Delete } from 'lucide-react';
import api from '../services/api';
import { getDefaultPathForUser } from '../utils/roleNavigation';
import mmgLogo from '../assets/mmg-make-metal.webp';

import Button from '../components/ui/Button';
import IconButton from '../components/ui/IconButton';
import Input from '../components/ui/Input';
import FormField from '../components/ui/FormField';
import Alert from '../components/ui/Alert';
import PasswordRecoveryForm from '../components/PasswordRecoveryForm';

export default function Login() {
    const [pin, setPin] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const submissionPending = useRef(false);
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [isKioskMode, setIsKioskMode] = useState(true);
    const [error, setError] = useState('');
    const [resetToken, setResetToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('reinitialisation'));
    const [showRecovery, setShowRecovery] = useState(Boolean(resetToken));
    const [inviteNotice, setInviteNotice] = useState('');
    const { login } = useAuth();
    const navigate = useNavigate();

    useEffect(() => {
        sessionStorage.removeItem('mmg-workshop-kiosk');
        sessionStorage.removeItem('mmg-kiosk-auth');
        if (new URLSearchParams(window.location.hash.slice(1)).has('reinitialisation')) {
            window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
        }
        const params = new URLSearchParams(window.location.search);
        const inviteToken = params.get('invite');
        if (!inviteToken) return;

        setIsKioskMode(false);
        api.get(`/invitations/${inviteToken}`)
            .then(res => {
                setUsername(res.data.username || '');
                setInviteNotice(`Invitation trouvée pour ${res.data.display_name || res.data.username}. Saisissez le secret temporaire transmis séparément pour activer l'accès.`);
            })
            .catch(() => {
                setError("Invitation introuvable ou expirée.");
            });
    }, []);

    const handleNum = (num) => {
        if (pin.length < 4) {
            setPin(prev => prev + num);
            setError('');
        }
    };

    const handleDelete = () => {
        setPin(prev => prev.slice(0, -1));
    };

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (submissionPending.current) return;

        const loginUsername = username.trim();
        if (!loginUsername) return;
        if (isKioskMode && pin.length !== 4) return;
        const loginPassword = isKioskMode ? pin : password;
        if (!loginPassword) return;

        submissionPending.current = true;
        setSubmitting(true);
        setError('');
        try {
            const loggedInUser = await login(loginUsername, loginPassword);
            if (loggedInUser) {
                navigate(getDefaultPathForUser(loggedInUser));
            } else {
                setError('Identifiants incorrects');
                setPin('');
                setPassword('');
            }
        } finally {
            submissionPending.current = false;
            setSubmitting(false);
        }
    };

    return (
        <main className="min-h-screen flex items-center justify-center p-4">
            <section className="w-full max-w-md rounded-xl border p-5 sm:p-8 bg-white" aria-labelledby="login-title">
                <header className="mb-6 text-center">
                    <h1 id="login-title">
                        <img
                            className="mx-auto block h-auto w-64 max-w-full mix-blend-multiply brightness-[1.02]"
                            src={mmgLogo}
                            alt="MMG Make Metal"
                            width="528"
                            height="180"
                        />
                    </h1>
                    {!showRecovery && (
                        <p className="mt-2">{isKioskMode ? "Atelier: Entrez votre code PIN" : "Bureau: Connectez-vous"}</p>
                    )}
                </header>

                {showRecovery ? (
                    <PasswordRecoveryForm token={resetToken} initialUsername={username} onReturn={() => {
                        setResetToken(null);
                        setShowRecovery(false);
                        setIsKioskMode(false);
                        setError('');
                    }} />
                ) : (
                    <>
                        <Link to="/atelier" className="block rounded-lg border p-3 mb-4 text-center font-semibold">Ouvrir la borne atelier (PIN seul)</Link>
                        <div className="flex gap-2 mb-6" aria-label="Mode de connexion">
                            <Button disabled={submitting} variant={isKioskMode ? 'primary' : 'secondary'} aria-pressed={isKioskMode}
                                onClick={() => { setIsKioskMode(true); setError(''); }} className="flex-1">
                                Atelier (PIN)
                            </Button>
                            <Button disabled={submitting} variant={!isKioskMode ? 'primary' : 'secondary'} aria-pressed={!isKioskMode}
                                onClick={() => { setIsKioskMode(false); setError(''); }} className="flex-1">
                                Bureau (Login)
                            </Button>
                        </div>

                        {error && <Alert tone="error" description={error} className="mb-4" />}
                        {inviteNotice && !error && <Alert tone="info" description={inviteNotice} className="mb-4" />}

                        {isKioskMode ? (
                            <>
                                <FormField controlId="login-pin-user" label="Identifiant" className="mb-6">
                                    <Input disabled={submitting} type="text" name="username" autoComplete="username" value={username}
                                        onChange={event => { setUsername(event.target.value); setError(''); }}
                                        placeholder="ex: op_debit" />
                                </FormField>
                                <div className="flex justify-center gap-4 mb-6" role="status" aria-label={`${pin.length} chiffres saisis sur 4`}>
                                    {[0, 1, 2, 3].map(index => (
                                        <span key={index} aria-hidden="true" className={`w-4 h-4 rounded-full border ${index < pin.length ? 'bg-slate-800' : 'bg-slate-200'}`} />
                                    ))}
                                </div>
                                <div className="grid grid-cols-3 gap-3 mb-6">
                                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(number => (
                                        <Button key={number} disabled={submitting} variant="secondary" onClick={() => handleNum(number)} className="text-xl">
                                            {number}
                                        </Button>
                                    ))}
                                    <Button disabled={submitting} variant="secondary" onClick={() => handleNum(0)} className="col-start-2 text-xl">0</Button>
                                    <IconButton disabled={submitting} variant="secondary" label="Effacer le dernier chiffre"
                                        icon={<Delete />} onClick={handleDelete} className="col-start-3 w-full" />
                                </div>
                                <Button busy={submitting} onClick={() => handleSubmit()} disabled={pin.length !== 4 || !username.trim()} className="w-full">
                                    CONNEXION
                                </Button>
                            </>
                        ) : (
                            <form onSubmit={handleSubmit} className="space-y-4">
                                <FormField controlId="login-user" label="Nom d'utilisateur">
                                    <Input disabled={submitting} type="text" name="username" autoComplete="username" value={username}
                                        onChange={event => setUsername(event.target.value)} placeholder="ex: admin" />
                                </FormField>
                                <FormField controlId="login-password" label="Mot de passe">
                                    <Input disabled={submitting} type="password" name="password" autoComplete="current-password" value={password}
                                        onChange={event => setPassword(event.target.value)} placeholder="••••••••" />
                                </FormField>
                                <div className="text-right">
                                    <button type="button" className="min-h-11 px-2 text-sm font-semibold text-blue-700 underline underline-offset-4"
                                        disabled={submitting} onClick={() => {
                                            setPassword('');
                                            setError('');
                                            setShowRecovery(true);
                                        }}>
                                        Mot de passe oublié ?
                                    </button>
                                </div>
                                <Button busy={submitting} type="submit" disabled={!username || !password} className="w-full">
                                    SE CONNECTER
                                </Button>
                            </form>
                        )}
                    </>
                )}
            </section>
        </main>
    );
}
