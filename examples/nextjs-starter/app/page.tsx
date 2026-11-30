'use client';

import { useCallback, useEffect, useState } from 'react';
import { basefyio } from '@/lib/basefyio';

type Todo = { id: number; title: string; done: boolean };
type FileRow = { name?: string; path?: string };

const BUCKET = 'uploads';

export default function Home() {
  const [signedIn, setSignedIn] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSignedIn(!!basefyio.auth.getSession());
    setReady(true);
    const { unsubscribe } = basefyio.auth.onAuthStateChange(() => setSignedIn(!!basefyio.auth.getSession()));
    return unsubscribe;
  }, []);

  if (!ready) return null;
  return (
    <main>
      <h1>basefyio starter</h1>
      {signedIn ? <App /> : <AuthForm />}
    </main>
  );
}

function AuthForm() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage('');
    if (mode === 'signup') {
      const { error } = await basefyio.auth.signUp({ email, password });
      setMessage(error ? error.message : 'Account created. Check your inbox if email verification is on, then sign in.');
      if (!error) setMode('signin');
    } else {
      const { error } = await basefyio.auth.signIn({ email, password });
      if (error) setMessage(error.message);
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'grid', gap: 8 }}>
      <h2>{mode === 'signin' ? 'Sign in' : 'Create account'}</h2>
      <input type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" required minLength={8} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button type="submit">{mode === 'signin' ? 'Sign in' : 'Sign up'}</button>
      <button type="button" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
        {mode === 'signin' ? 'Need an account? Sign up' : 'Have an account? Sign in'}
      </button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

function App() {
  return (
    <>
      <button onClick={() => basefyio.auth.signOut()}>Sign out</button>
      <Todos />
      <Files />
    </>
  );
}

function Todos() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await basefyio.from('todos').select('*').order('id', { ascending: true });
    if (error) setError(error.message);
    else setTodos((data ?? []) as Todo[]);
  }, []);

  const [room] = useState(() => basefyio.realtime.channel('todos-screen'));

  useEffect(() => {
    load();
    // Realtime. Two sources refresh the list:
    //  - 'todos-changed' broadcasts, sent by this app after each write (works for every write the
    //    SDK makes, because SDK queries run as SQL and do not produce database change events);
    //  - data_change events for rows written through the REST API (turn realtime on for the
    //    `todos` table in Dashboard > your project > Realtime).
    room
      .on('broadcast', { event: 'todos-changed' }, () => load())
      .on('data_change', { table: 'todos', event: '*' }, () => load());
    room.subscribe().catch(() => {});
    return () => room.unsubscribe();
  }, [load, room]);

  const changed = useCallback(() => {
    load();
    room.send({ event: 'todos-changed' }).catch(() => {});
  }, [load, room]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    const { error } = await basefyio.from('todos').insert({ title: title.trim() });
    if (error) return setError(error.message);
    setTitle('');
    changed();
  }

  return (
    <section>
      <h2>Todos</h2>
      <form onSubmit={add} style={{ display: 'flex', gap: 8 }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?" style={{ flex: 1 }} />
        <button type="submit">Add</button>
      </form>
      {error && <p role="alert">{error} (did you run schema.sql?)</p>}
      <ul>
        {todos.map((t) => (
          <li key={t.id}>
            <label>
              <input
                type="checkbox"
                checked={t.done}
                onChange={async () => { await basefyio.from('todos').update({ done: !t.done }).eq('id', t.id); changed(); }}
              />{' '}
              <span style={{ textDecoration: t.done ? 'line-through' : 'none' }}>{t.title}</span>
            </label>{' '}
            <button onClick={async () => { await basefyio.from('todos').delete().eq('id', t.id); changed(); }}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Files() {
  const [files, setFiles] = useState<FileRow[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data, error } = await basefyio.storage.from(BUCKET).list();
    if (error) setError(error.message);
    else setFiles((data ?? []) as FileRow[]);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const { error } = await basefyio.storage.from(BUCKET).upload(file.name, file, { contentType: file.type });
    if (error) setError(error.message);
    e.target.value = '';
    load();
  }

  return (
    <section>
      <h2>Files</h2>
      <input type="file" onChange={onPick} />
      {error && <p role="alert">{error} (create a bucket named "{BUCKET}" first)</p>}
      <ul>
        {files.map((f) => {
          const name = f.path ?? f.name ?? '';
          return (
            <li key={name}>
              <a
                href="#"
                onClick={async (e) => {
                  e.preventDefault();
                  const { data } = await basefyio.storage.from(BUCKET).createSignedUrl(name, 60);
                  const url = (data as any)?.signedUrl ?? (data as any)?.url;
                  if (url) window.open(url, '_blank');
                }}
              >
                {name}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
