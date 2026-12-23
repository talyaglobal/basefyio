import type { LocaleCode } from './index';

/** Lead to English here and to nothing in the zone tables, where English is the default anyway. */
export declare const ENGLISH_COUNTRIES: ReadonlyArray<string>;
/** `country` is an ISO 3166 code in any case; undefined unless it leads to an enabled language. Never throws. */
export declare function localeForCountry(country: string | null | undefined, enabled: ReadonlyArray<string>): LocaleCode | undefined;
