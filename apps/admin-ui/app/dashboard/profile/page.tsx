'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { LanguageSetting } from '@/components/language-switcher';
import { PageHeader } from '@/components/ui/page-header';
import { useDashboard } from '@/lib/dashboard-context';
import { useNotifications } from '@/lib/notifications-context';
import type { UserProfile } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { LOGIN_NOTICE, passwordChangeFollowUp } from '@/lib/session-end';
import { signOutThisTab } from '@/lib/sign-out';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  Eye,
  EyeOff,
  Github,
  KeyRound,
  Link2,
  Loader2,
  Save,
  Unlink,
  User,
  X,
} from 'lucide-react';

export default function ProfilePage() {
  const router = useRouter();
  const { refreshUser } = useDashboard();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const [email, setEmail] = useState('');  // shown only: the sign-in email is not changed here
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  // null: unchanged · '': remove · File: upload on save (to storage; the profile keeps only its URL, #150)
  const [pendingAvatar, setPendingAvatar] = useState<File | '' | null>(null);
  const [saving, setSaving] = useState(false);

  // GitHub linking
  const [githubLinking, setGithubLinking] = useState(false);
  const [githubInput, setGithubInput] = useState('');
  const [githubChecking, setGithubChecking] = useState(false);
  const [githubUnlinking, setGithubUnlinking] = useState(false);

  // Notifications
  const [notifySignIn, setNotifySignIn] = useState(true);
  const [notifyTeamInvite, setNotifyTeamInvite] = useState(true);
  const [savingNotifs, setSavingNotifs] = useState(false);

  // Password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [askTotp, setAskTotp] = useState(false);
  const [notifTab, setNotifTab] = useState<'email' | 'browser'>('email');
  const {
    permission,
    requestPermission,
    browserNotificationsEnabled,
    feedbackNotificationsEnabled,
    setBrowserNotificationsEnabled,
    setFeedbackNotificationsEnabled,
  } = useNotifications();

  useEffect(() => {
    api.auth
      .getProfile()
      .then((p) => {
        setProfile(p);
        setEmail(p.email);
        setAvatarPreview(p.avatarUrl || null);
        setPendingAvatar(null);
        setNotifySignIn(p.notifySignIn);
        setNotifyTeamInvite(p.notifyTeamInvite);
      })
      .catch(() => toast.error('Failed to load profile'))
      .finally(() => setLoading(false));
  }, []);

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Image must be smaller than 2MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setAvatarPreview(dataUrl);
      setPendingAvatar(file);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveAvatar = () => {
    setAvatarPreview(null);
    setPendingAvatar('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const hasProfileChanges =
    profile &&
    pendingAvatar !== null;

  const handleSaveProfile = async () => {
    if (!hasProfileChanges) return;
    setSaving(true);
    try {
      const updates: Record<string, string> = {};
      if (pendingAvatar === '') updates.avatarUrl = '';
      if (pendingAvatar instanceof File) await api.auth.uploadAvatar(pendingAvatar);

      const updated = await api.auth.updateProfile(updates);
      setProfile(updated);
      setAvatarPreview(updated.avatarUrl || null);
      setPendingAvatar(null);
      refreshUser();
      toast.success('Profile updated');
    } catch (err: any) {
      toast.error(err.message || 'Failed to update profile');
    } finally {
      setSaving(false);
    }
  };

  const handleLinkGitHub = async () => {
    const gh = githubInput.trim();
    if (!gh) {
      toast.error('Enter a GitHub username');
      return;
    }
    setGithubChecking(true);
    try {
      const res = await fetch(`https://api.github.com/users/${encodeURIComponent(gh)}`);
      if (!res.ok) {
        toast.error(`GitHub user "${gh}" not found`);
        return;
      }
      const updated = await api.auth.updateProfile({ githubUsername: gh });
      setProfile(updated);
      setGithubLinking(false);
      setGithubInput('');
      toast.success(`GitHub account "${gh}" linked`);
    } catch (err: any) {
      toast.error(err.message || 'Failed to link GitHub');
    } finally {
      setGithubChecking(false);
    }
  };

  const handleUnlinkGitHub = async () => {
    setGithubUnlinking(true);
    try {
      const updated = await api.auth.updateProfile({ githubUsername: '' });
      setProfile(updated);
      toast.success('GitHub account unlinked');
    } catch (err: any) {
      toast.error(err.message || 'Failed to unlink GitHub');
    } finally {
      setGithubUnlinking(false);
    }
  };

  const hasNotifChanges =
    profile &&
    (notifySignIn !== profile.notifySignIn ||
      notifyTeamInvite !== profile.notifyTeamInvite);

  const handleSaveNotifications = async () => {
    if (!hasNotifChanges) return;
    setSavingNotifs(true);
    try {
      const updates: { notifySignIn?: boolean; notifyTeamInvite?: boolean } = {};
      if (notifySignIn !== profile!.notifySignIn) updates.notifySignIn = notifySignIn;
      if (notifyTeamInvite !== profile!.notifyTeamInvite) updates.notifyTeamInvite = notifyTeamInvite;
      const updated = await api.auth.updateProfile(updates);
      setProfile(updated);
      toast.success('Notification preferences saved');
    } catch (err: any) {
      toast.error(err.message || 'Failed to save');
    } finally {
      setSavingNotifs(false);
    }
  };

  const needsCurrentPassword = profile?.forcePasswordChange !== true && profile?.hasPassword !== false;
  const needsTotp = needsCurrentPassword && (askTotp || profile?.mfaEnrolled === true);

  const handleChangePassword = async () => {
    if (needsCurrentPassword && !currentPassword) {
      toast.error('Enter your current password');
      return;
    }
    if (needsTotp && !/^\d{6,8}$/.test(totpCode.trim())) {
      toast.error('Enter the code from your authenticator app');
      return;
    }
    if (newPassword.length < 8) {
      toast.error('Password must be at least 8 characters and include uppercase, lowercase, number, and special character.');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    setChangingPassword(true);
    try {
      const next = passwordChangeFollowUp(
        await api.auth.changePassword(newPassword, false, {
          currentPassword: needsCurrentPassword ? currentPassword : undefined,
          totp: needsTotp ? totpCode.trim() : undefined,
        }),
      );
      if (next.signOut) {
        signOutThisTab(LOGIN_NOTICE.passwordChanged);
        return;
      }
      if (next.warning) {
        toast.success('Password changed');
        toast.warning(next.warning);
      } else {
        toast.success('Password changed. Your other devices are signed out.');
      }
      setCurrentPassword('');
      setTotpCode('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      if (err?.code === 'TOTP_REQUIRED') setAskTotp(true);
      toast.error(err.message || 'Failed to change password');
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        Profile not found
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader title="Profile Settings" description="Manage your account settings and preferences" />

      {/* Profile Information */}
      <div className="rounded-lg border bg-card p-6 space-y-6">
        <div className="flex items-center gap-2 text-sm font-medium">
          <User className="h-4 w-4" />
          Profile Information
        </div>

        {/* Avatar */}
        <div className="flex items-center gap-5">
          <div className="relative">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-muted ring-2 ring-border">
              {avatarPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatarPreview} alt="Avatar" className="h-full w-full object-cover" />
              ) : (
                <User className="h-8 w-8 text-primary" />
              )}
            </div>
            <button aria-label="Change profile photo"
              onClick={() => fileInputRef.current?.click()}
              className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">Profile Photo</p>
            <p className="text-xs text-muted-foreground">JPG, PNG or GIF. Max 2MB.</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => fileInputRef.current?.click()}>
                Upload
              </Button>
              {avatarPreview && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-destructive hover:text-destructive"
                  onClick={handleRemoveAvatar}
                >
                  <X className="mr-1 h-3 w-3" />
                  Remove
                </Button>
              )}
            </div>
          </div>
          <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarFileChange} />
        </div>

        <Separator />

        {/* Email */}
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            value={email}
            readOnly
            aria-describedby="email-hint"
            className="bg-muted/50 text-muted-foreground"
          />
          <p id="email-hint" className="text-xs text-muted-foreground">Your sign-in email address cannot be changed here.</p>
        </div>

        <div className="flex items-center justify-between">
          <Badge variant="secondary" className="text-xs">{profile.role}</Badge>
          <Button onClick={handleSaveProfile} disabled={!hasProfileChanges || saving} size="sm">
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            Save Changes
          </Button>
        </div>
      </div>

      {/* GitHub Account */}
      <div className="rounded-lg border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Github className="h-4 w-4" />
          GitHub Account
        </div>

        {profile.githubUsername ? (
          <div className="flex items-center justify-between rounded-md border bg-muted/30 p-4">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://github.com/${profile.githubUsername}.png?size=80`}
                alt={profile.githubUsername}
                className="h-10 w-10 rounded-full ring-2 ring-border"
              />
              <div>
                <a
                  href={`https://github.com/${profile.githubUsername}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-medium hover:underline flex items-center gap-1"
                >
                  {profile.githubUsername}
                  <Github className="h-3 w-3" />
                </a>
                <p className="text-xs text-muted-foreground">Connected</p>
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={handleUnlinkGitHub}
              disabled={githubUnlinking}
            >
              {githubUnlinking ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Unlink className="mr-1.5 h-3.5 w-3.5" />}
              Unlink
            </Button>
          </div>
        ) : githubLinking ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Enter your GitHub username to link your account.
            </p>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                  github.com/
                </span>
                <Input
                  value={githubInput}
                  onChange={(e) => setGithubInput(e.target.value)}
                  placeholder="username"
                  className="pl-[96px]"
                  onKeyDown={(e) => e.key === 'Enter' && handleLinkGitHub()}
                />
              </div>
              <Button onClick={handleLinkGitHub} disabled={githubChecking || !githubInput.trim()} size="sm">
                {githubChecking ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
                Link
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { setGithubLinking(false); setGithubInput(''); }}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-md border border-dashed p-4">
            <div>
              <p className="text-sm font-medium">No GitHub account linked</p>
              <p className="text-xs text-muted-foreground">Link your GitHub to show on your profile</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setGithubLinking(true)}>
              <Link2 className="mr-1.5 h-3.5 w-3.5" />
              Link GitHub
            </Button>
          </div>
        )}
      </div>

      <LanguageSetting />

      {/* Notification Settings */}
      <div className="rounded-lg border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Bell className="h-4 w-4" />
          Notifications
        </div>
        <div className="inline-flex rounded-md border p-1">
          <button
            type="button"
            onClick={() => setNotifTab('email')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              notifTab === 'email' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Email Notifications
          </button>
          <button
            type="button"
            onClick={() => setNotifTab('browser')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              notifTab === 'browser' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Browser Notifications
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {notifTab === 'email'
            ? 'Choose which email notifications you want to receive.'
            : 'Choose which in-app/browser notifications you want to receive. These settings are personal for your own account.'}
        </p>

        {notifTab === 'email' ? (
          <>
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-md border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Sign-in alerts</p>
                  <p className="text-xs text-muted-foreground">
                    Get notified when someone signs in to your account
                  </p>
                </div>
                <button role="switch" aria-checked={notifySignIn} aria-label="Sign-in notification emails"
                  onClick={() => setNotifySignIn(!notifySignIn)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out ${
                    notifySignIn ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                      notifySignIn ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    } mt-[2px]`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between rounded-md border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Team invitations</p>
                  <p className="text-xs text-muted-foreground">
                    Get notified when you are invited to a team
                  </p>
                </div>
                <button role="switch" aria-checked={notifyTeamInvite} aria-label="Team invitation emails"
                  onClick={() => setNotifyTeamInvite(!notifyTeamInvite)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out ${
                    notifyTeamInvite ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                      notifyTeamInvite ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    } mt-[2px]`}
                  />
                </button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button onClick={handleSaveNotifications} disabled={!hasNotifChanges || savingNotifs} size="sm">
                {savingNotifs ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                Save Preferences
              </Button>
            </div>
          </>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-md border px-4 py-3">
              <div>
                <p className="text-sm font-medium">Allow browser pop-up notifications</p>
                <p className="text-xs text-muted-foreground">
                  Permission: {permission}. {permission !== 'granted' ? 'Enable permission to receive browser pop-ups.' : 'Browser pop-ups are available.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {permission !== 'granted' && permission !== 'unsupported' && (
                  <Button size="sm" variant="outline" onClick={() => void requestPermission()}>
                    Enable
                  </Button>
                )}
                <button role="switch" aria-checked={browserNotificationsEnabled} aria-label="Browser notifications"
                  onClick={() => setBrowserNotificationsEnabled(!browserNotificationsEnabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out ${
                    browserNotificationsEnabled ? 'bg-primary' : 'bg-muted'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                      browserNotificationsEnabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    } mt-[2px]`}
                  />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-md border px-4 py-3">
              <div>
                <p className="text-sm font-medium">Feedback updates from other users</p>
                <p className="text-xs text-muted-foreground">
                  Notify me when another user comments or changes my feedback.
                </p>
              </div>
              <button role="switch" aria-checked={feedbackNotificationsEnabled} aria-label="Feedback notifications"
                onClick={() => setFeedbackNotificationsEnabled(!feedbackNotificationsEnabled)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out ${
                  feedbackNotificationsEnabled ? 'bg-primary' : 'bg-muted'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                    feedbackNotificationsEnabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  } mt-[2px]`}
                />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Change Password */}
      <div className="rounded-lg border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <KeyRound className="h-4 w-4" />
          Change Password
        </div>
        <p className="text-xs text-muted-foreground">
          Enter your current password first, then set a new password (minimum 8 characters, with uppercase, lowercase, number, and special character).
        </p>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="current-pw">Current Password</Label>
            <div className="relative">
              <Input
                id="current-pw"
                type={showCurrentPw ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="pr-10"
              />
              <button aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'}
                type="button"
                onClick={() => setShowCurrentPw(!showCurrentPw)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showCurrentPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          {needsTotp && (
            <div className="space-y-2">
              <Label htmlFor="current-pw-totp">Authenticator code</Label>
              <Input
                id="current-pw-totp"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="6-digit code"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
            </div>
          )}

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="new-pw">New Password</Label>
              <div className="relative">
                <Input
                  id="new-pw"
                  type={showNewPw ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 chars + uppercase/lowercase/number/special"
                  className="pr-10"
                />
                <button aria-label={showNewPw ? 'Hide new password' : 'Show new password'}
                  type="button"
                  onClick={() => setShowNewPw(!showNewPw)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-pw">Confirm New Password</Label>
              <div className="relative">
                <Input
                  id="confirm-pw"
                  type={showConfirmPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  className="pr-10"
                />
                <button aria-label={showConfirmPw ? 'Hide password confirmation' : 'Show password confirmation'}
                  type="button"
                  onClick={() => setShowConfirmPw(!showConfirmPw)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showConfirmPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>
          {newPassword && confirmPassword && newPassword !== confirmPassword && (
            <p className="text-xs text-destructive">Passwords do not match</p>
          )}
        </div>

        <div className="flex justify-end">
          <Button
            onClick={handleChangePassword}
            disabled={
              changingPassword ||
              (needsCurrentPassword && !currentPassword) ||
              newPassword.length < 8 ||
              newPassword !== confirmPassword
            }
            size="sm"
          >
            {changingPassword ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <KeyRound className="mr-1.5 h-3.5 w-3.5" />}
            Change Password
          </Button>
        </div>
      </div>
    </div>
  );
}
