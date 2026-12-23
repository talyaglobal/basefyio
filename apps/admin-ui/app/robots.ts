import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.basefyio.com';

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/changelog', '/changelog/'],
        disallow: ['/dashboard', '/api/', '/cli-authorize', '/mobile-authorize', '/mobile-callback'],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
