import type { Messages as AppMessages, NamespaceKeys, NestedKeyOf } from "next-intl";
import { getLocale, getMessages, getTimeZone } from "next-intl/server";
import type { MessagesProps } from "@/components/i18n/messages-provider";
import { pickMessages, type Messages } from "./messages";

/** A namespace, or one group of it: "ui", "ui.field". */
export type MessagePath = NamespaceKeys<AppMessages, NestedKeyOf<AppMessages>>;

/**
 * The messages at `paths` as plain data for a MessagesProvider. Call it directly only for a client
 * component that is loaded on demand (assessment-modal.tsx): the page passes the data, and the
 * provider and the formatter arrive with the component. Everything else uses <ClientMessages>. This
 * file must not import the provider, or the page would load it at once.
 */
export async function clientMessages(paths: readonly MessagePath[]): Promise<MessagesProps> {
  const [locale, messages, timeZone] = await Promise.all([getLocale(), getMessages(), getTimeZone()]);
  return { locale, timeZone, messages: pickMessages(messages as unknown as Messages, paths) };
}
