import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs, sectionTrail } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { Mdx } from "@/components/mdx";
import { Block, IndexList, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { articleSchema } from "@/lib/seo/json-ld";
import { EnglishOnlyNotice } from "@/components/i18n/english-only-notice";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getAllPosts, getAllSlugs, getPostBySlug } from "@/lib/content/blog";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { RecordText } from "@/ui/record-text";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return getAllSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata(props: Params): Promise<Metadata> {
  const params = await props.params;
  const post = getPostBySlug(params.slug, (await getSiteLocale()).locale);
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

export default async function BlogPostPage(props: Params) {
  const params = await props.params;
  const post = getPostBySlug(params.slug, (await getSiteLocale()).locale);
  if (!post) notFound();
  const [t, language, { locale }] = await Promise.all([getTranslations("content.blog"), recordLanguage(), getSiteLocale()]);
  const body = language(`/blog/${post.slug}`);

  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const url = `${base}/blog/${post.slug}`;
  const trail = await sectionTrail(base, "blog");
  const related = getAllPosts(locale)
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

      <Container as="article" className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            ...trail,
            { name: post.title, url, language: body },
          ]}
        />
        <EnglishOnlyNotice className="mb-6" />

        <PageHeader
          title={post.title}
          lead={post.description}
          language={body}
          meta={
            <>
              <time dateTime={post.date}>{formatDate(post.date, locale)}</time>
              <span aria-hidden="true"> · </span>
              {t("readingTime", { minutes: post.readingTime })}
              <span aria-hidden="true"> · </span>
              <RecordText language={body}>{post.author}</RecordText>
              {post.tags.length > 0 ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {t.rich("tags", { list: () => <RecordText language={body}>{post.tags.join(", ")}</RecordText> })}
                </>
              ) : null}
            </>
          }
        />

        <Prose size="lg" className="[&_:is(h2,h3)]:scroll-mt-24" {...body}>
          <Mdx source={post.content} />
        </Prose>

        {related.length > 0 && (
          <Block title={t("keepReading")}>
            <IndexList
              headingLevel={3}
              items={related.map((r) => ({ href: `/blog/${r.slug}`, title: r.title, description: r.description, language: language(`/blog/${r.slug}`) }))}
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
