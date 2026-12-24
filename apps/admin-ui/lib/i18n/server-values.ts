import { formatBytes, formatDateTime } from '@/lib/format';

export type ServerParams = Record<string, string | number>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

/**
 * The params of a text of the API as arguments of its message here: a number whose name ends in `Bytes` is written
 * as a size and an ISO date as a date, both in the language of the interface. Everything else is passed on.
 */
export function serverValues(params: ServerParams): ServerParams {
  return Object.fromEntries(
    Object.entries(params).map(([name, value]) => {
      if (typeof value === 'number') return [name, /Bytes$/.test(name) ? formatBytes(value) : value];
      return [name, ISO_DATE.test(value) ? formatDateTime(value) : value];
    }),
  );
}
