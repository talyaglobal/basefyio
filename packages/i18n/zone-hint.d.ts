export interface ZoneHintScriptOptions {
  /** The enabled locale codes of this surface, as enabledLocales() returns them. */
  enabled: ReadonlyArray<string>;
}
/**
 * Source text (no <script> tag) to inline in <head>, or '' when there is nothing to look up.
 * It runs only when <html data-locale-source="default">. It reloads at most once per browser session.
 */
export declare function zoneHintScript(options: ZoneHintScriptOptions): string;
