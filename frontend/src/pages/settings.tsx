import { useState, useRef, useEffect } from 'react';
import { useAuth } from '../hooks/use-auth';
import { useToast } from '../hooks/use-toast';
import { useWhatsApp } from '../hooks/use-whatsapp';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Switch } from '../components/ui/switch';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import { Alert, AlertDescription } from '../components/ui/alert';
import { AlertCircle } from 'lucide-react';
import { setupService } from '../services/setup.service';
import { PasskeyManagementCard } from '../components/passkey-management-card';
import {
  Settings as SettingsIcon,
  User,
  Moon,
  Sun,
  Bell,
  Shield,
  Download,
  Upload,
  Key,
  CheckCircle,
  MessageSquare,
  Phone,
  Send,
  Image as ImageIcon,
  Gauge,
  Search as SearchIcon,
} from 'lucide-react';
import { useTheme } from '../hooks/use-theme';
import { apiClient } from '../services/api.client';
import { useContacts } from '../hooks/use-contacts';
import { useAdminNotification } from '../hooks/use-admin-notification';
import { useBackupCodesCount } from '../hooks/use-backup-codes';
import type { AutoApprovalMode } from '../types/whatsapp.types';

interface SystemInfo {
  version: string;
  schemaVersion: string;
  environment: string;
  nodeVersion: string;
  platform: string;
  uptime: number;
  memoryUsage: {
    heapUsed: number;
    heapTotal: number;
    rss: number;
  };
}

export default function SettingsPage() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const { theme, setTheme } = useTheme();
  const { status: whatsappStatus } = useWhatsApp();
  const { contacts } = useContacts();
  const queryClient = useQueryClient();
  const {
    config: adminNotifConfig,
    setPhoneAsync,
    isSettingPhone,
    setEnabledAsync,
    isSettingEnabled,
    setReminderIntervalAsync,
    isSettingReminderInterval,
    sendTestNotificationAsync,
    isSendingTest,
  } = useAdminNotification();
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    Notification.permission === 'granted'
  );
  const [autoApprovalMode, setAutoApprovalMode] = useState<AutoApprovalMode>('auto_approve');
  const [exceptionsEnabled, setExceptionsEnabled] = useState(false);
  const [exceptionContacts, setExceptionContacts] = useState<string[]>([]);
  const [isUpdatingApprovalMode, setIsUpdatingApprovalMode] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Admin notification phone state
  const [adminPhoneNumber, setAdminPhoneNumber] = useState('');
  const [adminCountryCode, setAdminCountryCode] = useState('+1');
  const [adminPhoneDialogOpen, setAdminPhoneDialogOpen] = useState(false);

  // Backup codes state
  const [showBackupCodesDialog, setShowBackupCodesDialog] = useState(false);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [backupCodesPassword, setBackupCodesPassword] = useState('');
  const [isRegeneratingCodes, setIsRegeneratingCodes] = useState(false);
  const { remainingCodes: remainingBackupCodes, refetch: refetchBackupCodesCount } =
    useBackupCodesCount();

  // Media Display state
  const [sendPosters, setSendPosters] = useState(true);
  const [sendPostersViewOnce, setSendPostersViewOnce] = useState(false);

  // Request Quotas state
  const [quotaEnabled, setQuotaEnabled] = useState(false);
  const [quotaGlobalMaxRequests, setQuotaGlobalMaxRequests] = useState(5);
  const [quotaGlobalWindowType, setQuotaGlobalWindowType] = useState<
    'daily' | 'weekly' | 'monthly'
  >('daily');
  const [quotaCountFailedRequests, setQuotaCountFailedRequests] = useState(false);

  // Search settings state
  const [searchSortMode, setSearchSortMode] = useState<string>('relevance');
  const [isSavingSearchSort, setIsSavingSearchSort] = useState(false);

  // Fetch settings from backend on mount
  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const response = (await apiClient.get('/api/settings')) as {
          data: Record<string, string | number | boolean | null>;
        };
        const settings = response.data;

        // Set theme from backend if available
        if (settings['wamr-ui-theme']) {
          const themeValue = settings['wamr-ui-theme'] as string;
          if (['dark', 'light', 'system'].includes(themeValue)) {
            setTheme(themeValue as 'dark' | 'light' | 'system');
          }
        } else {
          // Save current theme if not saved
          await apiClient.put('/api/settings/wamr-ui-theme', { value: theme });
        }

        // Set notifications from backend if available
        if (settings['wamr-notifications'] !== undefined) {
          const notificationsValue = Boolean(settings['wamr-notifications']);
          setNotificationsEnabled(notificationsValue);
          localStorage.setItem('wamr-notifications', notificationsValue ? 'true' : 'false');
        } else {
          // Save current notifications if not saved
          await apiClient.put('/api/settings/wamr-notifications', { value: notificationsEnabled });
          localStorage.setItem('wamr-notifications', notificationsEnabled ? 'true' : 'false');
        }

        // Load media display settings
        if (settings['sendPosters'] !== undefined) {
          setSendPosters(Boolean(settings['sendPosters']));
        } else {
          await apiClient.put('/api/settings/sendPosters', { value: true });
        }
        if (settings['sendPostersViewOnce'] !== undefined) {
          setSendPostersViewOnce(Boolean(settings['sendPostersViewOnce']));
        } else {
          await apiClient.put('/api/settings/sendPostersViewOnce', { value: false });
        }

        // Load quota settings
        if (settings['quotaEnabled'] !== undefined) {
          setQuotaEnabled(Boolean(settings['quotaEnabled']));
        } else {
          await apiClient.put('/api/settings/quotaEnabled', { value: false });
        }
        if (settings['quotaGlobalMaxRequests'] !== undefined) {
          setQuotaGlobalMaxRequests(Number(settings['quotaGlobalMaxRequests']) || 5);
        } else {
          await apiClient.put('/api/settings/quotaGlobalMaxRequests', { value: 5 });
        }
        if (settings['quotaGlobalWindowType'] !== undefined) {
          const windowType = settings['quotaGlobalWindowType'] as string;
          if (['daily', 'weekly', 'monthly'].includes(windowType)) {
            setQuotaGlobalWindowType(windowType as 'daily' | 'weekly' | 'monthly');
          } else {
            setQuotaGlobalWindowType('daily');
          }
        } else {
          await apiClient.put('/api/settings/quotaGlobalWindowType', { value: 'daily' });
        }
        if (settings['quotaCountFailedRequests'] !== undefined) {
          setQuotaCountFailedRequests(Boolean(settings['quotaCountFailedRequests']));
        } else {
          await apiClient.put('/api/settings/quotaCountFailedRequests', { value: false });
        }

        // Load search sort mode
        if (settings['search.sortMode'] !== undefined) {
          const mode = settings['search.sortMode'] as string;
          if (mode === 'year-desc' || mode === 'relevance') {
            setSearchSortMode(mode);
          }
        }
      } catch (error) {
        console.error('Failed to fetch settings:', error);
      }
    };
    fetchSettings();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch system info on component mount
  useEffect(() => {
    const fetchSystemInfo = async () => {
      try {
        const data = await apiClient.get<SystemInfo>('/api/system/info');
        setSystemInfo(data);
      } catch (error) {
        console.error('Failed to fetch system info:', error);
      }
    };
    fetchSystemInfo();
  }, []);

  // Load WhatsApp connection settings on component mount
  useEffect(() => {
    if (whatsappStatus) {
      setAutoApprovalMode(whatsappStatus.autoApprovalMode);
      setExceptionsEnabled(whatsappStatus.exceptionsEnabled);
      setExceptionContacts(whatsappStatus.exceptionContacts);
    }
  }, [whatsappStatus]);

  // Initialize notifications from localStorage and backend
  useEffect(() => {
    const savedNotifications = localStorage.getItem('wamr-notifications');
    if (savedNotifications === 'true') {
      setNotificationsEnabled(true);
    }
  }, []);

  // Sync theme changes to backend
  useEffect(() => {
    const syncThemeToBackend = async () => {
      try {
        await apiClient.put('/api/settings/wamr-ui-theme', { value: theme });
      } catch (error) {
        console.error('Failed to sync theme to backend:', error);
      }
    };
    syncThemeToBackend();
  }, [theme]);

  // Sync notifications changes to backend
  useEffect(() => {
    const syncNotificationsToBackend = async () => {
      try {
        await apiClient.put('/api/settings/wamr-notifications', { value: notificationsEnabled });
      } catch (error) {
        console.error('Failed to sync notifications to backend:', error);
      }
    };
    syncNotificationsToBackend();
  }, [notificationsEnabled]);

  // Sync sendPosters to backend
  useEffect(() => {
    const syncSendPosters = async () => {
      try {
        await apiClient.put('/api/settings/sendPosters', { value: sendPosters });
      } catch (error) {
        console.error('Failed to sync sendPosters:', error);
      }
    };
    syncSendPosters();
  }, [sendPosters]);

  // Sync sendPostersViewOnce to backend
  useEffect(() => {
    const syncSendPostersViewOnce = async () => {
      try {
        await apiClient.put('/api/settings/sendPostersViewOnce', { value: sendPostersViewOnce });
      } catch (error) {
        console.error('Failed to sync sendPostersViewOnce:', error);
      }
    };
    syncSendPostersViewOnce();
  }, [sendPostersViewOnce]);

  // Sync quota settings to backend
  useEffect(() => {
    const syncQuota = async () => {
      try {
        await apiClient.put('/api/settings/quotaEnabled', { value: quotaEnabled });
      } catch (error) {
        console.error('Failed to sync quotaEnabled:', error);
      }
    };
    syncQuota();
  }, [quotaEnabled]);

  useEffect(() => {
    const syncQuotaMax = async () => {
      try {
        await apiClient.put('/api/settings/quotaGlobalMaxRequests', {
          value: quotaGlobalMaxRequests,
        });
      } catch (error) {
        console.error('Failed to sync quotaGlobalMaxRequests:', error);
      }
    };
    syncQuotaMax();
  }, [quotaGlobalMaxRequests]);

  useEffect(() => {
    const syncQuotaWindow = async () => {
      try {
        await apiClient.put('/api/settings/quotaGlobalWindowType', {
          value: quotaGlobalWindowType,
        });
      } catch (error) {
        console.error('Failed to sync quotaGlobalWindowType:', error);
      }
    };
    syncQuotaWindow();
  }, [quotaGlobalWindowType]);

  useEffect(() => {
    const syncCountFailed = async () => {
      try {
        await apiClient.put('/api/settings/quotaCountFailedRequests', {
          value: quotaCountFailedRequests,
        });
      } catch (error) {
        console.error('Failed to sync quotaCountFailedRequests:', error);
      }
    };
    syncCountFailed();
  }, [quotaCountFailedRequests]);

  const handleSearchSortModeChange = async (value: string) => {
    setIsSavingSearchSort(true);
    try {
      await apiClient.put('/api/settings/search.sortMode', { value });
      setSearchSortMode(value);
      toast({ title: 'Search settings saved', description: 'Sort mode updated.' });
    } catch {
      toast({
        title: 'Error',
        description: 'Failed to save search settings.',
        variant: 'destructive',
      });
    } finally {
      setIsSavingSearchSort(false);
    }
  };

  const handleLogout = () => {
    logout();
    toast({
      title: 'Logged Out',
      description: 'You have been successfully logged out.',
    });
  };

  const handleNotificationToggle = async (enabled: boolean) => {
    if (enabled) {
      // Request notification permission
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        setNotificationsEnabled(true);
        localStorage.setItem('wamr-notifications', 'true');
        toast({
          title: 'Notifications Enabled',
          description:
            'You will receive browser notifications for new requests and status changes.',
        });
      } else {
        setNotificationsEnabled(false);
        localStorage.setItem('wamr-notifications', 'false');
        toast({
          title: 'Permission Denied',
          description: 'Please enable notifications in your browser settings.',
          variant: 'destructive',
        });
      }
    } else {
      setNotificationsEnabled(false);
      localStorage.setItem('wamr-notifications', 'false');
      toast({
        title: 'Notifications Disabled',
        description: 'You will no longer receive browser notifications.',
      });
    }
  };

  const handleApprovalModeChange = async (mode: AutoApprovalMode) => {
    setIsUpdatingApprovalMode(true);
    try {
      await apiClient.put('/api/whatsapp/auto-approval', { mode });

      // Update local state
      setAutoApprovalMode(mode);

      // Invalidate WhatsApp status query to refetch with new mode
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });

      const modeLabels = {
        auto_approve: 'Auto-approve all requests',
        auto_deny: 'Auto-deny all requests',
        manual: 'Manual approval required',
      };

      toast({
        title: 'Approval Mode Updated',
        description: `Switched to: ${modeLabels[mode]}`,
      });
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to update approval mode.';
      toast({
        title: 'Error',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsUpdatingApprovalMode(false);
    }
  };

  const handleExceptionsChange = async (enabled: boolean, contacts?: string[]) => {
    setIsUpdatingApprovalMode(true);
    try {
      await apiClient.put('/api/whatsapp/exceptions', {
        exceptionsEnabled: enabled,
        exceptionContacts: contacts || exceptionContacts,
      });

      // Update local state
      setExceptionsEnabled(enabled);
      if (contacts) {
        setExceptionContacts(contacts);
      }

      // Invalidate WhatsApp status query to refetch
      queryClient.invalidateQueries({ queryKey: ['whatsapp', 'status'] });

      toast({
        title: 'Exceptions Updated',
        description: enabled
          ? `Exceptions enabled with ${contacts?.length || exceptionContacts.length} contact(s)`
          : 'Exceptions disabled',
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to update exceptions.';
      toast({
        title: 'Error',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsUpdatingApprovalMode(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast({
        title: 'Error',
        description: 'Please fill in all fields.',
        variant: 'destructive',
      });
      return;
    }

    if (newPassword !== confirmPassword) {
      toast({
        title: 'Error',
        description: 'New passwords do not match.',
        variant: 'destructive',
      });
      return;
    }

    if (newPassword.length < 8) {
      toast({
        title: 'Error',
        description: 'Password must be at least 8 characters long.',
        variant: 'destructive',
      });
      return;
    }

    setIsChangingPassword(true);
    try {
      await apiClient.post('/api/settings/change-password', {
        currentPassword,
        newPassword,
      });

      toast({
        title: 'Success',
        description: 'Password changed successfully.',
      });

      setChangePasswordOpen(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to change password.';
      toast({
        title: 'Error',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleExportData = async () => {
    setIsExporting(true);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response: any = await apiClient.get('/api/settings/export');

      // Create JSON file and download
      const dataStr = JSON.stringify(response.data, null, 2);
      const blob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `wamr-backup-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      toast({
        title: 'Export Complete',
        description: 'Your data has been exported successfully.',
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to export data.';
      toast({
        title: 'Export Failed',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    try {
      const fileContent = await file.text();
      const importData = JSON.parse(fileContent);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const response: any = await apiClient.post('/api/settings/import', importData);

      toast({
        title: 'Import Complete',
        description: response.message || 'Data imported successfully.',
      });

      // Show detailed notes
      if (response.notes) {
        setTimeout(() => {
          toast({
            title: 'Important Notes',
            description: Object.values(response.notes).join(' '),
          });
        }, 1000);
      }
    } catch (error: unknown) {
      let errorMessage = 'Failed to import data.';
      if (error instanceof SyntaxError) {
        errorMessage = 'Invalid JSON file format.';
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      toast({
        title: 'Import Failed',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsImporting(false);
      // Reset file input
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <div className="container mx-auto space-y-6 p-4 md:p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold md:text-3xl">
            <SettingsIcon className="h-6 w-6 md:h-8 md:w-8" />
            Settings
          </h1>
          <p className="mt-2 text-muted-foreground">
            Manage your application preferences and account settings
          </p>
        </div>
      </div>

      {/* Account Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="h-5 w-5" />
            Account
          </CardTitle>
          <CardDescription>Manage your account information</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="username">Username</Label>
            <Input id="username" value={user?.username || 'admin'} disabled className="max-w-md" />
            <p className="text-sm text-muted-foreground">Your username cannot be changed.</p>
          </div>

          <div className="flex flex-col gap-2 pt-4 sm:flex-row">
            <Button
              variant="outline"
              onClick={() => setChangePasswordOpen(true)}
              className="flex items-center gap-2"
            >
              <Key className="h-4 w-4" />
              Change Password
            </Button>
            <Button variant="destructive" onClick={handleLogout}>
              Sign Out
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Passkeys */}
      <PasskeyManagementCard />

      {/* Backup Codes */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            Backup Codes
          </CardTitle>
          <CardDescription>
            Backup codes can be used to reset your password if you get locked out
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label>Remaining Backup Codes</Label>
              <p className="text-sm text-muted-foreground">
                You have {remainingBackupCodes} unused backup codes
              </p>
            </div>
            <div className="text-2xl font-bold">{remainingBackupCodes}</div>
          </div>

          <Button
            variant="outline"
            onClick={() => setShowBackupCodesDialog(true)}
            className="flex items-center gap-2"
          >
            <Key className="h-4 w-4" />
            View & Regenerate Backup Codes
          </Button>
        </CardContent>
      </Card>

      {/* Appearance Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {theme === 'dark' ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
            Appearance
          </CardTitle>
          <CardDescription>Customize the look and feel of the application</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="theme-mode">Theme Mode</Label>
              <p className="text-sm text-muted-foreground">Choose between light and dark mode</p>
            </div>
            <div className="flex items-center gap-2">
              <Sun className="h-4 w-4" />
              <Switch
                id="theme-mode"
                checked={theme === 'dark'}
                onCheckedChange={(checked) => setTheme(checked ? 'dark' : 'light')}
              />
              <Moon className="h-4 w-4" />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Notification Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Notifications
          </CardTitle>
          <CardDescription>Configure browser notification preferences</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="notifications">Enable Notifications</Label>
              <p className="text-sm text-muted-foreground">
                Receive browser notifications for new requests and status changes
              </p>
            </div>
            <Switch
              id="notifications"
              checked={notificationsEnabled}
              onCheckedChange={handleNotificationToggle}
            />
          </div>
        </CardContent>
      </Card>

      {/* Admin WhatsApp Notifications */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5" />
            Admin WhatsApp Notifications
          </CardTitle>
          <CardDescription>
            Get notified on WhatsApp when new requests come in and approve/decline directly via
            reply
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {whatsappStatus?.isConnected ? (
            <div className="space-y-4">
              {/* Enable/Disable Toggle */}
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="admin-whatsapp-notifications">
                    Enable WhatsApp Notifications
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    Receive WhatsApp notifications for new requests
                  </p>
                </div>
                <Switch
                  id="admin-whatsapp-notifications"
                  checked={adminNotifConfig?.enabled || false}
                  disabled={isSettingEnabled || !adminNotifConfig?.phoneNumber}
                  onCheckedChange={async (enabled) => {
                    try {
                      await setEnabledAsync(enabled);
                      toast({
                        title: enabled ? 'Notifications Enabled' : 'Notifications Disabled',
                        description: enabled
                          ? 'You will now receive WhatsApp notifications for new requests.'
                          : 'WhatsApp notifications have been disabled.',
                      });
                    } catch {
                      toast({
                        title: 'Error',
                        description: 'Failed to update notification settings.',
                        variant: 'destructive',
                      });
                    }
                  }}
                />
              </div>

              {/* Phone Number Configuration */}
              <div className="space-y-2 border-t pt-4">
                <Label>Your WhatsApp Number</Label>
                <p className="text-sm text-muted-foreground">
                  Set the phone number where you want to receive notifications
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {adminNotifConfig?.phoneNumber ? (
                    <div className="flex items-center gap-2">
                      <Phone className="h-4 w-4 text-muted-foreground" />
                      <span className="font-mono text-sm">
                        {adminNotifConfig.countryCode} {adminNotifConfig.phoneNumber}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAdminPhoneDialogOpen(true)}
                      >
                        Change
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="outline"
                      onClick={() => setAdminPhoneDialogOpen(true)}
                      className="flex items-center gap-2"
                    >
                      <Phone className="h-4 w-4" />
                      Set Phone Number
                    </Button>
                  )}
                </div>
              </div>

              {/* Reminder Digest Interval */}
              <div className="space-y-2 border-t pt-4">
                <Label>Reminder Digest Interval</Label>
                <p className="text-sm text-muted-foreground">
                  How often to send a reminder while requests are still pending. Takes effect
                  immediately.
                </p>
                <Select
                  value={String(adminNotifConfig?.reminderIntervalHours ?? 24)}
                  disabled={isSettingReminderInterval}
                  onValueChange={async (value) => {
                    const hours = Number(value);
                    if (!Number.isFinite(hours) || hours <= 0) return;
                    try {
                      await setReminderIntervalAsync(hours);
                      toast({
                        title: 'Reminder interval updated',
                        description: `Pending reminders will now be sent every ${hours} hour${hours === 1 ? '' : 's'}.`,
                      });
                    } catch {
                      toast({
                        title: 'Error',
                        description: 'Failed to update reminder interval.',
                        variant: 'destructive',
                      });
                    }
                  }}
                >
                  <SelectTrigger className="w-[200px]">
                    <SelectValue placeholder="Select interval" />
                  </SelectTrigger>
                  <SelectContent>
                    {[1, 6, 12, 24, 48, 72].map((h) => (
                      <SelectItem key={h} value={String(h)}>
                        {h === 1 ? 'Every hour' : `Every ${h} hours`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Test Notification */}
              {adminNotifConfig?.phoneNumber && (
                <div className="space-y-2 border-t pt-4">
                  <Label>Test Notification</Label>
                  <p className="text-sm text-muted-foreground">
                    Send a test message to verify your setup
                  </p>
                  <Button
                    variant="outline"
                    disabled={isSendingTest || !adminNotifConfig?.enabled}
                    onClick={async () => {
                      try {
                        const result = await sendTestNotificationAsync();
                        toast({
                          title: result.success ? 'Test Sent' : 'Test Failed',
                          description: result.message,
                          variant: result.success ? 'default' : 'destructive',
                        });
                      } catch {
                        toast({
                          title: 'Error',
                          description: 'Failed to send test notification.',
                          variant: 'destructive',
                        });
                      }
                    }}
                    className="flex items-center gap-2"
                  >
                    <Send className="h-4 w-4" />
                    {isSendingTest ? 'Sending...' : 'Send Test Notification'}
                  </Button>
                </div>
              )}

              {/* How It Works */}
              <div className="space-y-2 border-t pt-4">
                <Label>How It Works</Label>
                <div className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
                  <ul className="list-inside list-disc space-y-1">
                    <li>You'll receive a WhatsApp message when a new request is pending</li>
                    <li>
                      Reply with <strong>APPROVE</strong> or <strong>1</strong> to approve
                    </li>
                    <li>
                      Reply with <strong>DECLINE</strong> or <strong>2</strong> to decline
                    </li>
                    <li>
                      Reply with <strong>DELETE</strong> or <strong>3</strong> to delete
                    </li>
                    <li>Add the request ID for specific actions (e.g., "approve 5")</li>
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-muted-foreground/25 bg-muted/50 p-6 text-center">
              <p className="mb-2 text-sm font-medium text-muted-foreground">
                WhatsApp Connection Required
              </p>
              <p className="text-sm text-muted-foreground">
                You need an active WhatsApp connection to receive admin notifications. Please
                connect your WhatsApp account first.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Request Approval Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle className="h-5 w-5" />
            Request Approval
          </CardTitle>
          <CardDescription>Configure how media requests are handled</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {whatsappStatus?.isConnected ? (
            <div className="space-y-4">
              <Label>Approval Mode</Label>
              <RadioGroup
                value={autoApprovalMode}
                onValueChange={(value: string) =>
                  handleApprovalModeChange(value as AutoApprovalMode)
                }
                disabled={isUpdatingApprovalMode}
                className="space-y-3"
              >
                <div className="flex items-start space-x-3 space-y-0">
                  <RadioGroupItem value="auto_approve" id="auto-approve" />
                  <div className="space-y-1 leading-none">
                    <Label htmlFor="auto-approve" className="cursor-pointer font-medium">
                      Auto-approve all requests
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      All incoming media requests will be automatically approved and submitted to
                      the media service immediately.
                    </p>
                  </div>
                </div>

                <div className="flex items-start space-x-3 space-y-0">
                  <RadioGroupItem value="manual" id="manual" />
                  <div className="space-y-1 leading-none">
                    <Label htmlFor="manual" className="cursor-pointer font-medium">
                      Manual approval required
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      Requests will be marked as pending and require administrator approval before
                      being submitted to the media service.
                    </p>
                  </div>
                </div>

                <div className="flex items-start space-x-3 space-y-0">
                  <RadioGroupItem value="auto_deny" id="auto-deny" />
                  <div className="space-y-1 leading-none">
                    <Label htmlFor="auto-deny" className="cursor-pointer font-medium">
                      Auto-deny all requests
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      All incoming media requests will be automatically rejected. Users will be
                      notified that their request was declined.
                    </p>
                  </div>
                </div>
              </RadioGroup>

              {/* Exceptions Configuration */}
              <div className="space-y-4 border-t pt-4">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <Label htmlFor="exceptions-enabled">Enable Exceptions</Label>
                    <p className="text-sm text-muted-foreground">
                      Allow specific contacts to bypass the approval mode
                    </p>
                  </div>
                  <Switch
                    id="exceptions-enabled"
                    checked={exceptionsEnabled}
                    onCheckedChange={(enabled) => handleExceptionsChange(enabled)}
                    disabled={isUpdatingApprovalMode}
                  />
                </div>

                {exceptionsEnabled && (
                  <div className="space-y-2">
                    <Label>Exception Contacts</Label>
                    <p className="text-sm text-muted-foreground">
                      Select contacts that should receive different treatment
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {contacts
                        .filter((contact) => exceptionContacts.includes(contact.phoneNumberHash))
                        .map((contact) => (
                          <div
                            key={contact.id}
                            className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-1 text-sm text-secondary-foreground"
                          >
                            {contact.contactName || contact.maskedPhone}
                            <button
                              onClick={() => {
                                const newContacts = exceptionContacts.filter(
                                  (hash) => hash !== contact.phoneNumberHash
                                );
                                handleExceptionsChange(true, newContacts);
                              }}
                              className="ml-1 hover:text-destructive"
                            >
                              ×
                            </button>
                          </div>
                        ))}
                    </div>
                    <Select
                      value=""
                      onValueChange={(value) => {
                        if (value && !exceptionContacts.includes(value)) {
                          const newContacts = [...exceptionContacts, value];
                          handleExceptionsChange(true, newContacts);
                        }
                      }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Add contact..." />
                      </SelectTrigger>
                      <SelectContent>
                        {contacts
                          .filter((contact) => !exceptionContacts.includes(contact.phoneNumberHash))
                          .map((contact) => (
                            <SelectItem key={contact.id} value={contact.phoneNumberHash}>
                              {contact.contactName || contact.maskedPhone}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-muted-foreground/25 bg-muted/50 p-6 text-center">
              <p className="mb-2 text-sm font-medium text-muted-foreground">
                WhatsApp Connection Required
              </p>
              <p className="text-sm text-muted-foreground">
                You need an active WhatsApp connection to configure the request approval mode.
                Please connect your WhatsApp account first.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Media Display Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ImageIcon className="h-5 w-5" />
            Media Display
          </CardTitle>
          <CardDescription>Configure how media is shown in WhatsApp conversations</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="send-posters">Send Poster Images</Label>
              <p className="text-sm text-muted-foreground">
                Send movie/show poster when a user selects a search result
              </p>
            </div>
            <Switch id="send-posters" checked={sendPosters} onCheckedChange={setSendPosters} />
          </div>

          {sendPosters && (
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="send-posters-view-once">View-Once Mode</Label>
                <p className="text-sm text-muted-foreground">
                  Posters disappear after first view (saves phone storage)
                </p>
              </div>
              <Switch
                id="send-posters-view-once"
                checked={sendPostersViewOnce}
                onCheckedChange={setSendPostersViewOnce}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Request Quotas Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Gauge className="h-5 w-5" />
            Request Quotas
          </CardTitle>
          <CardDescription>Limit how many requests each user can make</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="quota-enabled">Enable Quotas</Label>
              <p className="text-sm text-muted-foreground">
                Limit requests per user per time window
              </p>
            </div>
            <Switch id="quota-enabled" checked={quotaEnabled} onCheckedChange={setQuotaEnabled} />
          </div>

          {quotaEnabled && (
            <>
              <div className="space-y-2">
                <Label htmlFor="quota-max">Max Requests Per User</Label>
                <Input
                  id="quota-max"
                  type="number"
                  min={0}
                  max={100}
                  value={quotaGlobalMaxRequests}
                  onChange={(e) =>
                    setQuotaGlobalMaxRequests(
                      Math.max(0, Math.min(100, parseInt(e.target.value) || 0))
                    )
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Set to 0 to block all requests from users without an override
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="quota-window">Time Window</Label>
                <Select
                  value={quotaGlobalWindowType}
                  onValueChange={(v) =>
                    setQuotaGlobalWindowType(v as 'daily' | 'weekly' | 'monthly')
                  }
                >
                  <SelectTrigger id="quota-window">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <Label htmlFor="quota-count-failed">Count Failed Requests</Label>
                  <p className="text-sm text-muted-foreground">
                    Include failed requests toward the quota limit
                  </p>
                </div>
                <Switch
                  id="quota-count-failed"
                  checked={quotaCountFailedRequests}
                  onCheckedChange={setQuotaCountFailedRequests}
                />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Search Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <SearchIcon className="h-5 w-5" />
            Search Settings
          </CardTitle>
          <CardDescription>Configure how search results are ranked and displayed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="search-sort-mode">Search Result Sorting</Label>
            <Select
              value={searchSortMode}
              onValueChange={handleSearchSortModeChange}
              disabled={isSavingSearchSort}
            >
              <SelectTrigger id="search-sort-mode" className="w-full max-w-xs">
                <SelectValue placeholder="Select sort mode" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="relevance">Smart Relevance (Recommended)</SelectItem>
                <SelectItem value="year-desc">Newest First</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-sm text-muted-foreground">
              Smart Relevance prioritizes exact title and year matches over newer partial results.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Import & Export */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5" />
            Import & Export
          </CardTitle>
          <CardDescription>Backup and restore your configuration and data</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-4">
            <div>
              <Button
                variant="outline"
                onClick={handleExportData}
                disabled={isExporting}
                className="flex w-full items-center gap-2 sm:w-auto"
              >
                <Download className="h-4 w-4" />
                {isExporting ? 'Exporting...' : 'Export All Data'}
              </Button>
              <p className="mt-2 text-sm text-muted-foreground">
                Download all your WhatsApp settings, service configurations, and requests as a JSON
                file (v1.0.0)
              </p>
            </div>

            <div>
              <Button
                variant="outline"
                onClick={handleImportClick}
                disabled={isImporting}
                className="flex w-full items-center gap-2 sm:w-auto"
              >
                <Upload className="h-4 w-4" />
                {isImporting ? 'Importing...' : 'Import Data'}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                onChange={handleFileSelect}
                className="hidden"
              />
              <p className="mt-2 text-sm text-muted-foreground">
                Restore data from a previously exported JSON file. Note: API keys must be
                reconfigured manually for security.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* System Information */}
      <Card>
        <CardHeader>
          <CardTitle>System Information</CardTitle>
          <CardDescription>Application version and runtime details</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {systemInfo ? (
            <>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Version</span>
                <span className="font-mono">{systemInfo.version}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Schema Version</span>
                <span className="font-mono">{systemInfo.schemaVersion}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Environment</span>
                <span className="font-mono capitalize">{systemInfo.environment}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Node Version</span>
                <span className="font-mono">{systemInfo.nodeVersion}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Platform</span>
                <span className="font-mono">{systemInfo.platform}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Uptime</span>
                <span className="font-mono">
                  {Math.floor(systemInfo.uptime / 3600)}h{' '}
                  {Math.floor((systemInfo.uptime % 3600) / 60)}m
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Memory (Heap)</span>
                <span className="font-mono">
                  {systemInfo.memoryUsage.heapUsed}MB / {systemInfo.memoryUsage.heapTotal}MB
                </span>
              </div>
            </>
          ) : (
            <div className="py-4 text-center text-muted-foreground">
              Loading system information...
            </div>
          )}
        </CardContent>
      </Card>

      {/* Change Password Dialog */}
      <Dialog open={changePasswordOpen} onOpenChange={setChangePasswordOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Password</DialogTitle>
            <DialogDescription>
              Enter your current password and choose a new password.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="current-password">Current Password</Label>
              <Input
                id="current-password"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-password">New Password</Label>
              <Input
                id="new-password"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Password must be at least 8 characters long.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-password">Confirm New Password</Label>
              <Input
                id="confirm-password"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setChangePasswordOpen(false)}
              disabled={isChangingPassword}
            >
              Cancel
            </Button>
            <Button onClick={handleChangePassword} disabled={isChangingPassword}>
              {isChangingPassword ? 'Changing...' : 'Change Password'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Backup Codes Dialog */}
      <Dialog open={showBackupCodesDialog} onOpenChange={setShowBackupCodesDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Backup Codes</DialogTitle>
            <DialogDescription>
              Enter your current password to view or regenerate your backup codes. New codes will
              invalidate old ones.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {!backupCodes ? (
              <div className="space-y-2">
                <Label htmlFor="backup-codes-password">Current Password</Label>
                <Input
                  id="backup-codes-password"
                  type="password"
                  value={backupCodesPassword}
                  onChange={(e) => setBackupCodesPassword(e.target.value)}
                  placeholder="Enter your current password"
                />
              </div>
            ) : (
              <div className="space-y-4">
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    <strong>Important:</strong> Save these codes securely. Each code can only be
                    used once. Old codes will no longer work after regeneration.
                  </AlertDescription>
                </Alert>
                <div className="grid grid-cols-1 gap-2">
                  {backupCodes.map((code, index) => (
                    <div
                      key={index}
                      className="flex items-center justify-between rounded-md border bg-muted p-3 font-mono text-sm"
                    >
                      <span>
                        {index + 1}. {code}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            {!backupCodes ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => setShowBackupCodesDialog(false)}
                  disabled={isRegeneratingCodes}
                >
                  Cancel
                </Button>
                <Button
                  onClick={async () => {
                    if (!backupCodesPassword) return;
                    setIsRegeneratingCodes(true);
                    try {
                      const response =
                        await setupService.regenerateBackupCodes(backupCodesPassword);
                      if (response.success) {
                        setBackupCodes(response.data.backupCodes);
                        refetchBackupCodesCount();
                        toast({
                          title: 'Backup Codes Regenerated',
                          description: 'Your new backup codes are now available.',
                        });
                      }
                    } catch (error) {
                      const msg =
                        error instanceof Error
                          ? error.message
                          : 'Failed to regenerate backup codes';
                      toast({
                        title: 'Error',
                        description: msg,
                        variant: 'destructive',
                      });
                    } finally {
                      setIsRegeneratingCodes(false);
                    }
                  }}
                  disabled={!backupCodesPassword || isRegeneratingCodes}
                >
                  {isRegeneratingCodes ? 'Generating...' : 'Generate New Codes'}
                </Button>
              </>
            ) : (
              <Button
                onClick={() => {
                  setBackupCodes(null);
                  setBackupCodesPassword('');
                  setShowBackupCodesDialog(false);
                }}
              >
                Done
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Admin Phone Number Dialog */}
      <Dialog open={adminPhoneDialogOpen} onOpenChange={setAdminPhoneDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set Admin Phone Number</DialogTitle>
            <DialogDescription>
              Enter the phone number where you want to receive WhatsApp notifications, or select
              from your contacts.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {/* Select from contacts */}
            <div className="space-y-2">
              <Label>Select from Contacts</Label>
              <Select
                value=""
                onValueChange={async (contactId) => {
                  try {
                    await setPhoneAsync({ contactId: parseInt(contactId, 10) });
                    setAdminPhoneDialogOpen(false);
                    toast({
                      title: 'Phone Number Set',
                      description: 'Admin notification phone number updated from contact.',
                    });
                  } catch {
                    toast({
                      title: 'Error',
                      description: 'Failed to set phone number from contact.',
                      variant: 'destructive',
                    });
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose a contact..." />
                </SelectTrigger>
                <SelectContent>
                  {contacts
                    .filter((c) => c.phoneNumber || c.maskedPhone)
                    .map((contact) => (
                      <SelectItem key={contact.id} value={contact.id.toString()}>
                        {contact.contactName || contact.maskedPhone}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>

            <div className="relative flex items-center">
              <div className="flex-grow border-t border-muted"></div>
              <span className="mx-4 flex-shrink text-sm text-muted-foreground">OR</span>
              <div className="flex-grow border-t border-muted"></div>
            </div>

            {/* Manual entry */}
            <div className="space-y-2">
              <Label>Enter Manually</Label>
              <div className="flex gap-2">
                <Select value={adminCountryCode} onValueChange={setAdminCountryCode}>
                  <SelectTrigger className="w-24">
                    <SelectValue placeholder="+1" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="+1">+1 (US)</SelectItem>
                    <SelectItem value="+44">+44 (UK)</SelectItem>
                    <SelectItem value="+91">+91 (IN)</SelectItem>
                    <SelectItem value="+61">+61 (AU)</SelectItem>
                    <SelectItem value="+49">+49 (DE)</SelectItem>
                    <SelectItem value="+33">+33 (FR)</SelectItem>
                    <SelectItem value="+81">+81 (JP)</SelectItem>
                    <SelectItem value="+86">+86 (CN)</SelectItem>
                    <SelectItem value="+55">+55 (BR)</SelectItem>
                    <SelectItem value="+52">+52 (MX)</SelectItem>
                    <SelectItem value="+34">+34 (ES)</SelectItem>
                    <SelectItem value="+39">+39 (IT)</SelectItem>
                    <SelectItem value="+7">+7 (RU)</SelectItem>
                    <SelectItem value="+82">+82 (KR)</SelectItem>
                    <SelectItem value="+31">+31 (NL)</SelectItem>
                    <SelectItem value="+46">+46 (SE)</SelectItem>
                    <SelectItem value="+41">+41 (CH)</SelectItem>
                    <SelectItem value="+65">+65 (SG)</SelectItem>
                    <SelectItem value="+971">+971 (AE)</SelectItem>
                    <SelectItem value="+966">+966 (SA)</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Phone number"
                  value={adminPhoneNumber}
                  onChange={(e) => setAdminPhoneNumber(e.target.value.replace(/\D/g, ''))}
                  className="flex-1"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Enter phone number without country code (digits only)
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAdminPhoneDialogOpen(false);
                setAdminPhoneNumber('');
              }}
              disabled={isSettingPhone}
            >
              Cancel
            </Button>
            <Button
              onClick={async () => {
                if (!adminPhoneNumber) {
                  toast({
                    title: 'Error',
                    description: 'Please enter a phone number.',
                    variant: 'destructive',
                  });
                  return;
                }
                try {
                  await setPhoneAsync({
                    phoneNumber: adminPhoneNumber,
                    countryCode: adminCountryCode,
                  });
                  setAdminPhoneDialogOpen(false);
                  setAdminPhoneNumber('');
                  toast({
                    title: 'Phone Number Set',
                    description: 'Admin notification phone number updated.',
                  });
                } catch {
                  toast({
                    title: 'Error',
                    description: 'Failed to set phone number.',
                    variant: 'destructive',
                  });
                }
              }}
              disabled={isSettingPhone || !adminPhoneNumber}
            >
              {isSettingPhone ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
