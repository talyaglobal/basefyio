'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import Cookies from 'js-cookie';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/page-header';
import { useDashboard } from '@/lib/dashboard-context';
import { useTourPrefs } from '@/lib/tour-prefs';
import type { UserProfile } from '@/lib/types';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DownloadMyData } from '@/components/download-my-data';
import { passwordChangeFollowUp, passwordChangedNotice, signedOutEverywhereNotice } from '@/lib/session-end';
import { signOutThisTab } from '@/lib/sign-out';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import {
  ArrowLeft,
  Bell,
  BellRing,
  Camera,
  Check,
  Compass,
  Eye,
  EyeOff,
  Github,
  KeyRound,
  Laptop,
  Link2,
  Loader2,
  LogOut,
  RotateCcw,
  Save,
  Unlink,
  User,
  X,
} from 'lucide-react';

export default function AccountPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { refreshUser, refreshProfile } = useDashboard();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tourPrefs = useTourPrefs();
  const [savingTours, setSavingTours] = useState<null | 'auto' | 'reset'>(null);
  const t = useTranslations('account.page');
  const tInfo = useTranslations('account.info');
  const tPlatformRole = useTranslations('account.platformRole');
  const tEmails = useTranslations('account.emails');
  const tBrowser = useTranslations('account.browser');
  const tTours = useTranslations('account.tours');
  const tSecurity = useTranslations('account.security');
  const tPassword = useTranslations('account.password');
  const tSessions = useTranslations('account.sessions');
  const tSharedSessions = useTranslations('common.sessions');
  const tErrors = useTranslations('errors');

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const [email, setEmail] = useState('');  // shown only: the sign-in email is not changed here
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [pendingAvatarDataUrl, setPendingAvatarDataUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [githubLinking, setGithubLinking] = useState(false);
  const [githubInput, setGithubInput] = useState('');
  const [githubChecking, setGithubChecking] = useState(false);
  const [githubUnlinking, setGithubUnlinking] = useState(false);

  const [notifySignIn, setNotifySignIn] = useState(true);
  const [notifySignInNewDevice, setNotifySignInNewDevice] = useState(false);
  const [notifyTeamInvite, setNotifyTeamInvite] = useState(true);
  const [notifyBrowserPush, setNotifyBrowserPush] = useState(false);
  const [browserPermission, setBrowserPermission] = useState<
    'default' | 'granted' | 'denied' | 'unsupported'
  >('unsupported');
  const [savingNotifs, setSavingNotifs] = useState(false);
  // Product news mail: saved on its own endpoint the moment it is switched. Null until loaded.
  const [productNews, setProductNews] = useState<boolean | null>(null);
  const [savingProductNews, setSavingProductNews] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  // Set when the server asks for a proof the loaded profile did not announce.
  const [askCurrentPassword, setAskCurrentPassword] = useState(false);
  const [askTotp, setAskTotp] = useState(false);
  const [signingOutEverywhere, setSigningOutEverywhere] = useState(false);
  const forcePasswordChange = searchParams.get('forcePasswordChange') === '1';

  useEffect(() => {
    if (typeof window !== 'undefined') {
      if ('Notification' in window) {
        setBrowserPermission(Notification.permission);
      } else {
        setBrowserPermission('unsupported');
      }
    }
    api.auth
      .getProfile()
      .then((p) => {
        setProfile(p);
        setEmail(p.email);
        setFirstName(p.firstName ?? '');
        setLastName(p.lastName ?? '');
        setAvatarPreview(p.avatarUrl || null);
        setPendingAvatarDataUrl(null);
        setNotifySignIn(p.notifySignIn);
        setNotifySignInNewDevice(p.notifySignInNewDevice ?? false);
        setNotifyTeamInvite(p.notifyTeamInvite);
        setNotifyBrowserPush(p.notifyBrowserPush ?? false);
      })
      .catch(() => toast.error(t('loadFailed')))
      .finally(() => setLoading(false));
    api.auth
      .getProductNews()
      .then((r) => setProductNews(r.productNews))
      .catch(() => setProductNews(null));
  }, []);

  const handleToggleProductNews = async () => {
    if (productNews === null || savingProductNews) return;
    const next = !productNews;
    setSavingProductNews(true);
    try {
      const r = await api.auth.setProductNews(next);
      setProductNews(r.productNews);
      toast.success(r.productNews ? tEmails('productNewsOn') : tEmails('productNewsOff'));
    } catch {
      toast.error(tEmails('productNewsFailed'));
    } finally {
      setSavingProductNews(false);
    }
  };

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
      setPendingAvatarDataUrl(dataUrl);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveAvatar = () => {
    setAvatarPreview(null);
    setPendingAvatarDataUrl('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const hasProfileChanges =
    profile &&
    (firstName.trim() !== (profile.firstName ?? '') ||
      lastName.trim() !== (profile.lastName ?? '') ||
      pendingAvatarDataUrl !== null);
  const authProvider = profile?.authProvider ?? 'local';
  const signOnMethod = profile?.signOnMethod ?? authProvider;
  const isExternalAuth = signOnMethod !== 'local';
  const canEditIdentity = !isExternalAuth || forcePasswordChange;
  // Name fields that came from the identity provider are read only; an empty one stays editable.
  const firstNameLocked = isExternalAuth && !canEditIdentity && Boolean(profile?.firstName);
  const lastNameLocked = isExternalAuth && !canEditIdentity && Boolean(profile?.lastName);
  const providerLabel =
    ({ google: 'Google', github: 'GitHub' } as Record<string, string>)[signOnMethod] ?? signOnMethod;
  // Both flags exist on the profile; the sign-in email setting is one choice of three.
  const signInMode: 'never' | 'newDevice' | 'every' = notifySignIn
    ? 'every'
    : notifySignInNewDevice
      ? 'newDevice'
      : 'never';
  const setSignInMode = (mode: 'never' | 'newDevice' | 'every') => {
    setNotifySignIn(mode === 'every');
    setNotifySignInNewDevice(mode === 'newDevice');
  };
  const handleSaveProfile = async () => {
    if (!hasProfileChanges) return;
    if (!firstName.trim() && profile?.firstName) {
      toast.error(tInfo('firstNameRequired'));
      return;
    }
    setSaving(true);
    try {
      const updates: Record<string, string | boolean> = {};
      const fn = firstName.trim();
      const ln = lastName.trim();
      if (fn !== (profile!.firstName ?? '')) updates.firstName = fn;
      if (ln !== (profile!.lastName ?? '')) updates.lastName = ln;
      if (pendingAvatarDataUrl !== null) updates.avatarUrl = pendingAvatarDataUrl;
      const updated = await api.auth.updateProfile(updates);
      setProfile(updated);
      setAvatarPreview(updated.avatarUrl || null);
      setPendingAvatarDataUrl(null);
      setFirstName(updated.firstName ?? '');
      setLastName(updated.lastName ?? '');
      refreshUser();
      refreshProfile();
      toast.success(tInfo('updated'));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tInfo('updateFailed') }));
    } finally {
      setSaving(false);
    }
  };

  const hasNotifChanges =
    profile &&
    (notifySignIn !== profile.notifySignIn ||
      notifySignInNewDevice !== (profile.notifySignInNewDevice ?? false) ||
      notifyTeamInvite !== profile.notifyTeamInvite ||
      notifyBrowserPush !== (profile.notifyBrowserPush ?? false));

  const handleSaveNotifications = async () => {
    if (!hasNotifChanges) return;
    setSavingNotifs(true);
    try {
      const updates: {
        notifySignIn?: boolean;
        notifySignInNewDevice?: boolean;
        notifyTeamInvite?: boolean;
        notifyBrowserPush?: boolean;
      } = {};
      if (notifySignIn !== profile!.notifySignIn) updates.notifySignIn = notifySignIn;
      if (notifySignInNewDevice !== (profile!.notifySignInNewDevice ?? false)) {
        updates.notifySignInNewDevice = notifySignInNewDevice;
      }
      if (notifyTeamInvite !== profile!.notifyTeamInvite) updates.notifyTeamInvite = notifyTeamInvite;
      if (notifyBrowserPush !== (profile!.notifyBrowserPush ?? false)) {
        updates.notifyBrowserPush = notifyBrowserPush;
      }
      const updated = await api.auth.updateProfile(updates);
      setProfile(updated);
      toast.success(tBrowser('saved'));
      refreshProfile();
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tBrowser('saveFailed') }));
    } finally {
      setSavingNotifs(false);
    }
  };

  const requestBrowserPermission = async (): Promise<boolean> => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setBrowserPermission('unsupported');
      toast.error(tBrowser('unsupported'));
      return false;
    }
    const next = await Notification.requestPermission();
    setBrowserPermission(next);
    if (next !== 'granted') {
      toast.error(tBrowser('notGranted'));
      return false;
    }
    return true;
  };

  const handleToggleBrowserPush = async () => {
    if (notifyBrowserPush) {
      setNotifyBrowserPush(false);
      return;
    }
    if (browserPermission === 'granted') {
      setNotifyBrowserPush(true);
      return;
    }
    const granted = await requestBrowserPermission();
    if (granted) {
      setNotifyBrowserPush(true);
      toast.success(tBrowser('enabled'));
    }
  };

  const handleSendBrowserTest = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      toast.error(tBrowser('unsupported'));
      return;
    }
    if (Notification.permission !== 'granted') {
      const granted = await requestBrowserPermission();
      if (!granted) return;
    }
    new Notification('basefyio', {
      body: tBrowser('testBody'),
      tag: 'basefyio-browser-notification-test',
    });
    toast.success(tBrowser('testSent'));
  };

  // An administrator's forced reset and an account without a password need no current password.
  const needsCurrentPassword =
    askCurrentPassword || (profile?.forcePasswordChange !== true && profile?.hasPassword !== false);
  const needsTotp = needsCurrentPassword && (askTotp || profile?.mfaEnrolled === true);

  const handleChangePassword = async () => {
    if (isExternalAuth) {
      toast.error(tPassword('external', { provider: providerLabel }));
      return;
    }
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
      const result = await api.auth.changePassword(newPassword, isExternalAuth && canEditIdentity, {
        currentPassword: needsCurrentPassword ? currentPassword : undefined,
        totp: needsTotp ? totpCode.trim() : undefined,
      });
      Cookies.remove('basefyio_force_password_change', { path: '/' });
      const next = passwordChangeFollowUp(result);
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
      if (forcePasswordChange) {
        router.replace('/dashboard');
      }
    } catch (err: any) {
      if (err?.code === 'CURRENT_PASSWORD_REQUIRED') setAskCurrentPassword(true);
      if (err?.code === 'TOTP_REQUIRED') setAskTotp(true);
      toast.error(errorText(err, tErrors, { fallback: tPassword('failed') }));
    } finally {
      setChangingPassword(false);
    }
  };

  const handleSignOutEverywhere = async () => {
    const ok = await confirmDialog({
      title: tSessions('confirmTitle'),
      description: tSessions('confirmDescription'),
      confirmText: tSessions('confirm'),
      destructive: true,
    });
    if (!ok) return;
    setSigningOutEverywhere(true);
    try {
      signOutThisTab(signedOutEverywhereNotice(await api.auth.logoutAll()));
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: tSessions('failed') }));
      setSigningOutEverywhere(false);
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

      <div className="rounded-lg border bg-card p-6 space-y-6">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <User className="h-4 w-4" />
          {tInfo('title')}
        </h2>

        <div className="flex items-center gap-5" data-tour="account-photo">
          <div className="relative">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full bg-muted ring-2 ring-border">
              {avatarPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={avatarPreview} alt={tInfo('avatarAlt')} className="h-full w-full object-cover" />
              ) : (
                <User className="h-8 w-8 text-primary" />
              )}
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label={tInfo('changePhoto')}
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

        <div className="space-y-2">
          <Label htmlFor="account-email">{tInfo('email')}</Label>
          <Input
            id="account-email"
            type="email"
            value={email}
            readOnly
            aria-describedby="account-email-hint"
            className="bg-muted/50 text-muted-foreground"
          />
          <p id="account-email-hint" className="text-xs text-muted-foreground">
            {tInfo('emailHint')}
          </p>
        </div>
        {isExternalAuth && !canEditIdentity && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-info-border bg-info-subtle px-3.5 py-2.5 text-xs text-info-text">
            <span>
              {tInfo('managedBy', { provider: providerLabel })}
            </span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2" data-tour="account-name">
          <div className="space-y-2">
            <Label htmlFor="account-first">{tInfo('firstName')}{' '}<span className="text-destructive" aria-hidden>*</span></Label>
            <Input
              id="account-first"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              placeholder={tInfo('firstName')}
              readOnly={firstNameLocked}
              aria-readonly={firstNameLocked || undefined}
              className={firstNameLocked ? 'bg-muted/50 text-muted-foreground' : undefined}
              required
              autoComplete="given-name"
              maxLength={100}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="account-last">{tInfo('lastName')}</Label>
            <Input
              id="account-last"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              placeholder={tInfo('lastName')}
              readOnly={lastNameLocked}
              aria-readonly={lastNameLocked || undefined}
              className={lastNameLocked ? 'bg-muted/50 text-muted-foreground' : undefined}
              autoComplete="family-name"
              maxLength={100}
            />
          </div>
        </div>

        <div className="flex items-center justify-between">
          {/* Labelled, so the role and sign-in method under the name fields are not read as their values (#341). */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              {tInfo('platformRole')}
              <Badge variant="secondary" className="text-xs">{tPlatformRole.has(profile.role as 'USER') ? tPlatformRole(profile.role as 'USER') : profile.role.charAt(0) + profile.role.slice(1).toLowerCase()}</Badge>
            </span>
            <span className="flex items-center gap-1.5">
              {tInfo('signsInWith')}
              <Badge variant="outline" className="text-xs">{providerLabel === 'local' ? tInfo('emailAndPassword') : providerLabel}</Badge>
            </span>
          </div>
          <Button onClick={handleSaveProfile} disabled={!hasProfileChanges || saving} size="sm" data-tour="account-save">
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            {tInfo('save')}
          </Button>
        </div>
      </div>

       {/* <div className="rounded-lg border bg-card p-6 space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <Github className="h-4 w-4" />
          GitHub account
        </h2>

        {profile.githubUsername ? (
          <div className="flex items-center justify-between rounded-md border bg-muted/30 p-4">
            <div className="flex items-center gap-3">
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
      </div> */}

      <div className="rounded-lg border bg-card p-6 space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <Bell className="h-4 w-4" />
          {tEmails('title')}
        </h2>
        <p className="text-xs text-muted-foreground">
          {tEmails('description')}
        </p>

        <div className="space-y-3">
          <fieldset className="space-y-2 rounded-md border px-4 py-3" data-tour="account-signin-emails">
            <legend className="px-1 text-sm font-medium">{tEmails('signIn')}</legend>
            {(['never', 'newDevice', 'every'] as const).map((value) => (
              <label key={value} className="flex cursor-pointer items-start gap-3 py-1">
                <input
                  type="radio"
                  name="sign-in-emails"
                  value={value}
                  checked={signInMode === value}
                  onChange={() => setSignInMode(value)}
                  className="mt-1 h-4 w-4 accent-primary"
                />
                <span>
                  <span className="block text-sm font-medium">{tEmails(`${value}.label`)}</span>
                  <span className="block text-xs text-muted-foreground">{tEmails(`${value}.hint`)}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <div className="flex items-center justify-between rounded-md border px-4 py-3">
            <div>
              <p className="text-sm font-medium">{tEmails('invites')}</p>
              <p className="text-xs text-muted-foreground">
                {tEmails('invitesHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={notifyTeamInvite}
              aria-label={tEmails('invites')}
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

          <div className="flex items-center justify-between rounded-md border px-4 py-3">
            <div>
              <p className="text-sm font-medium">{tEmails('productNews')}</p>
              <p className="text-xs text-muted-foreground">
                {tEmails('productNewsHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={productNews === true}
              aria-label={tEmails('productNews')}
              onClick={() => void handleToggleProductNews()}
              disabled={productNews === null || savingProductNews}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out disabled:cursor-not-allowed disabled:opacity-60 ${
                productNews ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                  productNews ? 'translate-x-[22px]' : 'translate-x-[2px]'
                } mt-[2px]`}
              />
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-lg border bg-card p-6 space-y-4" data-tour="account-browser-alerts">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <BellRing className="h-4 w-4" />
          {tBrowser('title')}
        </h2>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="pr-4">
              <p className="text-sm font-medium">{tBrowser('alerts')}</p>
              <p className="text-xs text-muted-foreground">
                {tBrowser('alertsHint')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={notifyBrowserPush}
              aria-label={tBrowser('title')}
              onClick={() => void handleToggleBrowserPush()}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out ${
                notifyBrowserPush ? 'bg-primary' : 'bg-muted'
              }`}
              disabled={browserPermission === 'unsupported'}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                  notifyBrowserPush ? 'translate-x-[22px]' : 'translate-x-[2px]'
                } mt-[2px]`}
              />
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Laptop className="h-3.5 w-3.5" />
              {tBrowser('permission', { state: tBrowser(`state.${browserPermission}`) })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => void handleSendBrowserTest()}
              disabled={browserPermission === 'unsupported'}
            >
              {tBrowser('sendTest')}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleSaveNotifications} disabled={!hasNotifChanges || savingNotifs} size="sm" data-tour="account-save-notifications">
          {savingNotifs ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
          {tBrowser('save')}
        </Button>
      </div>

      {tourPrefs.loaded && (
        <div id="guided-tours" className="rounded-lg border bg-card p-6 space-y-4" data-tour="account-tours">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <Compass className="h-4 w-4" />
            {tTours('title')}
          </h2>
          <p className="text-xs text-muted-foreground">
            {tTours('description')}
          </p>

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-md border px-4 py-3">
              <div className="pr-4">
                <p className="text-sm font-medium">{tTours('auto')}</p>
                <p className="text-xs text-muted-foreground">
                  {tTours('autoHint')}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={tourPrefs.autoEnabled}
                aria-label={tTours('auto')}
                disabled={savingTours !== null}
                onClick={async () => {
                  const next = !tourPrefs.autoEnabled;
                  setSavingTours('auto');
                  try {
                    const saved = await tourPrefs.setAutoEnabled(next);
                    if (saved) {
                      toast.success(next ? tTours('autoOn') : tTours('autoOff'));
                    } else {
                      toast.error(tTours('autoFailed'));
                    }
                  } finally {
                    setSavingTours(null);
                  }
                }}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full transition-colors duration-200 ease-in-out disabled:opacity-50 ${
                  tourPrefs.autoEnabled ? 'bg-primary' : 'bg-muted'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-background ring-0 transition duration-200 ease-in-out ${
                    tourPrefs.autoEnabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  } mt-[2px]`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border px-4 py-3">
              <div className="pr-4">
                <p className="text-sm font-medium">{tTours('again')}</p>
                <p className="text-xs text-muted-foreground">
                  {tTours('againHint')}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {tTours('seen', { count: tourPrefs.seen.length })}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={savingTours !== null || (tourPrefs.autoEnabled && tourPrefs.seen.length === 0)}
                onClick={async () => {
                  setSavingTours('reset');
                  try {
                    const ok = await tourPrefs.resetSeen();
                    if (ok) toast.success(tTours('resetDone'));
                    else toast.error(tTours('resetFailed'));
                  } finally {
                    setSavingTours(null);
                  }
                }}
              >
                {savingTours === 'reset' ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="mr-1.5 h-3.5 w-3.5" />}
                {tTours('again')}
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            {tTours('replay')}
          </p>
        </div>
      )}

      {isExternalAuth && !forcePasswordChange && (
        <div className="rounded-lg border bg-card p-6 space-y-2">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <KeyRound className="h-4 w-4" />
            {tSecurity('title')}
          </h2>
          <p className="text-sm text-muted-foreground">
            {tSecurity('managed', { provider: providerLabel })}
          </p>
        </div>
      )}

      {!isExternalAuth && (
      <div className="rounded-lg border bg-card p-6 space-y-4" data-tour="account-password">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <KeyRound className="h-4 w-4" />
          {tPassword('title')}
        </h2>
        {forcePasswordChange && (
          <div className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning-text">
            {tPassword('forced')}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {needsCurrentPassword ? tPassword('rulesWithCurrent') : tPassword('rules')}
        </p>

        <div className="space-y-4">
          {needsCurrentPassword && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="account-current-pw">{tPassword('current')}</Label>
                <div className="relative">
                  <Input
                    id="account-current-pw"
                    type={showCurrentPw ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={tPassword('currentPlaceholder')}
                    className="pr-10"
                    autoComplete="current-password"
                  />
                  <Button
                    aria-label={showCurrentPw ? tPassword('hideCurrent') : tPassword('showCurrent')}
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setShowCurrentPw(!showCurrentPw)}
                    className="absolute right-1 top-1/2 h-8 w-8 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showCurrentPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </Button>
                </div>
              </div>
              {needsTotp && (
                <div className="space-y-2">
                  <Label htmlFor="account-pw-totp">{tPassword('totp')}</Label>
                  <Input
                    id="account-pw-totp"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder={tPassword('totpPlaceholder')}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                  />
                </div>
              )}
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="account-new-pw">{tPassword('new')}</Label>
              <div className="relative">
                <Input
                  id="account-new-pw"
                  type={showNewPw ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={tPassword('newPlaceholder')}
                  className="pr-10"
                  autoComplete="new-password"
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
              <Label htmlFor="account-confirm-pw">{tPassword('confirm')}</Label>
              <div className="relative">
                <Input
                  id="account-confirm-pw"
                  type={showConfirmPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={tPassword('confirmPlaceholder')}
                  className="pr-10"
                  autoComplete="new-password"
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
      )}

      <div className="rounded-lg border bg-card p-6 space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <LogOut className="h-4 w-4" />
          {tSessions('title')}
        </h2>
        <p className="text-xs text-muted-foreground">
          {tSessions('description')}
        </p>
        <div className="flex justify-end">
          <Button variant="destructive" size="sm" onClick={handleSignOutEverywhere} disabled={signingOutEverywhere}>
            {signingOutEverywhere ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="mr-1.5 h-3.5 w-3.5" />
            )}
            {tSessions('signOutAll')}
          </Button>
        </div>
      </div>

      <DownloadMyData initialExportId={searchParams.get('export')} />
    </div>
  );
}
