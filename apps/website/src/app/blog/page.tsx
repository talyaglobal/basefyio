import type { Metadata } from "next";
import { useLocale, useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { LocaleLink } from "@/ui/locale-link";
import { HubHeader } from "@/components/page/hub-header";
import { COVER_TONES, PostCover } from "@/components/page/post-cover";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { formatDate } from "@/lib/i18n/dates";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getAllPosts } from "@/lib/content/blog";
import { Container } from "@/ui/container";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.blog.meta");
  return buildMetadata({
    path: "/blog",
    title: t("title"),
    description: t("description"),
    keywords: ["basefyio blog", "backend tutorials", "database guides"],
  });
}

export default async function BlogIndex() {
  const posts = getAllPosts((await getSiteLocale()).locale);
  const [t, language] = await Promise.all([getTranslations("content.blog"), recordLanguage()]);
  const [featured, ...rest] = posts;
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          posts.map((p) => ({
            name: p.title,
            url: `${base}/blog/${p.slug}`,
            description: p.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("title")} lead={t("meta.description")} />

        <HubIntro
          base={base}
          path="/blog"
          name={t("meta.name")}
          description={t("meta.description")}
          paragraphs={[t("intro.topics"), t("intro.posts"), t("intro.order")]}
          items={posts.map((p) => ({ name: p.title, url: `${base}/blog/${p.slug}` }))}
        />

        {posts.length === 0 ? (
          <p className="text-prose text-muted-foreground">{t("empty")}</p>
        ) : (
          <div className="flex flex-col gap-10 md:gap-12">
            {featured ? <PostCard post={featured} language={language(`/blog/${featured.slug}`)} featured tone={COVER_TONES[0]} /> : null}
            {rest.length > 0 ? (
              <ul className="grid grid-cols-1 gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
                {rest.map((post, i) => (
                  <li key={post.slug}>
                    <PostCard post={post} language={language(`/blog/${post.slug}`)} tone={COVER_TONES[(i + 1) % COVER_TONES.length]} />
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
function PostCard({ post, language, tone, featured = false }: { post: Post; language: TextLanguage; tone: (typeof COVER_TONES)[number]; featured?: boolean }) {
  const t = useTranslations("content.blog");
  const locale = useLocale();
  return (
    <article className={featured ? "group relative grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center lg:gap-10" : "group relative flex flex-col gap-4"}>
      <div className={featured ? "lg:col-span-7" : undefined} {...language}>
        <PostCover title={post.title} topic={post.tags[0]} tone={tone} large={featured} />
      </div>
      <div className={featured ? "flex flex-col gap-3 lg:col-span-5" : "flex flex-col gap-2"}>
        <p className="text-body-sm text-muted-foreground">
          {featured ? <span className="font-medium text-brand-text">{t("latest")}</span> : null}
          <time dateTime={post.date}>{formatDate(post.date, locale)}</time>
          <span aria-hidden="true"> · </span>
          {t("readingTime", { minutes: post.readingTime })}
        </p>
        <h2 className={featured ? "text-doc-h2 font-semibold text-foreground md:text-site-h2" : "text-title-sm text-foreground"} {...language}>
          <LocaleLink
            href={`/blog/${post.slug}`}
            className="after:absolute after:inset-0 group-hover:text-brand-text focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
          >
            {post.title}
          </LocaleLink>
        </h2>
        <p className="text-body text-muted-foreground" {...language}>{post.description}</p>
      </div>
    </article>
  );
}
