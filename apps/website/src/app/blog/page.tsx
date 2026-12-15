import { DocumentsArt } from "@/components/illustrations";
import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getAllPosts } from "@/lib/content/blog";
import { Container } from "@/ui/container";

const TITLE = "Blog";
const DESCRIPTION =
  "Guides, tutorials, and engineering notes on building backends with basefyio — database, auth, storage, REST APIs, SDK, and CLI.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/blog",
    title: "Backend Guides, Tutorials & Engineering Notes",
    description: DESCRIPTION,
    keywords: ["basefyio blog", "backend tutorials", "database guides"],
  });
}

function formatDate(date: string): string {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function BlogIndex() {
  const posts = getAllPosts();
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Blog",
          posts.map((p) => ({
            name: p.title,
            url: `${base}/blog/${p.slug}`,
            description: p.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <PageHeader art={DocumentsArt} title={TITLE} lead={DESCRIPTION} />

        <HubIntro
          base={base}
          path="/blog"
          name="basefyio Blog"
          description={DESCRIPTION}
          paragraphs={["The blog holds tutorials and engineering notes from the basefyio team: REST APIs, row-level security, multi-tenancy, self-hosting and release notes.", "Each post shows its author and date, and starts with the point it makes.", "Newest posts come first."]}
          items={posts.map((p) => ({ name: p.title, url: `${base}/blog/${p.slug}` }))}
        />

        {posts.length === 0 ? (
          <p className="text-prose text-muted-foreground">No posts yet.</p>
        ) : (
          <IndexList
            items={posts.map((post) => ({
              href: `/blog/${post.slug}`,
              title: post.title,
              meta: (
                <>
                  <time dateTime={post.date}>{formatDate(post.date)}</time>
                  <span aria-hidden="true"> · </span>
                  {post.readingTime} min read
                </>
              ),
              description: post.description,
            }))}
          />
        )}
      </Container>
    </SiteShell>
  );
}
