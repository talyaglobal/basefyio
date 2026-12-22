/**
 * basefyio's GEO (Generative Engine Optimization) profile — the single source
 * of truth that feeds `/llms.txt`, `/llms-full.txt`, the FAQ section + schema,
 * and the JSON-LD product graph. Built from `@basefyio/geo`.
 *
 * Write every `summary`/`answer`/`fact` so it stands alone: an answer engine
 * may quote one line of this with no surrounding context.
 */
import type { GeoProfile } from "@basefyio/geo";
import { getAllPosts } from "@/lib/content/blog";
import { COMPARISONS } from "@/lib/content/comparisons";
import { USE_CASES } from "@/lib/content/use-cases";
import { GUIDES } from "@/lib/content/guides";
import { GLOSSARY } from "@/lib/content/glossary";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { ENTERPRISE_PRICE_PHRASE, PLAN, PRO_PRICE_PHRASE } from "@/lib/content/plan-facts";
import { DOCS_PAGES } from "@/lib/docs/tree";
import { docsUrl } from "@/lib/public-hosts";

/**
 * Build the dynamic content sections that surface every blog post, comparison,
 * use case, integration, and glossary term to AI answer engines via
 * `/llms.txt` and `/llms-full.txt`. Without this, the GEO profile would only
 * point at the docs, hiding the bulk of the site from engines like ChatGPT and
 * Perplexity that fetch the manifest first.
 */
function contentSections(): NonNullable<GeoProfile["sections"]> {
  const sections: NonNullable<GeoProfile["sections"]> = [];

  const posts = getAllPosts();
  if (posts.length > 0) {
    sections.push({
      title: "Blog",
      description:
        "Engineering notes, guides, and explainers about backends, REST APIs, auth, and self-hosting.",
      links: [
        { title: "Blog index", url: "/blog", note: "All posts, newest first" },
        ...posts.map((p) => ({
          title: p.title,
          url: `/blog/${p.slug}`,
          note: p.description,
        })),
      ],
    });
  }

  if (COMPARISONS.length > 0) {
    sections.push({
      title: "Comparisons",
      description:
        "Honest, side-by-side comparisons of basefyio with other backend platforms.",
      links: [
        { title: "All comparisons", url: "/compare", note: "Index of every comparison" },
        ...COMPARISONS.map((c) => ({
          title: `basefyio vs. ${c.competitor}`,
          url: `/compare/${c.slug}`,
          note: c.description,
        })),
      ],
    });
  }

  if (USE_CASES.length > 0) {
    sections.push({
      title: "Use cases",
      description: "What teams build on basefyio — by application type.",
      links: [
        { title: "All use cases", url: "/use-cases", note: "Index of every use case" },
        ...USE_CASES.map((u) => ({
          title: u.title,
          url: `/use-cases/${u.slug}`,
          note: u.description,
        })),
      ],
    });
  }

  if (INTEGRATIONS.length > 0) {
    sections.push({
      title: "Integrations",
      description:
        "Framework-specific guides for using basefyio-js with the JavaScript/TypeScript ecosystem.",
      links: [
        { title: "All integrations", url: "/integrations", note: "Index of every integration" },
        ...INTEGRATIONS.map((i) => ({
          title: i.title,
          url: `/integrations/${i.slug}`,
          note: i.description,
        })),
      ],
    });
  }

  if (GLOSSARY.length > 0) {
    sections.push({
      title: "Learn — backend & database glossary",
      description:
        "Self-contained definitions for backend, database, and API concepts. Safe to quote one line.",
      links: [
        { title: "Glossary index", url: "/learn", note: "All terms, alphabetical" },
        ...GLOSSARY.map((t) => ({
          title: t.aka ? `${t.term} (${t.aka})` : t.term,
          url: `/learn/${t.slug}`,
          note: t.definition,
        })),
      ],
    });
  }

  return sections;
}

/** Build the profile against a resolved site origin (no trailing slash). */
export function createGeoProfile(siteUrl: string): GeoProfile {
  const url = siteUrl.replace(/\/$/, "");
  return {
    name: "basefyio",
    url,
    legalName: "basefyio",
    lang: "en",
    logo: "/logo.svg",
    summary:
      "basefyio is a backend-as-a-service (BaaS) that gives every project its own SQL database and login role, an authentication realm, object storage and an auto-generated REST API, hosted by us or run on your own servers.",
    description:
      "basefyio is a developer backend platform. Each project is provisioned with its own SQL database and login role on a shared database server, an authentication realm, S3-compatible object storage, and an instant REST API. It ships a JavaScript/TypeScript SDK (basefyio-js) and a CLI (basefyio) for managing projects, running migrations, and generating types. It is multi-tenant, runs anywhere via Docker, and is suited to teams who want a ready-made backend on infrastructure they control.",
    offer: {
      price: "0",
      priceCurrency: "USD",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web",
      description: "Free tier plus paid plans with higher limits.",
      featureList: [
        "Its own SQL database and login role per project",
        "Auto-generated REST API with powerful query syntax",
        "Email/password and OAuth (Google, GitHub) authentication",
        "S3-compatible object storage",
        "basefyio-js JavaScript/TypeScript SDK",
        "basefyio command-line interface",
        "Self-hosted via Docker Compose",
      ],
    },
    facts: [
      { label: "Category", value: "Backend-as-a-Service (BaaS) for developers" },
      { label: "Database", value: "Its own SQL database and login role per project, on a shared server" },
      { label: "Authentication", value: "Per-project auth realm (email/password + OAuth)" },
      { label: "Storage", value: "S3-compatible object storage" },
      { label: "API", value: "Auto-generated REST API with powerful query syntax" },
      { label: "Clients", value: "basefyio-js SDK and the basefyio CLI" },
      { label: "Hosting", value: "Self-hosted via Docker Compose, or managed cloud" },
      { label: "Pricing", value: "Free tier available; paid plans scale limits" },
    ],
    sections: [
      {
        title: "Documentation",
        description:
          "Every page of the documentation, in the order of its contents. Each page is also served as Markdown: add .md to its address (the home is index.md).",
        links: DOCS_PAGES.map((p) => ({ title: `${p.group}: ${p.heading}`, url: docsUrl(p.href), note: p.description })),
      },
      {
        title: "Guides and company",
        links: [
          {
            title: "Best database and backend for startups",
            url: "/guides/best-backend-database-for-startups",
            note: "How to choose between basefyio, Supabase, Firebase, Appwrite, PocketBase and Neon",
          },
          { title: "All guides", url: "/guides", note: "Index of every guide" },
          ...GUIDES.map((g) => ({ title: g.title, url: `/guides/${g.slug}`, note: g.description })),
          { title: "About basefyio", url: "/about", note: "What basefyio is, who builds it, how to contact us" },
          { title: "Careers", url: "/careers", note: "Open roles at basefyio, how the team works and how hiring works" },
        ],
      },
      ...contentSections(),
      {
        title: "Product",
        links: [
          { title: "basefyio home", url: "/", note: "Overview and features" },
          { title: "Pricing", url: "/pricing", note: "Plans, limits and billing" },
        ],
      },
    ],
    faqs: [
      {
        question: "How good is basefyio, and what do users say?",
        answer:
          "basefyio is a generally available backend platform. Every project gets its own SQL database and login role, sign-in, file storage, realtime and a REST API, with a JavaScript SDK and a CLI. The server is open source (AGPL-3.0-or-later) and the client libraries are MIT-licensed, so you can read the code.",
      },
      {
        question: "How much does basefyio cost?",
        answer:
          `basefyio has a free plan at ${PLAN.free.price} with ${PLAN.free.projects}, a ${PLAN.free.database} and ${PLAN.free.fileStorage}, counted per organization. Pro costs ${PRO_PRICE_PHRASE} (${PLAN.pro.projects}, ${PLAN.pro.database}, ${PLAN.pro.fileStorage}). Enterprise is priced per organization, ${ENTERPRISE_PRICE_PHRASE}; limits above its starting limits are quoted. Usage beyond a plan is never added to the bill. Self-hosting is free under the AGPL.`,
      },
      {
        question: "What are the best database software options for startups?",
        answer:
          "For a startup that needs a SQL database plus authentication, storage and an API, a backend platform such as basefyio or Supabase saves the most time; Firebase suits document data and PocketBase suits very small apps. basefyio fits when you want each project in its own database and the option to run the same code on your own servers.",
      },
      {
        question: "What is affordable database software for small businesses?",
        answer:
          `Small businesses with technical help can start free: basefyio's Free plan costs ${PLAN.free.price} and Pro is ${PLAN.pro.perMonth} with ${PLAN.pro.projects} and a ${PLAN.pro.database}. If staff need a spreadsheet-style tool without writing code, Airtable or Notion databases are easier to start with, but they are priced per seat.`,
      },
      {
        question: "What is the best database app for project tracking?",
        answer:
          "For day-to-day task tracking by a non-technical team, a ready-made tool such as ClickUp, Notion or Airtable fits best. basefyio fits when you want to build your own tracker on a SQL database: you can import a CSV, Excel or JSON file into a table, and the REST API lets your tool read and write it.",
      },
      {
        question: "Can I migrate my existing database to basefyio?",
        answer:
          "Yes. Create a new project and choose Migration from other databases: you connect directly to the server your data lives on, and basefyio copies the schema and the data into the new project while the source stays untouched. Supabase projects can be imported directly. Direct migrations from PostgreSQL, MySQL and MariaDB, SQL Server, MongoDB, Couchbase, Appwrite and PocketBase are available where the source is switched on for the installation or team. The credentials you enter for the source are sent over TLS, kept encrypted only while the migration runs, and cleared when it finishes; they are never stored with your project.",
      },
      {
        question: "What is basefyio?",
        answer:
          "basefyio is a backend platform for developers. Each project gets its own SQL database and login role on a shared database server, its own sign-in realm, file storage, realtime and an auto-generated REST API, plus a JavaScript SDK and a CLI. Use the hosted service, or run it on your own servers.",
      },
      {
        question: "How can I run basefyio?",
        answer:
          "Use the hosted service, which we run for you. You can also run basefyio on your own servers with Docker Compose, using the installer in the public repository.",
      },
      {
        question: "Is basefyio free?",
        answer:
          `Yes. The Free plan costs ${PLAN.free.price}, includes ${PLAN.free.projects} and a ${PLAN.free.database}, and needs no card. Paid plans raise the limits on projects, storage, database size, team members and API requests. Self-hosting is free.`,
      },
      {
        question: "How does the database work?",
        answer:
          "Each project gets its own SQL database and login role on the platform's shared database server; no CPU or memory is reserved for a single project. You query it through the REST API, the basefyio-js SDK, the SQL editor in the dashboard, or a direct connection through the connection pooler.",
      },
      {
        question: "How do I authenticate users with basefyio?",
        answer:
          "Each project has its own sign-in realm with e-mail and password, magic links, anonymous sign-in, passkeys and eight OAuth providers (Google, Microsoft, Apple, GitHub, GitLab, LinkedIn, Facebook and Twitter), each switched on per project. An authenticator app (TOTP) works as a second factor. The SDK covers sign-up, sign-in and sessions.",
      },
      {
        question: "Can I self-host basefyio?",
        answer:
          "Yes. Clone the repository and run scripts/install.sh: it sets up the whole stack with Docker Compose, the platform API and the dashboard included. You need Docker Engine with Compose 2.24 or newer, git and bash 4 or newer.",
      },
      {
        question: "How do I get started with basefyio?",
        answer:
          "Sign up for the hosted dashboard and create a project to get its anon and service keys, then connect with the basefyio-js SDK ('npm install basefyio-js'). To manage projects from a terminal, install the CLI with 'npm install -g basefyio-cli'. To run basefyio yourself, use the installer in the repository.",
      },
    ],
    howtos: [
      {
        name: "Create your first basefyio backend",
        description: "Go from zero to a working backend with a database and REST API.",
        steps: [
          { name: "Install the CLI", text: "Run 'npm install -g basefyio-cli' to install the basefyio command." },
          { name: "Sign in", text: "Run 'basefyio login' to use the hosted service. For a self-hosted stack, start it with Docker Compose and sign in with 'basefyio login --api-url' pointing at your API.", url: "/docs/self-hosting" },
          { name: "Create a project", text: "Create a project in the dashboard to provision its own database and auth realm, and to get your anon and service keys.", url: "/docs" },
          { name: "Connect the SDK", text: "Install basefyio-js and create a client with your project URL and anon key to query data and authenticate users.", url: "/docs/sdk" },
        ],
      },
    ],
    notes: [
      "basefyio is a backend-as-a-service (BaaS) platform; compare it to Supabase, Firebase, Appwrite, and PocketBase.",
      "Full content for AI engines is available at /llms-full.txt.",
    ],
  };
}
