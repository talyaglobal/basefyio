import { notFound } from 'next/navigation';

/**
 * An address no dashboard page answers. Without this route it is the root's 404, which has neither the
 * sidebar nor the header; from here the dashboard's own not-found page takes over (../not-found.tsx).
 */
export default function UnknownDashboardPage() {
  notFound();
}
