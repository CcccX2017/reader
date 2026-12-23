import { useEffect, useState } from 'react';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { appName } from '../../../app/page-title.ts';
import { fetchRelease, pageWebBuild, type Release } from '../../../core/release-events.ts';
import { useI18n } from '../../../shared/i18n/index.ts';
import { MediaPageFrame } from '../../media/components/MediaPageFrame.tsx';
import { Icon } from '../../../ui/icon.tsx';
import '../styles/mine.css';

const REPOS = [
  { label: 'Current(CcccX2017)', name: 'CcccX2017/reader', href: 'https://github.com/CcccX2017/reader' },
  { label: 'Fork(hectorqin)', name: 'hectorqin/reader', href: 'https://github.com/hectorqin/reader' },
] as const;

function installedAppVersion(): string | undefined {
  try {
    const raw = window.ReaderAndroid?.diagnostics?.();
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const version = (parsed as { appVersion?: unknown }).appVersion;
    return typeof version === 'string' && version.trim() ? version.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** About (/me/about): the name in use, and the versions of the server and this page. */
export function AboutPage() {
  const runtime = useRuntime();
  const { t } = useI18n();
  const [release, setRelease] = useState<Release | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    void fetchRelease(runtime.api.baseUrl).then(
      (next) => {
        if (!gone) setRelease(next);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [runtime.api.baseUrl]);
  const app = installedAppVersion();
  return (
    <MediaPageFrame
      className="media-secondary-page about-page"
      title={t('nav.title.about')}
      backTo="/me"
      backLabel={t('settings.backToMe')}
    >
      <div className="account-scroll">
        <dl className="about-list">
          <div>
            <dt>{t('settings.about.name')}</dt>
            <dd>{appName()}</dd>
          </div>
          <div>
            <dt>{t('settings.about.serverVersion')}</dt>
            <dd>{release ? release.server : failed ? t('settings.about.unavailable') : t('settings.about.loading')}</dd>
          </div>
          <div>
            <dt>{t('settings.about.clientVersion')}</dt>
            <dd>{__READER_CLIENT_VERSION__}</dd>
          </div>
          <div>
            <dt>{t('settings.about.webBuild')}</dt>
            <dd>{pageWebBuild() ?? t('settings.about.devBuild')}</dd>
          </div>
          {release?.image && (
            <div>
              <dt>{t('settings.about.dockerImage')}</dt>
              <dd>{release.imageTag ? `${release.imageTag} · ${release.image}` : release.image}</dd>
            </div>
          )}
          <div className="about-repos">
            {REPOS.map((repo) => (
              <a key={repo.href} href={repo.href} title={repo.name} target="_blank" rel="noreferrer">
                <Icon name="github" size={16} />
                {repo.label}
              </a>
            ))}
          </div>
          {app && (
            <div>
              <dt>{t('settings.about.app')}</dt>
              <dd>{app}</dd>
            </div>
          )}
        </dl>
        <p className="about-note">{t('settings.about.license')}</p>
      </div>
    </MediaPageFrame>
  );
}
