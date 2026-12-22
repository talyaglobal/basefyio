/** Public intake caps of the Enterprise inquiry form. */
export const ENTERPRISE_IP_LIMIT = { max: 5, windowSeconds: 3600 };
export const ENTERPRISE_ADDRESS_LIMIT = { max: 3, windowSeconds: 24 * 3600 };

/** Field length bounds (in characters). */
export const ENTERPRISE_LIMITS = {
  name: { min: 2, max: 120 },
  email: { max: 254 },
  company: { min: 1, max: 160 },
  building: { min: 20, max: 4000 },
  stack: { max: 1000 },
  compliance: { max: 1000 },
} as const;

/**
 * The choice fields of the form: value sent by the website → label shown in the sales mail.
 * The website sends exactly these values; anything else is a field error.
 */
export const ENTERPRISE_CHOICES = {
  projects: {
    '1-5': '1 to 5',
    '6-20': '6 to 20',
    '21-100': '21 to 100',
    '100+': 'More than 100',
    unsure: 'Not sure yet',
  },
  databaseSize: {
    'under-10gb': 'Under 10 GB',
    '10-100gb': '10 to 100 GB',
    '100gb-1tb': '100 GB to 1 TB',
    'over-1tb': 'Over 1 TB',
    unsure: 'Not sure yet',
  },
  apiRequests: {
    'under-1m': 'Under 1 million a month',
    '1m-10m': '1 to 10 million a month',
    '10m-100m': '10 to 100 million a month',
    'over-100m': 'Over 100 million a month',
    unsure: 'Not sure yet',
  },
  monthlyActiveUsers: {
    'under-10k': 'Under 10,000',
    '10k-100k': '10,000 to 100,000',
    '100k-1m': '100,000 to 1 million',
    'over-1m': 'Over 1 million',
    unsure: 'Not sure yet',
  },
  startWhen: {
    now: 'Now',
    '1-3-months': 'In 1 to 3 months',
    '3-6-months': 'In 3 to 6 months',
    later: 'Later',
    exploring: 'Just exploring',
  },
} as const;

export type EnterpriseChoiceField = keyof typeof ENTERPRISE_CHOICES;

/** Label of a choice value; the raw value only if it is not one (never happens after validation). */
export function choiceLabel(field: EnterpriseChoiceField, value: string | null | undefined): string {
  if (!value) return '';
  const map = ENTERPRISE_CHOICES[field] as Record<string, string>;
  return Object.prototype.hasOwnProperty.call(map, value) ? map[value] : value;
}

export const INQUIRY_NOT_DELIVERED_MESSAGE =
  'We could not pass your request to our team just now. Your answers are kept on this page; please try again in a few minutes or write to support@talyasmart.com.';
