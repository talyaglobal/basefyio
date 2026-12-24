'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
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
import { passwordChangeFollowUp, passwordChangedNotice } from '@/lib/session-end';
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
  const t = useTranslations('profile.page');
  const tInfo = useTranslations('profile.info');
  const tGitHub = useTranslations('profile.github');
  const tNotifications = useTranslations('profile.notifications');
  const tPassword = useTranslations('profile.password');
  const tSharedSessions = useTranslations('common.sessions');
  const tErrors = useTranslations('errors');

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
      .catch(() => toast.error(t('loadFailed')))
      .finally(() => setLoading(false));
  }, []);

  const handleAvatarFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error(tInfo('notImage'));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error(tInfo('imageTooLarge'));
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
      toast.success(tInfo('updated'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tInfo('updateFailed') }));
    } finally {
      setSaving(false);
    }
  };

  const handleLinkGitHub = async () => {
    const gh = githubInput.trim();
    if (!gh) {
      toast.error(tGitHub('enterUsername'));
      return;
    }
    setGithubChecking(true);
    try {
      const res = await fetch(`https://api.github.com/users/${encodeURIComponent(gh)}`);
      if (!res.ok) {
        toast.error(tGitHub('notFound', { name: gh }));
        return;
      }
      const updated = await api.auth.updateProfile({ githubUsername: gh });
      setProfile(updated);
      setGithubLinking(false);
      setGithubInput('');
      toast.success(tGitHub('linked', { name: gh }));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tGitHub('linkFailed') }));
    } finally {
      setGithubChecking(false);
    }
  };

  const handleUnlinkGitHub = async () => {
    setGithubUnlinking(true);
    try {
      const updated = await api.auth.updateProfile({ githubUsername: '' });
      setProfile(updated);
      toast.success(tGitHub('unlinked'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tGitHub('unlinkFailed') }));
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
      toast.success(tNotifications('saved'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tNotifications('saveFailed') }));
    } finally {
      setSavingNotifs(false);
    }
  };

  const needsCurrentPassword = profile?.forcePasswordChange !== true && profile?.hasPassword !== false;
  const needsTotp = needsCurrentPassword && (askTotp || profile?.mfaEnrolled === true);

  const handleChangePassword = async () => {
    if (needsCurrentPassword && !currentPassword) {
      toast.error(tPassword('enterCurrent'));
      return;
    }
    if (needsTotp && !/^\d{6,8}$/.test(totpCode.trim())) {
      toast.error(tPassword('enterTotp'));
      return;
    }
    if (newPassword.length < 8) {
      toast.error(tPassword('tooShort'));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(tPassword('mismatch'));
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
        signOutThisTab(passwordChangedNotice(next));
        return;
      }
      if (next.warning) {
        toast.success(tPassword('changed'));
        toast.warning(tSharedSessions('othersNotEnded'));
      } else {
        toast.success(tPassword('changedAll'));
      }
      setCurrentPassword('');
      setTotpCode('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      if (err?.code === 'TOTP_REQUIRED') setAskTotp(true);
      toast.error(errorText(err, tErrors, { fallback: tPassword('failed') }));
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
        {t('notFound')}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader title={t('title')} description={t('description')} />

      {/* Profile Information */}
      <div className="rounded-lg border bg-card p-6 space-y-6">
        <div className="flex items-center gap-2 text-sm font-medium">
          <User className="h-4 w-4" />
          {tInfo('title')}
        </div>

        {/* Avatar */}
        <div className="flex items-center gap-5">
          <div className="relative">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-muted ring-2 ring-border">
              {avatarPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatarPreview} alt={tInfo('avatarAlt')} className="h-full w-full object-cover" />
              ) : (
                <User className="h-8 w-8 text-primary" />
              )}
            </div>
            <button aria-label={tInfo('changePhoto')}
              onClick={() => fileInputRef.current?.click()}
              className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              <Camera className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">{tInfo('photo')}</p>
            <p className="text-xs text-muted-foreground">{tInfo('photoHint')}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => fileInputRef.current?.click()}>
                {tInfo('upload')}
              </Button>
              {avatarPreview && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-destructive hover:text-destructive"
                  onClick={handleRemoveAvatar}
                >
                  <X className="mr-1 h-3 w-3" />
                  {tInfo('removePhoto')}
                </Button>
              )}
            </div>
          </div>
          <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarFileChange} />
        </div>

        <Separator />

        {/* Email */}
        <div className="space-y-2">
          <Label htmlFor="email">{tInfo('email')}</Label>
          <Input
            id="email"
            type="email"
            value={email}
            readOnly
            aria-describedby="email-hint"
            className="bg-muted/50 text-muted-foreground"
          />
          <p id="email-hint" className="text-xs text-muted-foreground">{tInfo('emailHint')}</p>
        </div>

        <div className="flex items-center justify-between">
          <Badge variant="secondary" className="text-xs">{profile.role}</Badge>
          <Button onClick={handleSaveProfile} disabled={!hasProfileChanges || saving} size="sm">
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            {tInfo('save')}
          </Button>
        </div>
      </div>

      {/* GitHub Account */}
      <div className="rounded-lg border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Github className="h-4 w-4" />
          {tGitHub('title')}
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
                <p className="text-xs text-muted-foreground">{tGitHub('connected')}</p>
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
              {tGitHub('unlink')}
            </Button>
          </div>
        ) : githubLinking ? (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {tGitHub('enterHint')}
            </p>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                  {/* i18n-lint-disable-next-line -- an address */}
                  github.com/
                </span>
                <Input
                  value={githubInput}
                  onChange={(e) => setGithubInput(e.target.value)}
                  placeholder={tGitHub('username')}
                  className="pl-[96px]"
                  onKeyDown={(e) => e.key === 'Enter' && handleLinkGitHub()}
                />
              </div>
              <Button onClick={handleLinkGitHub} disabled={githubChecking || !githubInput.trim()} size="sm">
                {githubChecking ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}
                {tGitHub('link')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => { setGithubLinking(false); setGithubInput(''); }}>
                {tGitHub('cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-md border border-dashed p-4">
            <div>
              <p className="text-sm font-medium">{tGitHub('none')}</p>
              <p className="text-xs text-muted-foreground">{tGitHub('noneHint')}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => setGithubLinking(true)}>
              <Link2 className="mr-1.5 h-3.5 w-3.5" />
              {tGitHub('linkGitHub')}
            </Button>
          </div>
        )}
      </div>

      <LanguageSetting />

      {/* Notification Settings */}
      <div className="rounded-lg border bg-card p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Bell className="h-4 w-4" />
          {tNotifications('title')}
        </div>
        <div className="inline-flex rounded-md border p-1">
          <button
            type="button"
            onClick={() => setNotifTab('email')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              notifTab === 'email' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {tNotifications('emailTab')}
          </button>
          <button
            type="button"
            onClick={() => setNotifTab('browser')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              notifTab === 'browser' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {tNotifications('browserTab')}
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          {notifTab === 'email'
            ? tNotifications('emailDescription')
            : tNotifications('browserDescription')}
        </p>

        {notifTab === 'email' ? (
          <>
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-md border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">{tNotifications('signIn')}</p>
                  <p className="text-xs text-muted-foreground">
                    {tNotifications('signInHint')}
                  </p>
                </div>
                <button role="switch" aria-checked={notifySignIn} aria-label={tNotifications('signInSwitch')}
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
                  <p className="text-sm font-medium">{tNotifications('invites')}</p>
                  <p className="text-xs text-muted-foreground">
                    {tNotifications('invitesHint')}
                  </p>
                </div>
                <button role="switch" aria-checked={notifyTeamInvite} aria-label={tNotifications('invitesSwitch')}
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
                {tNotifications('save')}
              </Button>
            </div>
          </>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-md border px-4 py-3">
              <div>
                <p className="text-sm font-medium">{tNotifications('popups')}</p>
                <p className="text-xs text-muted-foreground">
                  {permission !== 'granted' ? tNotifications('permissionMissing', { state: permission }) : tNotifications('permissionGranted')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {permission !== 'granted' && permission !== 'unsupported' && (
                  <Button size="sm" variant="outline" onClick={() => void requestPermission()}>
                    {tNotifications('enable')}
                  </Button>
                )}
                <button role="switch" aria-checked={browserNotificationsEnabled} aria-label={tNotifications('browserSwitch')}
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
                <p className="text-sm font-medium">{tNotifications('feedback')}</p>
                <p className="text-xs text-muted-foreground">
                  {tNotifications('feedbackHint')}
                </p>
              </div>
              <button role="switch" aria-checked={feedbackNotificationsEnabled} aria-label={tNotifications('feedbackSwitch')}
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
          {tPassword('title')}
        </div>
        <p className="text-xs text-muted-foreground">
          {tPassword('rules')}
        </p>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="current-pw">{tPassword('current')}</Label>
            <div className="relative">
              <Input
                id="current-pw"
                type={showCurrentPw ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={tPassword('currentPlaceholder')}
                className="pr-10"
              />
              <button aria-label={showCurrentPw ? tPassword('hideCurrent') : tPassword('showCurrent')}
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
              <Label htmlFor="current-pw-totp">{tPassword('totp')}</Label>
              <Input
                id="current-pw-totp"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder={tPassword('totpPlaceholder')}
                inputMode="numeric"
                autoComplete="one-time-code"
              />
            </div>
          )}

          <Separator />

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="new-pw">{tPassword('new')}</Label>
              <div className="relative">
                <Input
                  id="new-pw"
                  type={showNewPw ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={tPassword('newPlaceholder')}
                  className="pr-10"
                />
                <button aria-label={showNewPw ? tPassword('hideNew') : tPassword('showNew')}
                  type="button"
                  onClick={() => setShowNewPw(!showNewPw)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-pw">{tPassword('confirm')}</Label>
              <div className="relative">
                <Input
                  id="confirm-pw"
                  type={showConfirmPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={tPassword('confirmPlaceholder')}
                  className="pr-10"
                />
                <button aria-label={showConfirmPw ? tPassword('hideConfirm') : tPassword('showConfirm')}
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
            <p className="text-xs text-destructive">{tPassword('mismatch')}</p>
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
            {tPassword('submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
