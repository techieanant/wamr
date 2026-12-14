import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ParticipatingGroup } from '../../types/whatsapp.types';

interface ChatScopeCardProps {
  processPrivateChats: boolean;
  allowedGroupJids: string[];
  allowedPrivateJids: string[];
  groups: ParticipatingGroup[];
  groupsLoading: boolean;
  onSave: (
    processPrivateChats: boolean,
    allowedGroupJids: string[],
    allowedPrivateJids: string[]
  ) => void;
  onRefreshGroups: () => void;
  isSaving?: boolean;
}

function parseJids(value: string): string[] {
  return value
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function ChatScopeCard({
  processPrivateChats,
  allowedGroupJids,
  allowedPrivateJids,
  groups,
  groupsLoading,
  onSave,
  onRefreshGroups,
  isSaving = false,
}: ChatScopeCardProps) {
  const [privateEnabled, setPrivateEnabled] = useState(processPrivateChats);
  const [selectedGroups, setSelectedGroups] = useState<string[]>(allowedGroupJids);
  const [privateJidsText, setPrivateJidsText] = useState(allowedPrivateJids.join('\n'));
  const [manualGroupJidsText, setManualGroupJidsText] = useState('');

  useEffect(() => {
    setPrivateEnabled(processPrivateChats);
  }, [processPrivateChats]);

  useEffect(() => {
    setSelectedGroups(allowedGroupJids);
  }, [allowedGroupJids]);

  useEffect(() => {
    setPrivateJidsText(allowedPrivateJids.join('\n'));
  }, [allowedPrivateJids]);

  const manualGroupJids = parseJids(manualGroupJidsText);
  const effectiveGroupJids = Array.from(new Set([...selectedGroups, ...manualGroupJids]));
  const privateJids = parseJids(privateJidsText);

  const dirty =
    privateEnabled !== processPrivateChats ||
    privateJidsText !== allowedPrivateJids.join('\n') ||
    manualGroupJids.length > 0 ||
    effectiveGroupJids.length !== allowedGroupJids.length ||
    effectiveGroupJids.some((jid) => !allowedGroupJids.includes(jid));

  const toggleGroup = (jid: string) => {
    if (manualGroupJids.includes(jid)) {
      setManualGroupJidsText(manualGroupJids.filter((entry) => entry !== jid).join('\n'));
      return;
    }
    setSelectedGroups((current) =>
      current.includes(jid) ? current.filter((entry) => entry !== jid) : [...current, jid]
    );
  };

  const handleSave = () => {
    onSave(privateEnabled, effectiveGroupJids, privateJids);
    setManualGroupJidsText('');
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" />
          Chat allowlist
        </CardTitle>
        <CardDescription>
          Choose exactly which chats WAMR may answer in. Groups are opt-in: none are processed until
          you select them here.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            WAMR replies from the linked WhatsApp account. Only allow chats whose members know and
            trust this bot; a dedicated number is strongly recommended.
          </p>
        </div>

        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="process-private-chats">Process private chats</Label>
            <p className="text-sm text-muted-foreground">
              Allow 1:1 messages. Turn off to restrict WAMR to allowlisted groups only.
            </p>
          </div>
          <Switch
            id="process-private-chats"
            checked={privateEnabled}
            disabled={isSaving}
            onCheckedChange={setPrivateEnabled}
          />
        </div>

        <div className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between gap-2">
            <Label>Allowed groups ({effectiveGroupJids.length})</Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRefreshGroups}
              disabled={groupsLoading}
            >
              {groupsLoading ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-4 w-4" />
              )}
              Refresh groups
            </Button>
          </div>
          {groupsLoading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading groups…
            </p>
          ) : groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No groups found for this account, or group loading failed. You can enter group JIDs
              manually below.
            </p>
          ) : (
            <div className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-3">
              {groups.map((group) => (
                <label key={group.jid} className="flex cursor-pointer items-center gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={effectiveGroupJids.includes(group.jid)}
                    onChange={() => toggleGroup(group.jid)}
                  />
                  <span className="flex-1 truncate">{group.name}</span>
                  {group.size !== null && (
                    <span className="text-xs text-muted-foreground">{group.size}</span>
                  )}
                </label>
              ))}
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="manual-group-jids">Add group JIDs manually</Label>
            <Input
              id="manual-group-jids"
              placeholder="120363...@g.us, another@g.us"
              value={manualGroupJidsText}
              onChange={(event) => setManualGroupJidsText(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Comma, space or newline separated. Saved together with the selected groups above.
            </p>
          </div>
        </div>

        <div className="space-y-2 border-t pt-4">
          <Label htmlFor="private-jids">Restrict private chats to these JIDs (optional)</Label>
          <Input
            id="private-jids"
            className="min-h-20 font-mono text-xs"
            placeholder={'1234567890@s.whatsapp.net\n1234567890@lid'}
            value={privateJidsText}
            onChange={(event) => setPrivateJidsText(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            One JID per line. Leave empty to allow all private chats when the switch is on. Use the
            full JID shown in WAMR's contacts for LID-based accounts.
          </p>
        </div>

        <Button type="button" onClick={handleSave} disabled={!dirty || isSaving}>
          {isSaving ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving…
            </>
          ) : (
            'Save chat allowlist'
          )}
        </Button>
      </CardContent>
    </Card>
  );
}
