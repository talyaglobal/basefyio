import { useTranslations } from "next-intl";
import { CommandPillClient, type CommandPillProps } from "./command-pill-client";

export type { CommandPillProps } from "./command-pill-client";

/**
 * One shell command in a pill: a "$" prompt (not copied, not selectable), the command in mono, and
 * a copy button at the right end. The outcome of a copy is announced through a polite status region.
 */
export function CommandPill(props: CommandPillProps) {
  const t = useTranslations("ui.commandPill");
  const copyT = useTranslations("ui.copy");
  const { command } = props;
  return (
    <CommandPillClient
      {...props}
      words={{ idle: t("copy"), copied: t("copied"), failed: t("failed") }}
      names={{ idle: t("copyCommand", { command }), copied: t("copiedCommand", { command }), failed: t("failedCommand", { command }) }}
      status={{ copied: copyT("copiedStatus"), failed: copyT("failedStatus") }}
    />
  );
}
