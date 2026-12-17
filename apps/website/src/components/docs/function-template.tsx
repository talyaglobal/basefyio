import { CodeBlock } from "@/ui/code-block";
import { ProseTable } from "@/ui/prose-table";
import { GENERATED_FUNCTION_TEMPLATES } from "@/lib/function-templates.generated";

/**
 * A Functions template on a docs page: its code (the same file the acceptance suite deploys and
 * calls), the secrets it reads and the commands that create and deploy it. Everything comes from
 * the generated module, so a page never carries hand-written function code.
 *
 *   <FunctionTemplate id="payment-webhook" />
 */
export function FunctionTemplate({ id }: { id: string }) {
  const template = GENERATED_FUNCTION_TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error(`FunctionTemplate: unknown template id "${id}"`);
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
              <tr>
                <th scope="col">Secret</th>
                <th scope="col">Required</th>
                <th scope="col">What it is</th>
              </tr>
            </thead>
            <tbody>
              {template.secrets.map((s) => (
                <tr key={s.name}>
                  <td>
                    <code>{s.name}</code>
                  </td>
                  <td>{s.optional ? "No" : "Yes"}</td>
                  <td>{s.help}</td>
                </tr>
              ))}
            </tbody>
          </ProseTable>
        </div>
      ) : (
        <p className="mt-4">This template needs no secrets.</p>
      )}
      <p className="mt-4">
        Auth mode: <code>{template.authMode}</code>. Create it from the template, set the required secrets and deploy:
      </p>
      <CodeBlock code={commands} lang="bash" title="Terminal" className="my-0 mt-2" />
    </div>
  );
}
