"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/ui/button";
import { Checkbox } from "@/ui/checkbox";
import { CountedTextarea } from "@/ui/counted-textarea";
import { ErrorSummary } from "@/ui/error-summary";
import { Field } from "@/ui/field";
import { FileDrop, formatBytes, type FileSummary } from "@/ui/file-drop";
import { Input } from "@/ui/input";
import { PrefixedInput } from "@/ui/prefixed-input";
import type { Theme } from "./theme-pair";

const MAX = 10 * 1024 * 1024;
const ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SAMPLE_FILE: FileSummary = { name: "sample-cv.pdf", size: 248_320, type: "application/pdf" };
const CV_WORDS = {
  prompt: (choose: (words: ReactNode) => ReactNode) => <>Drop your CV here, or {choose("choose a file")}</>,
  release: "Drop to add your CV",
};

/** The three states of FileDrop, the first two live (drop or choose a real file; nothing is uploaded). */
export function FileDropStates({ theme }: { theme: Theme }) {
  const [file, setFile] = useState<FileSummary | null>(null);
  const [filled, setFilled] = useState<FileSummary | null>(SAMPLE_FILE);
  const [error, setError] = useState<string | undefined>();
  const rules = `PDF or DOCX, up to ${formatBytes(MAX, "en")}`;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <Field label="CV" required hint="Empty: drop a file or choose one." error={error} id={`${theme}-cv-empty`}>
        {(p) => (
          <FileDrop
            {...p}
            value={file}
            onChange={(f) => {
              setError(undefined);
              setFile(f);
            }}
            onReject={(reason) => setError(reason === "size" ? `The file is larger than ${formatBytes(MAX, "en")}.` : "Choose a PDF or DOCX file.")}
            accept={ACCEPT}
            maxBytes={MAX}
            {...CV_WORDS}
            rules={rules}
          />
        )}
      </Field>
      <Field label="CV" required hint="A file over the zone (drawn)." id={`${theme}-cv-drag`}>
        {(p) => <FileDrop {...p} value={null} onChange={() => {}} accept={ACCEPT} {...CV_WORDS} rules={rules} previewState="dragging" />}
      </Field>
      <Field label="CV" required hint="Chosen: the card replaces the zone." id={`${theme}-cv-filled`}>
        {(p) => <FileDrop {...p} value={filled} onChange={setFilled} accept={ACCEPT} maxBytes={MAX} {...CV_WORDS} rules={rules} />}
      </Field>
    </div>
  );
}

/** The careers form's field additions, after a submit with errors. */
export function CareersFieldsDemo({ theme }: { theme: Theme }) {
  const id = (name: string) => `${theme}-apply-${name}`;
  const [proud, setProud] = useState("I rebuilt our import job so it resumes after a crash instead of starting over.");
  return (
    <form className="flex max-w-[40rem] flex-col gap-6" onSubmit={(e) => e.preventDefault()} noValidate>
      <ErrorSummary
        errors={[
          { id: id("email"), message: "Enter an e-mail address, like name@example.com." },
          { id: id("proud"), message: "Tell us a little more: at least 100 characters." },
        ]}
      />
      <Field label="E-mail" required error="Enter an e-mail address, like name@example.com." id={id("email")}>
        {(p) => <Input {...p} type="email" defaultValue="name@" autoComplete="off" />}
      </Field>
      <Field label="GitHub" hint="Optional." id={id("github")}>
        {(p) => <PrefixedInput {...p} prefixText="github.com/" placeholder="your-handle" autoComplete="off" />}
      </Field>
      <Field label="Website or portfolio" hint="Optional." error="Enter a web address without spaces." id={id("site")}>
        {(p) => <PrefixedInput {...p} prefixText="https://" defaultValue="my site.dev" autoComplete="off" />}
      </Field>
      <Field
        label="Something you built that you are proud of"
        required
        error="Tell us a little more: at least 100 characters."
        id={id("proud")}
      >
        {(p) => (
          <CountedTextarea
            {...p}
            rows={5}
            minLength={100}
            maxLength={2000}
            value={proud}
            onChange={(e) => setProud(e.target.value)}
            placeholder="What it was, what you did, what broke and how you fixed it. Public code is welcome, not required."
          />
        )}
      </Field>
      <Checkbox label="I have read the applicant privacy notice." aria-invalid />
      <div>
        <Button variant="primary" size="lg" type="submit">
          Send application
        </Button>
      </div>
    </form>
  );
}
