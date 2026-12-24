import { useLocale, useTranslations } from "next-intl";
import { englishText, frameText } from "@/lib/i18n/text-language";
import { translatedTexts } from "@/lib/i18n/translated-text";
import { CodeBlock } from "@/ui/code-block";
import { ProseTable } from "@/ui/prose-table";
import { GENERATED_FUNCTION_TEMPLATES } from "@/lib/function-templates.generated";

/**
 * A Functions template on a docs page: its code (the same file the acceptance suite deploys and
 * calls), the secrets it reads and the commands that create and deploy it. Everything comes from
 * the generated module, so a page never carries hand-written function code.
 *
 *   <FunctionTemplate id="payment-webhook" />
 *
 * `locale` is the language of the page's text; what a secret is for is said in it where it is translated.
 */
export function FunctionTemplate({ id, locale = "en" }: { id: string; locale?: string }) {
  const t = useTranslations("docs.template");
  const frame = frameText(useLocale());
  const template = GENERATED_FUNCTION_TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error(`FunctionTemplate: unknown template id "${id}"`);
  const help = translatedTexts("function-templates", id, locale);
  const file = template.files.find((f) => f.path === "index.ts") ?? template.files[0];
  const required = template.secrets.filter((s) => !s.optional);
  const deploy = `basefyio functions deploy ${template.id}${template.authMode === "key" ? "" : ` --auth ${template.authMode}`}`;
  const commands = [
    `basefyio functions new ${template.id} --template ${template.id}`,
    ...required.map((s) => `basefyio functions secrets set ${s.name}=<value>`),
    deploy,
  ].join("\n");

  return (
    <div className="my-6">
      <CodeBlock code={file.content.replace(/\n$/, "")} lang="typescript" title={`${template.id}/${file.path}`} className="my-0" />
      {template.secrets.length > 0 ? (
        <div className="mt-4">
          <ProseTable>
            <thead>
              <tr {...frame}>
                <th scope="col">{t("secret")}</th>
                <th scope="col">{t("required")}</th>
                <th scope="col">{t("purpose")}</th>
              </tr>
            </thead>
            <tbody>
              {template.secrets.map((s) => (
                <tr key={s.name}>
                  <td>
                    <code>{s.name}</code>
                  </td>
                  <td {...frame}>{s.optional ? t("no") : t("yes")}</td>
                  <td {...(help ? {} : englishText(locale))}>{help?.[s.name] ?? s.help}</td>
                </tr>
              ))}
            </tbody>
          </ProseTable>
        </div>
      ) : (
        <p className="mt-4" {...frame}>{t("noSecrets")}</p>
      )}
      <p className="mt-4" {...frame}>{t.rich("authMode", { mode: template.authMode, code: (words) => <code>{words}</code> })}</p>
      <CodeBlock code={commands} lang="bash" className="my-0 mt-2" />
    </div>
  );
}
