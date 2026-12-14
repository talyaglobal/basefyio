import { getPublicApiUrl } from "@/lib/site-url";
import { CodeBlock } from "@/ui/code-block";
import { Exchange } from "@/ui/exchange";
import { Group, SpecimenSection } from "../_components/specimen-section";
import { SAMPLE_SOURCE, SAMPLE_WRITTEN } from "../_lib/sample";

const SQL = `-- Published posts, newest first
select id, title, created_at
from posts
where status = 'published'
  and created_at >= now() - interval '30 days'
order by created_at desc
limit 20;`;

function typescript(apiUrl: string): string {
  return `import { createClient } from 'basefyio-js'

const bf = createClient({
  apiUrl: '${apiUrl}',
  projectId: 'your-project-id',
  apiKey: 'your-anon-key',
})

const { data, error } = await bf.from('posts').select().eq('status', 'published')
if (error) throw error
console.log(data.length)`;
}

function bash(apiUrl: string): string {
  return `# Install the client
npm install basefyio-js

# The same table over plain HTTP
curl "${apiUrl}/api/rest/v1/posts?select=*" \\
  -H "apikey: <anon-key>"`;
}

const JSON_SAMPLE = `{
  "id": 42,
  "title": "Hello",
  "status": "published",
  "views": 1280,
  "pinned": false,
  "deleted_at": null
}`;

export function CodeSection() {
  const apiUrl = getPublicApiUrl();
  return (
    <SpecimenSection
      id="code"
      title="Code"
      intro={
        <p>
          Highlighted on the server with colours taken only from the syntax variables, so one render serves both
          themes. Keywords, strings, numbers, functions and comments are coloured; everything else stays ink.
          A request is shown beside its recorded response, with the status line and where the response came from.
        </p>
      }
    >
      {() => (
        <>
          <Group title="SQL">
            <CodeBlock code={SQL} lang="sql" />
          </Group>
          <Group title="TypeScript" note="With a file name in the title row.">
            <CodeBlock code={typescript(apiUrl)} lang="typescript" title={<span className="font-bf-mono">posts.ts</span>} />
          </Group>
          <Group title="bash">
            <CodeBlock code={bash(apiUrl)} lang="bash" />
          </Group>
          <Group title="JSON" note="Output the reader would not paste: no copy button.">
            <CodeBlock code={JSON_SAMPLE} lang="json" copy={false} />
          </Group>
          <Group title="Request and response" note="Side by side when the block is at least 52rem wide, stacked below that.">
            <Exchange
              request={{ code: `curl "${apiUrl}/api/rest/v1/posts?select=id,title&limit=2" \\\n  -H "apikey: <anon-key>"`, lang: "bash" }}
              response={{
                status: 200,
                statusText: "OK",
                // The platform dialect (the default) answers a read with { data, count }.
                body: {
                  data: [
                    { id: 1, title: "Hello" },
                    { id: 2, title: "Second post" },
                  ],
                  count: 2,
                },
              }}
              recordedAt={SAMPLE_WRITTEN}
              dateLabel="Written"
              source={SAMPLE_SOURCE}
            />
          </Group>
        </>
      )}
    </SpecimenSection>
  );
}
