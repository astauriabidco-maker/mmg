import React, { useState } from 'react';
import api from '../services/api';
import Alert from './ui/Alert';
import Button from './ui/Button';
import FormField from './ui/FormField';
import Input from './ui/Input';

export default function PasswordRecoveryForm({ token, initialUsername, onReturn }) {
    const [username, setUsername] = useState(initialUsername);
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [error, setError] = useState('');
    const [complete, setComplete] = useState(false);
    const [busy, setBusy] = useState(false);

    async function submit(event) {
        event.preventDefault();
        if (busy) return;

        if (token && password !== confirmation) {
            setError('Les deux mots de passe doivent être identiques.');
            return;
        }
        setError('');
        setBusy(true);
        try {
            if (token) {
                await api.post('/password-reset/confirm', { token, password });
                setPassword('');
                setConfirmation('');
            } else {
                await api.post('/password-reset/request', { username: username.trim() });
            }
            setComplete(true);
        } catch (failure) {
            const status = failure?.response?.status;
            if (status === 429) {
                setError('Trop de tentatives. Réessayez dans quelques minutes.');
            } else if (token && status === 400) {
                setError('Ce lien est invalide ou a expiré. Demandez un nouveau lien de réinitialisation.');
            } else if (token && status === 422) {
                setError('Choisissez un mot de passe de 12 à 128 caractères.');
            } else {
                setError('Le service est momentanément indisponible. Réessayez ou contactez votre administrateur MMG.');
            }
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-4">
            <h2 className="text-xl font-bold">{token ? 'Nouveau mot de passe' : 'Mot de passe oublié ?'}</h2>
            {complete ? (
                <Alert tone="success" description={token
                    ? 'Votre mot de passe a été modifié. Vous pouvez maintenant vous reconnecter.'
                    : 'Si ce compte Bureau dispose d’une adresse e-mail enregistrée, un lien vous sera envoyé. Si vous avez déjà fait la demande, vérifiez l’e-mail précédent et vos courriers indésirables.'}
                />
            ) : (
                <form onSubmit={submit} className="space-y-4">
                    {error && <Alert tone="error" description={error} />}
                    {token ? (
                        <>
                            <p>Choisissez un mot de passe d’au moins 12 caractères.</p>
                            <FormField controlId="recovery-password" label="Nouveau mot de passe">
                                <Input type="password" autoComplete="new-password" value={password}
                                    onChange={event => setPassword(event.target.value)} minLength={12} maxLength={128}
                                    required disabled={busy} />
                            </FormField>
                            <FormField controlId="recovery-confirmation" label="Confirmer le mot de passe">
                                <Input type="password" autoComplete="new-password" value={confirmation}
                                    onChange={event => setConfirmation(event.target.value)} minLength={12} maxLength={128}
                                    required disabled={busy} />
                            </FormField>
                        </>
                    ) : (
                        <>
                            <p>Indiquez votre nom d’utilisateur Bureau. Le lien sera envoyé à l’adresse associée au compte.</p>
                            <FormField controlId="recovery-username" label="Nom d’utilisateur">
                                <Input type="text" name="username" autoComplete="username" value={username}
                                    onChange={event => setUsername(event.target.value)} maxLength={150}
                                    required disabled={busy} />
                            </FormField>
                        </>
                    )}
                    <Button type="submit" className="w-full" busy={busy} disabled={token ? !password || !confirmation : !username.trim()}>
                        {token ? 'Enregistrer mon mot de passe' : 'Envoyer le lien'}
                    </Button>
                </form>
            )}
            <Button type="button" className="w-full" variant="secondary" disabled={busy} onClick={onReturn}>
                Retour à la connexion
            </Button>
        </div>
    );
}
