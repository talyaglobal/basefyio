import { redirect } from 'next/navigation';

/** The profile page became the account page. The address stays, so old links and bookmarks keep working. */
export default function ProfilePage() {
  redirect('/dashboard/account');
}
