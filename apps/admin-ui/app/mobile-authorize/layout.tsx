import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Allow a device',
  description: 'Allow the basefyio app on your phone to use your account.',
  robots: { index: false, follow: false },
};

export default function MobileAuthorizeLayout({ children }: { children: React.ReactNode }) {
  return children;
}
