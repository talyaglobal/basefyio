import type { JobApplication, JobPosting } from '@prisma/client';
import { OPEN_APPLICATION_SLUG, OPEN_APPLICATION_TITLE } from './careers.constants';

/**
 * What leaves the API. The public shape never carries ids, counts, drafts or timestamps other
 * than the publication dates; the root shapes never carry the address hash or the object key.
 */

export interface PublicPosting {
  slug: string;
  title: string;
  team: string;
  location: string | null;
  workMode: JobPosting['workMode'];
  employmentType: JobPosting['employmentType'] | null;
  compensation: string | null;
  summary: string;
  publishedAt: string | null;
  closesAt: string | null;
  /** True only on the built-in general application. */
  openApplication?: boolean;
  /** Markdown, as written; only on the single-posting answer. */
  about?: string;
  responsibilities?: string;
  requirements?: string;
  niceToHave?: string | null;
  offer?: string | null;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function toPublicPosting(p: JobPosting, withBody: boolean): PublicPosting {
  const base: PublicPosting = {
    slug: p.slug,
    title: p.title,
    team: p.team,
    location: p.location,
    workMode: p.workMode,
    employmentType: p.employmentType,
    compensation: p.compensation,
    summary: p.summary,
    publishedAt: iso(p.publishedAt),
    closesAt: iso(p.closesAt),
  };
  if (!withBody) return base;
  return {
    ...base,
    about: p.about,
    responsibilities: p.responsibilities,
    requirements: p.requirements,
    niceToHave: p.niceToHave,
    offer: p.offer,
  };
}

/** The general application, answered while applications are accepted. Not a database row. */
export function openApplicationPosting(): PublicPosting {
  return {
    slug: OPEN_APPLICATION_SLUG,
    title: OPEN_APPLICATION_TITLE,
    team: 'Any team',
    location: null,
    workMode: null,
    employmentType: null,
    compensation: null,
    summary: "Don't see your role? Tell us what you would build.",
    publishedAt: null,
    closesAt: null,
    openApplication: true,
    about:
      'Not every role we will need is listed here. If you can see yourself working on basefyio, tell us what you ' +
      'would build and why. A person reads every application.',
    responsibilities:
      'Tell us which part of the platform you would like to work on: the API and the database layer, the ' +
      'dashboard, the client SDKs, the infrastructure, or the documentation and the developer community.',
    requirements:
      '- Something real you built, explained in your own words. Public code is welcome, not required.\n' +
      '- A clear idea of what you would like to do here, in the "What would you like to work on?" field.',
    niceToHave: null,
    offer: null,
  };
}

/** Root list row: enough for the table, no long answers. */
export function toApplicationRow(a: JobApplication) {
  return {
    id: a.id,
    reference: a.reference,
    postingId: a.postingId,
    postingTitle: a.postingTitle,
    fullName: a.fullName,
    email: a.email,
    location: a.location,
    status: a.status,
    rating: a.rating,
    talentPoolConsent: a.talentPoolConsent,
    hasCv: !!a.cvKey,
    retainUntil: a.retainUntil.toISOString(),
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

/** Root detail: every answer, the CV's metadata (not its key), never the address hash. */
export function toApplicationDetail(a: JobApplication) {
  return {
    ...toApplicationRow(a),
    phone: a.phone,
    githubUrl: a.githubUrl,
    linkedinUrl: a.linkedinUrl,
    websiteUrl: a.websiteUrl,
    proudOf: a.proudOf,
    interest: a.interest,
    availability: a.availability,
    note: a.note,
    heardFrom: a.heardFrom,
    cv: a.cvKey
      ? { fileName: a.cvFileName, mime: a.cvMime, size: a.cvSize, sha256: a.cvSha256 }
      : null,
    consentNoticeAt: a.consentNoticeAt.toISOString(),
    consentNoticeVersion: a.consentNoticeVersion,
    userAgent: a.userAgent,
  };
}
