import {
  Fingerprint,
  Hash,
  ArrowUp01,
  ArrowUpDown,
  Type,
  Text,
  ToggleLeft,
  Calendar,
  CalendarClock,
  CalendarDays,
  Clock,
  Sigma,
  Gauge,
  Braces,
  Code,
  Binary,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppMessages } from '@/lib/i18n/messages';

type FieldTypeKey = keyof AppMessages['tableEditor']['fieldTypes']['type'];

/** A key of `tableEditor.fieldTypes.category`. */
export type FieldCategory = 'id' | 'numbers' | 'text' | 'dateTime' | 'boolean' | 'json' | 'binary';

export interface PgFieldType {
  /** The type as SQL writes it. */
  value: string;
  /** Its name and its description are `tableEditor.fieldTypes.type.<key>`. */
  key: FieldTypeKey;
  icon: LucideIcon;
  category: FieldCategory;
}

export const FIELD_CATEGORIES: FieldCategory[] = ['id', 'numbers', 'text', 'dateTime', 'boolean', 'json', 'binary'];

export const PG_FIELD_TYPES: PgFieldType[] = [
  // ID & Keys
  { value: 'uuid', key: 'uuid', icon: Fingerprint, category: 'id' },
  { value: 'serial', key: 'serial', icon: ArrowUp01, category: 'id' },
  { value: 'bigserial', key: 'bigserial', icon: ArrowUp01, category: 'id' },

  // Numbers
  { value: 'integer', key: 'integer', icon: Hash, category: 'numbers' },
  { value: 'bigint', key: 'bigint', icon: Hash, category: 'numbers' },
  { value: 'smallint', key: 'smallint', icon: Hash, category: 'numbers' },
  { value: 'numeric', key: 'numeric', icon: Sigma, category: 'numbers' },
  { value: 'real', key: 'real', icon: Gauge, category: 'numbers' },
  { value: 'double precision', key: 'double', icon: Gauge, category: 'numbers' },

  // Text
  { value: 'text', key: 'text', icon: Type, category: 'text' },
  { value: 'varchar(255)', key: 'varchar', icon: Text, category: 'text' },

  // Date & Time
  { value: 'timestamptz', key: 'timestamptz', icon: CalendarClock, category: 'dateTime' },
  { value: 'timestamp', key: 'timestamp', icon: CalendarClock, category: 'dateTime' },
  { value: 'date', key: 'date', icon: CalendarDays, category: 'dateTime' },
  { value: 'time', key: 'time', icon: Clock, category: 'dateTime' },

  // Boolean
  { value: 'boolean', key: 'boolean', icon: ToggleLeft, category: 'boolean' },

  // JSON
  { value: 'jsonb', key: 'jsonb', icon: Braces, category: 'json' },
  { value: 'json', key: 'json', icon: Code, category: 'json' },

  // Binary
  { value: 'bytea', key: 'bytea', icon: Binary, category: 'binary' },
];

export const DEFAULT_SUGGESTIONS: Record<string, string[]> = {
  uuid: ['gen_random_uuid()'],
  timestamptz: ['now()', 'CURRENT_TIMESTAMP'],
  timestamp: ['now()', 'CURRENT_TIMESTAMP'],
  boolean: ['true', 'false'],
};

export function getFieldType(value: string): PgFieldType | undefined {
  return PG_FIELD_TYPES.find((t) => t.value === value);
}
