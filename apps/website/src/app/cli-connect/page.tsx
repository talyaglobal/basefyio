import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { InlineCode } from "@/ui/inline-code";
import { CliConnectContent } from "./connect";

/** The words are read here, so the browser half needs no message formatter. */
export default async function CliConnectPage() {
  const t = await getTranslations("cliConnect");
  return (
    // useSearchParams requires a Suspense boundary in Next.js App Router
    <Suspense>
      <CliConnectContent
        text={{
          invalidTitle: t("invalid.title"),
          invalidBody: t.rich("invalid.body", { command: () => <InlineCode>basefyio login</InlineCode> }),
          title: t("consent.title"),
          intro: t("consent.intro"),
          listTitle: t("consent.listTitle"),
          permissions: [t("consent.projects"), t("consent.migrations"), t("consent.secrets")],
          allow: t("consent.allow"),
          cancel: t("consent.cancel"),
        }}
      />
    </Suspense>
  );
}
