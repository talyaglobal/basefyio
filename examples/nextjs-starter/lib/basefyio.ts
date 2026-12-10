import { createClient } from 'basefyio-js';

// One client for the whole app. It keeps the session, refreshes the token and is used for
// database, storage and realtime alike.
export const basefyio = createClient({
  projectId: process.env.NEXT_PUBLIC_BASEFYIO_PROJECT_ID!,
  apiKey: process.env.NEXT_PUBLIC_BASEFYIO_ANON_KEY!,
  auth: { persistSession: true }, // stay signed in across reloads
  ...(process.env.NEXT_PUBLIC_BASEFYIO_API_URL ? { apiUrl: process.env.NEXT_PUBLIC_BASEFYIO_API_URL } : {}),
});
