import { JobEmploymentType, Prisma } from '@prisma/client';

/**
 * The three DRAFT postings offered on first start. Drafts are never public. They have no
 * location and no compensation on purpose: publishing asks for a location (or the Remote work
 * mode), so the owner has to decide where and on what terms before anyone can apply.
 */
export const DRAFT_POSTINGS: ReadonlyArray<Prisma.JobPostingCreateManyInput> = [
  {
    slug: 'backend-engineer',
    title: 'Backend Engineer',
    team: 'Platform',
    employmentType: JobEmploymentType.FULL_TIME,
    sortOrder: 10,
    summary:
      'Work on the platform API that provisions and runs every basefyio project: databases, sign-in, storage, realtime and functions.',
    about: [
      'basefyio gives every project its own SQL database, with sign-in, file storage, realtime and server-side functions on top.',
      'All of it is driven by one platform API: a NestJS service with Prisma over PostgreSQL, Redis for rate limits and',
      'caches, MinIO for objects and Keycloak for identity, deployed on Kubernetes. You would work on that API and on the',
      'services around it, with a small team that releases often and in small steps.',
    ].join(' '),
    responsibilities: [
      '- Build and change API modules in NestJS: projects, the REST data layer over each project database, storage, authentication, billing and the root console.',
      '- Write Prisma schema changes and hand-written, backward-compatible SQL migrations (expand first, contract later), so old and new versions can run side by side during a release.',
      '- Keep tenant isolation correct: every route checks who is asking and which project it may reach.',
      '- Write Jest specs for what you change, including the failure paths: a timeout, a refused payment, a duplicate request.',
      '- Investigate production problems from logs, metrics and the status page, and fix the cause rather than the symptom.',
      '- Review other people\'s changes and write down decisions in the docs.',
    ].join('\n'),
    requirements: [
      '- Several years of building and running backend services in TypeScript or Node.js.',
      '- Good working knowledge of PostgreSQL: schema design, indexes, transactions, reading a query plan.',
      '- Experience with an HTTP framework (NestJS, Express or similar) and with an ORM or query builder.',
      '- You test your own work and you care what happens to it after it is deployed.',
      '- Clear written English: most of our discussion happens in writing.',
    ].join('\n'),
    niceToHave: [
      '- Experience with Kubernetes, Docker and running stateful services.',
      '- Redis, message queues (RabbitMQ) or object storage (S3, MinIO).',
      '- OAuth 2.0 / OpenID Connect, or Keycloak specifically.',
      '- Stripe or another billing integration.',
    ].join('\n'),
    offer: null,
  },
  {
    slug: 'frontend-engineer',
    title: 'Frontend Engineer',
    team: 'Product',
    employmentType: JobEmploymentType.FULL_TIME,
    sortOrder: 20,
    summary:
      'Build the basefyio dashboard and website in Next.js and React: the screens where people create projects and work with their data.',
    about: [
      'The basefyio dashboard is where developers create projects, edit tables, write SQL, manage users and storage, and',
      'watch usage and billing. It is a Next.js and React application styled with Tailwind, talking to the platform API.',
      'The public website is a separate Next.js app. You would own large parts of both, from a new screen to the',
      'details of a form, in a team that releases often and measures what it ships.',
    ].join(' '),
    responsibilities: [
      '- Build and improve dashboard screens: the table editor, the SQL editor, storage, authentication settings, usage and billing.',
      '- Work with the shared design tokens and components so the product looks and behaves the same everywhere, in light and dark themes.',
      '- Make every screen usable by keyboard and screen reader, and fast on a slow connection.',
      '- Handle the hard states honestly: loading, empty, errors, expired sessions, a request that fails halfway.',
      '- Write tests (Vitest) for what you build, and keep releases safe for people with the old version open.',
      '- Work directly with the API code when a screen needs a change on the server.',
    ].join('\n'),
    requirements: [
      '- Several years of building production web applications with React and TypeScript.',
      '- Experience with Next.js (App Router) or a comparable framework, and with CSS at a level where layouts do what you intend.',
      '- Working knowledge of accessibility: semantic HTML, focus management, labels and error messages.',
      '- You can read an API response and an error log, not only a design.',
      '- Clear written English.',
    ].join('\n'),
    niceToHave: [
      '- Tailwind CSS and a component library built on Radix primitives.',
      '- Data-heavy interfaces: grids, editors, charts.',
      '- Experience with realtime updates over WebSockets or server-sent events.',
    ].join('\n'),
    offer: null,
  },
  {
    slug: 'developer-advocate',
    title: 'Developer Advocate',
    team: 'Developer relations',
    employmentType: JobEmploymentType.FULL_TIME,
    sortOrder: 30,
    summary:
      'Help developers succeed with basefyio: write guides and examples, answer questions, and bring what you learn back to the team.',
    about: [
      'basefyio is used by developers who want a backend without running one: a SQL database per project, sign-in,',
      'storage, realtime and functions, reached through REST and client SDKs (JavaScript, Python, Go, Swift, Dart) and a',
      'CLI. You would be the person who makes that easy to learn, and who tells the team where it is still hard.',
    ].join(' '),
    responsibilities: [
      '- Write and maintain guides, tutorials and example apps that run as written, against the current release.',
      '- Answer questions from developers and turn repeated questions into documentation or product fixes.',
      '- Test new features before release from the point of view of someone using them for the first time.',
      '- Read feedback and support threads, and file clear, reproducible reports for the engineers.',
      '- Speak and write about building with basefyio without overstating what it does.',
    ].join('\n'),
    requirements: [
      '- Experience building applications yourself, in JavaScript/TypeScript and at least one other language.',
      '- Comfort with SQL and with HTTP APIs: you can explain a query, a token or an error message to someone else.',
      '- A record of technical writing, talks, videos or open-source work that you can point us to.',
      '- Clear written English.',
    ].join('\n'),
    niceToHave: [
      '- Experience with mobile development (Swift, Flutter) or with Python or Go.',
      '- Turkish, in addition to English.',
    ].join('\n'),
    offer: null,
  },
];
