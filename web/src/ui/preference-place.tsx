import { SectionTitle, Segmented } from './toolkit.tsx';
import { usePreferencePlaceStore, type PreferencePlace } from '../shared/stores/preference-place.store.ts';
import { requestPreferencePlace } from '../store/preference-writes.ts';
import { useI18n } from '../shared/i18n/index.ts';

/**
 * Where the reader's 设置 and 外观, and everything under 我的 › 偏好设置, are kept.
 * One control, because the two screens are the same settings.
 */
export function PreferencePlaceControl() {
  const { t } = useI18n();
  const place = usePreferencePlaceStore((state) => state.place);
  return (
    <div className="preference-place">
      <SectionTitle>{t('settings.place.title')}</SectionTitle>
      <Segmented<PreferencePlace>
        label={t('settings.place.title')}
        options={[
          { value: 'local', label: t('settings.place.local') },
          { value: 'account', label: t('settings.place.account') },
        ]}
        value={place}
        onChange={(value) => {
          void requestPreferencePlace(value);
        }}
      />
      <p className="muted">{t('settings.place.note')}</p>
    </div>
  );
}
