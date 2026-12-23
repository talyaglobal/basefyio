import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { LocaleLink } from "@/ui/locale-link";
import { HubHeader } from "@/components/page/hub-header";
import { COVER_TONES, PostCover } from "@/components/page/post-cover";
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
  const [featured, ...rest] = posts;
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
        <HubHeader title={TITLE} lead={DESCRIPTION} />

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
          <div className="flex flex-col gap-10 md:gap-12">
            {featured ? <PostCard post={featured} featured tone={COVER_TONES[0]} /> : null}
            {rest.length > 0 ? (
              <ul className="grid grid-cols-1 gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
                {rest.map((post, i) => (
                  <li key={post.slug}>
                    <PostCard post={post} tone={COVER_TONES[(i + 1) % COVER_TONES.length]} />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}
      </Container>
    </SiteShell>
  );
}

type Post = ReturnType<typeof getAllPosts>[number];

/** A post: its code-drawn cover (decorative, the heading below carries the title), then the description and the date. The whole card is the link. */
function PostCard({ post, tone, featured = false }: { post: Post; tone: (typeof COVER_TONES)[number]; featured?: boolean }) {
  return (
    <article className={featured ? "group relative grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center lg:gap-10" : "group relative flex flex-col gap-4"}>
      <div className={featured ? "lg:col-span-7" : undefined}>
        <PostCover title={post.title} topic={post.tags[0]} tone={tone} large={featured} />
      </div>
      <div className={featured ? "flex flex-col gap-3 lg:col-span-5" : "flex flex-col gap-2"}>
        <p className="text-body-sm text-muted-foreground">
          {featured ? <span className="font-medium text-brand-text">Latest · </span> : null}
          <time dateTime={post.date}>{formatDate(post.date)}</time>
          <span aria-hidden="true"> · </span>
          {post.readingTime} min read
        </p>
        <h2 className={featured ? "text-doc-h2 font-semibold text-foreground md:text-site-h2" : "text-title-sm text-foreground"}>
          <LocaleLink
            href={`/blog/${post.slug}`}
            className="after:absolute after:inset-0 group-hover:text-brand-text focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
          >
            {post.title}
          </LocaleLink>
        </h2>
        <p className="text-body text-muted-foreground">{post.description}</p>
      </div>
    </article>
  );
}
