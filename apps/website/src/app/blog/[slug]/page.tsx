import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Mdx } from "@/components/mdx";
import { Block, IndexList, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { articleSchema } from "@/lib/seo/json-ld";
import { bodyLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getAllPosts, getAllSlugs, getPostBySlug } from "@/lib/content/blog";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getAllSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const post = getPostBySlug(params.slug);
  if (!post) {
    const t = await getTranslations("content.meta");
    return { title: t("notFound"), robots: { index: false } };
  }

  return buildMetadata({
    path: `/blog/${post.slug}`,
    title: post.title,
    description: post.description,
    keywords: post.tags,
    image: post.image,
    type: "article",
    publishedTime: post.date,
    modifiedTime: post.updated ?? post.date,
    authors: [post.author],
  });
}

function formatDate(date: string): string {
  return new Date(date).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default async function BlogPostPage(props: Params) {
  const params = await props.params;
  const post = getPostBySlug(params.slug);
  if (!post) notFound();
  const body = await bodyLanguage(`/blog/${post.slug}`);
  const [t, crumbs, pages] = await Promise.all([
    getTranslations("content.blog"),
    getTranslations("content.breadcrumbs"),
    getTranslations("shell.nav.items"),
  ]);

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/blog/${post.slug}`;
  const related = getAllPosts()
    .filter((p) => p.slug !== post.slug)
    .slice(0, 3);

  return (
    <SiteShell>
      <JsonLd
        data={articleSchema({
          url,
          title: post.title,
          description: post.description,
          datePublished: post.date,
          dateModified: post.updated ?? post.date,
          authorName: post.author,
          image: post.image ? `${base}${post.image}` : undefined,
          siteUrl: base,
        })}
      />

      <Container as="article" {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: crumbs("home"), url: `${base}/` },
            { name: pages("blog.label"), url: `${base}/blog` },
            { name: post.title, url },
          ]}
        />

        <PageHeader
          title={post.title}
          lead={post.description}
          meta={
            <>
              <time dateTime={post.date}>{formatDate(post.date)}</time>
              <span aria-hidden="true"> · </span>
              {t("readingTime", { minutes: post.readingTime })}
              <span aria-hidden="true"> · </span>
              {post.author}
              {post.tags.length > 0 ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {t("tags", { tags: post.tags.join(", ") })}
                </>
              ) : null}
            </>
          }
        />

        <Prose size="lg" className="[&_:is(h2,h3)]:scroll-mt-24">
          <Mdx source={post.content} />
        </Prose>

        {related.length > 0 && (
          <Block title={t("keepReading")}>
            <IndexList
              headingLevel={3}
              items={related.map((r) => ({ href: `/blog/${r.slug}`, title: r.title, description: r.description }))}
            />
          </Block>
        )}

        <div className="mt-10 border-t border-border pt-6">
          <Link href="/blog">{t("back")}</Link>
        </div>
      </Container>
    </SiteShell>
  );
}
