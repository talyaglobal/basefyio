"use client";

import dynamic from "next/dynamic";
import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { X } from "lucide-react";
import type { MessagesProps } from "@/components/i18n/messages-provider";
import { Button } from "@/ui/button";
import { Heading } from "@/ui/heading";
import type { InquiryForm as InquiryFormType } from "./inquiry-form";

export type AssessmentModalText = Record<"button" | "title" | "intro" | "close" | "loading", string>;

/** next/dynamic gives its loading view no props, so the one line it shows comes through here. */
const LoadingText = createContext("");

function LoadingForm() {
  return (
    <p className="text-body text-muted-foreground" role="status">
      {useContext(LoadingText)}
    </p>
  );
}

/** Loaded with the first opening, so a pricing view fetches neither the form nor its human check, nor the message formatter. */
const InquiryForm = dynamic(async () => {
  const [{ InquiryForm: Form }, { MessagesProvider }] = await Promise.all([
    import("./inquiry-form"),
    import("@/components/i18n/messages-provider"),
  ]);
  return function InquiryFormWithMessages({ messages, ...props }: { messages: MessagesProps } & ComponentProps<typeof InquiryFormType>) {
    return (
      <MessagesProvider {...messages}>
        <Form {...props} />
      </MessagesProvider>
    );
  };
}, {
  ssr: false,
  loading: () => <LoadingForm />,
});

/**
 * "Request an assessment" on the Enterprise card: a button that opens the inquiry form in a native
 * dialog (the browser keeps focus inside, closes on Esc and makes the page behind it inert). A
 * sheet over the whole screen on a phone, a panel from sm. Closing keeps what was typed; after a
 * request was sent, the next opening starts with an empty form.
 */
export function AssessmentModal({
  apiUrl,
  contactEmail,
  messages,
  text,
}: {
  apiUrl: string;
  contactEmail: string;
  messages: MessagesProps;
  text: AssessmentModalText;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLSpanElement>(null);
  const pressedOutside = useRef(false);
  const sent = useRef(false);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const titleId = useId();
  const introId = useId();

  // A native dialog does not stop the page behind it from scrolling.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const { overflow, paddingRight } = root.style;
    const scrollbar = window.innerWidth - root.clientWidth;
    root.style.overflow = "hidden";
    if (scrollbar > 0) root.style.paddingRight = `${scrollbar}px`;
    return () => {
      root.style.overflow = overflow;
      root.style.paddingRight = paddingRight;
    };
  }, [open]);

  function show() {
    setMounted(true);
    setOpen(true);
    dialog.current?.showModal();
  }

  const close = () => dialog.current?.close();

  function onClosed() {
    setOpen(false);
    if (sent.current) {
      sent.current = false;
      setFormKey((k) => k + 1);
    }
    // Browsers return focus themselves, except where a click does not focus a button (Safari).
    trigger.current?.querySelector("button")?.focus();
  }

  return (
    <>
      <span ref={trigger} className="flex">
        <Button variant="secondary" size="lg" className="w-full" aria-haspopup="dialog" onClick={show}>
          {text.button}
        </Button>
      </span>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        aria-describedby={introId}
        onClose={onClosed}
        onMouseDown={(e) => {
          pressedOutside.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (pressedOutside.current && e.target === e.currentTarget) close();
        }}
        className="bf-scrim fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none items-center justify-center p-0 text-foreground open:flex sm:p-6"
      >
        <div className="flex h-full w-full flex-col bg-background sm:h-auto sm:max-h-full sm:max-w-[40rem] sm:rounded-lg sm:border sm:border-border sm:shadow-float">
          <div className="flex items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-6">
            <div className="flex min-w-0 flex-col gap-1">
              <Heading level={2} size="title" id={titleId}>
                {text.title}
              </Heading>
              <p id={introId} className="text-body text-muted-foreground">
                {text.intro}
              </p>
            </div>
            <Button variant="ghost" size="lg" icon={X} onClick={close} className="-mr-2 -mt-1">
              <span className="sr-only">{text.close}</span>
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 sm:px-6">
            <LoadingText.Provider value={text.loading}>
              {mounted ? (
                <InquiryForm
                  key={formKey}
                  messages={messages}
                  apiUrl={apiUrl}
                  contactEmail={contactEmail}
                  onSent={() => {
                    sent.current = true;
                  }}
                  onClose={close}
                />
              ) : null}
            </LoadingText.Provider>
          </div>
        </div>
      </dialog>
    </>
  );
}
