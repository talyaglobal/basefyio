import type { LocaleCode } from './index';

export declare const TZDB_VERSION: string;
export declare function countryForTimeZone(zone: string | null | undefined): string | undefined;
export declare function localeForCountry(country: string | null | undefined): LocaleCode | undefined;
