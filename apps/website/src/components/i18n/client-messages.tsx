import type { ReactNode } from "react";
import { clientMessages, type MessagePath } from "@/lib/i18n/client-messages";
import { MessagesProvider } from "./messages-provider";

/**
 * Hands the named messages, and only those, to the client components below it, so they can call
 * useTranslations: <ClientMessages paths={["ui.field", "careers.apply"]}>. The nearest one counts: an
 * inner one replaces the outer one's messages, so name everything the subtree reads.
 *
 * It costs the page the message formatter (about 13 kB gzipped). Never use it in the root layout or
 * in the shell: there every page would pay. Those components get their text as props.
 */
export async function ClientMessages({ paths, children }: { paths: readonly MessagePath[]; children: ReactNode }) {
  return <MessagesProvider {...await clientMessages(paths)}>{children}</MessagesProvider>;
}
