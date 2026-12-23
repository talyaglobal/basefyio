"use client";

import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import type { Messages } from "@/lib/i18n/messages";

/** Plain data, from clientMessages() on the server. */
export interface MessagesProps {
  locale: string;
  timeZone: string;
  messages: Messages;
}

/**
 * The browser half of ClientMessages. A message that was not handed to this subtree is a mistake in
 * the code: development throws, production logs it and shows nothing rather than a raw key.
 */
export function MessagesProvider(props: MessagesProps & { children: ReactNode }) {
  return (
    <NextIntlClientProvider
      {...props}
      onError={(error) => {
        if (process.env.NODE_ENV !== "production") throw error;
        console.error("[i18n]", error.message);
      }}
      getMessageFallback={() => ""}
    />
  );
}
