import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Back to the app',
  description: 'Finish signing in to the basefyio app.',
  robots: { index: false, follow: false },
};

export default function MobileCallbackLayout({ children }: { children: React.ReactNode }) {
  return children;
}
