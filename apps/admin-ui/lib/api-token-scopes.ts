import type { ApiTokenScopeGroup } from '@/lib/types';

/** `t` of `apiTokens.permissions`. Its keys follow the resources and scopes of the API, known at run time only. */
export type PermissionTranslator = ((key: string) => string) & { has(key: string): boolean };

/** The API sends the title of a section in English; there is no other name for it. */
const CATEGORY_KEYS: Record<string, string> = {
  Account: 'account',
  Projects: 'projects',
  Database: 'database',
  'Storage & Auth': 'storageAuth',
  'Realtime & Automation': 'realtimeAutomation',
  Platform: 'platform',
};

export interface PermissionTexts {
  category(english: string): string;
  label(group: ApiTokenScopeGroup): string;
  description(group: ApiTokenScopeGroup): string | undefined;
  scope(group: ApiTokenScopeGroup, scope: { scope: string; description: string }): string;
}

/**
 * The permission list of the API in the language of the interface. The scope strings are fixed names, so they
 * are the keys. A permission that only a newer API knows is shown as the API writes it, in English.
 */
export function permissionTexts(t: PermissionTranslator): PermissionTexts {
  const text = (key: string, english: string) => (/^[\w.]+$/.test(key) && t.has(key) ? t(key) : english);
  return {
    category: (english) => text(`category.${CATEGORY_KEYS[english] ?? 'none'}`, english),
    label: (group) => text(`group.${group.resource}.label`, group.label),
    description: (group) => group.description && text(`group.${group.resource}.description`, group.description),
    scope: (group, { scope, description }) => text(`group.${group.resource}.${scope.split(':')[1]}`, description),
  };
}
