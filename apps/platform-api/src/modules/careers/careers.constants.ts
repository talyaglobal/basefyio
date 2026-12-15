/** Private platform bucket of the CVs. Never the feedback bucket (public-read). */
export const CAREERS_BUCKET = 'bf-platform-careers';

/** The general application: a built-in posting, never a row. */
export const OPEN_APPLICATION_SLUG = 'open-application';
export const OPEN_APPLICATION_TITLE = 'Open application';

/** Version of the applicant privacy notice (website /careers/privacy) stored with every application. */
export const CAREERS_NOTICE_VERSION = '2026-12-15';

export const CV_MAX_BYTES = 10 * 1024 * 1024;

/** Public intake caps. */
export const IP_LIMIT = { max: 5, windowSeconds: 3600 };
export const ADDRESS_LIMIT = { max: 3, windowSeconds: 24 * 3600 };
export const DUPLICATE_WINDOW_DAYS = 60;

/** System setting written once the draft postings were offered (seeded or skipped). */
export const SEEDED_SETTING_KEY = 'careers.seeded';
