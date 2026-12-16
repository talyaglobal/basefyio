// /_md — Material 3 component preview (folder %5Fmd: a plain `_md` folder would be private in the
// app router). Built only when NEXT_PUBLIC_MD_PREVIEW=1 at build time; every other build answers 404,
// so it never exists in production. Not linked, not in the sitemap, noindex.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
// The scoped token blocks let one page show a forced-light and a forced-dark panel side by side.
import '@basefyio/ui/tokens-scoped.css';
import { MdPreview } from './md-preview';

export const metadata: Metadata = {
  title: 'Component preview',
  robots: { index: false, follow: false },
};

const MD_PREVIEW_ENABLED = process.env.NEXT_PUBLIC_MD_PREVIEW === '1';

export default function MdPreviewPage() {
  if (!MD_PREVIEW_ENABLED) notFound();
  return <MdPreview />;
}
