import { useCallback, useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Trash2 } from 'lucide-react';
import { webauthnService, type PasskeySummary } from '../services/webauthn.service';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Input } from './ui/input';
import { Label } from './ui/label';

function messageFrom(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    return String(error.message);
  }
  return 'Something went wrong';
}

export function PasskeyManagementCard() {
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [name, setName] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadPasskeys = useCallback(async () => {
    try {
      setPasskeys(await webauthnService.listPasskeys());
      setError(null);
    } catch (cause) {
      setError(messageFrom(cause));
    }
  }, []);

  useEffect(() => {
    void loadPasskeys();
  }, [loadPasskeys]);

  const handleRegister = async () => {
    setError(null);
    setNotice(null);
    setIsRegistering(true);
    try {
      const passkey = await webauthnService.registerPasskey(name.trim() || undefined);
      setName('');
      setNotice(`${passkey.name} added`);
      await loadPasskeys();
    } catch (cause) {
      const text = messageFrom(cause);
      setError(
        text.toLowerCase().includes('cancel') ? 'Passkey registration was cancelled.' : text
      );
    } finally {
      setIsRegistering(false);
    }
  };

  const handleDelete = async (passkey: PasskeySummary) => {
    if (!window.confirm(`Remove passkey "${passkey.name}"?`)) return;
    setError(null);
    setNotice(null);
    try {
      await webauthnService.deletePasskey(passkey.id);
      setNotice(`${passkey.name} removed`);
      await loadPasskeys();
    } catch (cause) {
      setError(messageFrom(cause));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Fingerprint className="h-5 w-5" />
          Passkeys
        </CardTitle>
        <CardDescription>
          Sign in without a password using a passkey stored in your password manager or device.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {notice && <p className="text-sm text-primary">{notice}</p>}

        <div className="space-y-2">
          {passkeys.length === 0 ? (
            <p className="text-sm text-muted-foreground">No passkeys registered yet.</p>
          ) : (
            passkeys.map((passkey) => (
              <div
                key={passkey.id}
                className="flex items-center justify-between gap-3 rounded-md border px-3 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{passkey.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {passkey.backedUp ? 'Synced passkey' : 'Device-bound key'}
                      {passkey.lastUsedAt
                        ? ` · last used ${new Date(passkey.lastUsedAt).toLocaleString()}`
                        : ''}
                    </p>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete ${passkey.name}`}
                  onClick={() => void handleDelete(passkey)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1 space-y-2">
            <Label htmlFor="passkey-name">Passkey name (optional)</Label>
            <Input
              id="passkey-name"
              value={name}
              maxLength={50}
              placeholder="e.g. MacBook Touch ID"
              onChange={(event) => setName(event.target.value)}
              disabled={isRegistering}
            />
          </div>
          <Button onClick={() => void handleRegister()} disabled={isRegistering}>
            {isRegistering ? 'Waiting for passkey…' : 'Add passkey'}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Your password remains available as a fallback. Adding a passkey requires your current WAMR
          session.
        </p>
      </CardContent>
    </Card>
  );
}
