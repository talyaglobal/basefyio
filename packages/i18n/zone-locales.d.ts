import type { LocaleCode } from './index';

export type ZoneLocaleTable = Partial<Record<LocaleCode, string>>;
export declare const ZONE_LOCALES: Readonly<ZoneLocaleTable>;
export declare function zoneLocalesFor(enabled: ReadonlyArray<string>): ZoneLocaleTable;
export declare function lookupZoneLocale(table: ZoneLocaleTable, zone: string | null | undefined): LocaleCode | undefined;
export declare function localeForTimeZone(zone: string | null | undefined, enabled: ReadonlyArray<string>): LocaleCode | undefined;
