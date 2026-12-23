import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MediaSelect } from './select.tsx';
import type { MediaAccount } from '../api/media-api.ts';
import { readMediaPreferences, saveMediaPreferences, type MediaPreferences } from '../services/preferences.ts';
import { useAvatar } from '../../../shared/ui/use-avatar.ts';
import { DisplayNameInput } from '../../../shared/ui/display-name-input.tsx';
import type { ReaderApi } from '../../../api/client.ts';
import type { User } from '../../../api/types.ts';
import { useI18n } from '../../../shared/i18n/index.ts';
import { errorLiveText, resolveLiveText, type LiveText } from '../services/localized-text.ts';

/**
 * 影音浏览: the media screens' per-device browsing preferences, the 影音浏览 section
 * of 我的 › 偏好设置. Like every other section there, a change applies at once;
 * a storage failure is reported and the control returns to what is stored.
 */
export function MediaBrowseSettings({ scope }: { scope: string }) {
  const { t } = useI18n();
  const [value, setValue] = useState(() => readMediaPreferences(scope));
  const [error, setError] = useState<LiveText>('');
  function change(patch: Partial<MediaPreferences>) {
    try {
      setValue(saveMediaPreferences(scope, { ...value, ...patch }));
      setError('');
    } catch (failure) {
      setError(errorLiveText(failure, () => t('media.settings.saveFailed')));
    }
  }
  return (
    <div className="media-settings-panel">
      <label className="media-setting-field">
        {t('media.settings.density')}
        <MediaSelect
          aria-label={t('media.settings.density')}
          value={value.density}
          onChange={(event) => change({ density: event.currentTarget.value as MediaPreferences['density'] })}
        >
          <option value="compact">{t('media.settings.densityCompact')}</option>
          <option value="comfortable">{t('media.settings.densityComfortable')}</option>
        </MediaSelect>
      </label>
      <label className="media-setting-field">
        {t('media.settings.defaultSort')}
        <MediaSelect
          aria-label={t('media.settings.defaultSort')}
          value={value.sort ?? 'default'}
          onChange={(event) => change({ sort: event.currentTarget.value as NonNullable<MediaPreferences['sort']> })}
        >
          <option value="default">{t('media.sort.default')}</option>
          <option value="title-asc">{t('media.sort.titleAsc')}</option>
          <option value="title-desc">{t('media.sort.titleDesc')}</option>
        </MediaSelect>
      </label>
      <label className="media-settings-check">
        <span>{t('media.settings.showContinue')}</span>
        <input
          type="checkbox"
          role="switch"
          checked={value.showContinue}
          onChange={(event) => change({ showContinue: event.currentTarget.checked })}
        />
      </label>
      <label className="media-settings-check">
        <span>{t('media.settings.showLibraryName')}</span>
        <input
          type="checkbox"
          role="switch"
          checked={value.showLibraryName}
          onChange={(event) => change({ showLibraryName: event.currentTarget.checked })}
        />
      </label>
      {error && <p role="alert">{resolveLiveText(error)}</p>}
    </div>
  );
}

/** 账号与连接: who is signed in and to which server. Never shows tokens. */
export function MediaAccountPanel({
  account,
  api,
  onDisplayName,
  onAvatar,
  onClearAvatar,
  extraDirty = false,
  onExtraSave,
  children,
}: {
  account: MediaAccount;
  /** Needed to fetch the current avatar through Authorization. */
  api?: ReaderApi;
  /** Saves the display name; empty clears it back to the username. */
  onDisplayName?(displayName: string): Promise<void>;
  /** Uploads a new avatar; the previous file is overwritten. */
  onAvatar?(file: File): Promise<User>;
  /** Removes the avatar so the initial letter shows again. */
  onClearAvatar?(): Promise<User>;
  /** Another field in this form, such as the iOS version, has an unsaved edit. */
  extraDirty?: boolean;
  /** Runs with the display-name save. A throw keeps the one error line. */
  onExtraSave?(): void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const stored = account.displayName === account.username ? '' : account.displayName;
  const [draft, setDraft] = useState(stored);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const remote = useAvatar(api, account.avatarUrl);
  useEffect(() => {
    setDraft(stored);
  }, [stored]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  const name = account.displayName || account.username;
  const dirty = draft.trim() !== stored.trim();
  const face = preview ?? remote.src;
  const waiting = !preview && remote.pending;
  const upload = async (file: File | undefined) => {
    if (!file || !onAvatar) return;
    setAvatarBusy(true);
    setAvatarError('');
    const local = URL.createObjectURL(file);
    setPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return local;
    });
    try {
      await onAvatar(file);
    } catch (reason) {
      setPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setAvatarError(reason instanceof Error ? reason.message : t('media.settings.avatarFailed'));
    } finally {
      setAvatarBusy(false);
    }
  };
  const clear = async () => {
    if (!onClearAvatar) return;
    setAvatarBusy(true);
    setAvatarError('');
    try {
      await onClearAvatar();
      setPreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    } catch (reason) {
      setAvatarError(reason instanceof Error ? reason.message : t('media.settings.avatarClearFailed'));
    } finally {
      setAvatarBusy(false);
    }
  };
  const mark = face ? <img src={face} alt="" /> : waiting ? null : Array.from(name)[0];
  const avatar = onAvatar ? (
    <>
      <button
        type="button"
        className={waiting ? 'media-account-avatar is-upload is-pending' : 'media-account-avatar is-upload'}
        aria-label={t('media.settings.avatarChange')}
        disabled={avatarBusy}
        onClick={() => inputRef.current?.click()}
      >
        {mark}
      </button>
      <input
        ref={inputRef}
        hidden
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        aria-label={t('media.settings.avatarPick')}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void upload(file);
        }}
      />
    </>
  ) : (
    <div className={waiting ? 'media-account-avatar is-pending' : 'media-account-avatar'} aria-hidden="true">
      {mark}
    </div>
  );
  return (
    <section className="media-account-panel">
      <h2>{name}</h2>
      <p>
        @{account.username} · {account.role === 'admin' ? t('settings.mine.admin') : t('media.settings.regularUser')}
      </p>
      <p className="media-manager-note">{t('media.settings.accountNote')}</p>
      <dl>
        <dt>{t('media.settings.currentServer')}</dt>
        <dd>{account.server || window.location.origin}</dd>
      </dl>
      {(onDisplayName || onAvatar || children) && (
        <form
          className="media-account-profile"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || (!dirty && !extraDirty)) return;
            setBusy(true);
            setError('');
            setSaved(false);
            void (async () => {
              if (dirty && onDisplayName) await onDisplayName(draft.trim());
              if (extraDirty) onExtraSave?.();
              setSaved(true);
            })()
              .catch((reason) => {
                setError(reason instanceof Error ? reason.message : t('media.settings.saveFailed'));
              })
              .finally(() => setBusy(false));
          }}
        >
          {(onAvatar || face) && (
            <div className="media-setting-field media-account-avatar-field">
              <span>{t('media.settings.avatar')}</span>
              <div className="media-account-avatar-control">
                {avatar}
                {(account.avatarUrl || preview) && onClearAvatar && (
                  <button type="button" className="button" disabled={avatarBusy} onClick={() => void clear()}>
                    {avatarBusy ? t('media.settings.working') : t('common.action.clear')}
                  </button>
                )}
              </div>
            </div>
          )}
          {onDisplayName && (
            <label className="media-setting-field">
              <span>{t('media.settings.displayName')}</span>
              <DisplayNameInput
                ariaLabel={t('media.settings.displayName')}
                value={draft}
                placeholder={account.username}
                disabled={busy}
                onChange={(value) => {
                  setDraft(value);
                  setSaved(false);
                  setError('');
                }}
              />
            </label>
          )}
          {children}
          <div className="media-account-name-actions">
            {(onDisplayName || children) && (
              <button type="submit" className="button primary" disabled={(!dirty && !extraDirty) || busy}>
                {busy ? t('media.settings.saving') : t('common.action.save')}
              </button>
            )}
            {saved && !dirty && <span role="status">{t('media.settings.saved')}</span>}
            {(error || avatarError) && <span role="alert">{error || avatarError}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
