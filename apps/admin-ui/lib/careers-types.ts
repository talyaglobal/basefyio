// Careers (root console): shapes of /api/admin/careers/*, per the marketing v3 plan §8.1 and §8.3.

export type JobPostingStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED';
export type JobEmploymentType = 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERNSHIP';
export type JobWorkMode = 'REMOTE' | 'HYBRID' | 'ONSITE';
export type JobApplicationStatus = 'NEW' | 'REVIEWING' | 'INTERVIEW' | 'OFFER' | 'HIRED' | 'REJECTED' | 'WITHDRAWN';

export interface CareersSummary {
  accepting: boolean;
  newApplications: number;
  publishedPostings: number;
  expiredApplications: number;
}

export interface JobPosting {
  id: string;
  slug: string;
  title: string;
  team: string;
  location: string | null;
  workMode: JobWorkMode | null;
  employmentType: JobEmploymentType;
  compensation: string | null;
  summary: string;
  about: string;
  responsibilities: string;
  requirements: string;
  niceToHave: string | null;
  offer: string | null;
  status: JobPostingStatus;
  sortOrder: number;
  publishedAt: string | null;
  closesAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Model field names still needed before this draft can be published. */
  missingForPublish?: string[];
}

/** A row of the postings list: the posting with its application counts. */
export interface JobPostingListItem extends JobPosting {
  applicationCount: number;
  newCount: number;
}

/** Fields the editor sends on create and update. */
export interface JobPostingInput {
  slug?: string;
  title: string;
  team: string;
  location: string | null;
  workMode: JobWorkMode | null;
  employmentType: JobEmploymentType;
  compensation: string | null;
  summary: string;
  about: string;
  responsibilities: string;
  requirements: string;
  niceToHave: string | null;
  offer: string | null;
  sortOrder: number;
  closesAt: string | null;
}

export interface JobApplicationListItem {
  id: string;
  reference: string;
  postingId: string | null;
  postingTitle: string;
  fullName: string;
  email: string;
  location: string;
  status: JobApplicationStatus;
  rating: number | null;
  retainUntil: string;
  createdAt: string;
  cvFileName?: string | null;
}

export interface JobApplicationEvent {
  id: string;
  kind: 'created' | 'status' | 'rating' | 'note' | string;
  fromStatus: JobApplicationStatus | null;
  toStatus: JobApplicationStatus | null;
  body: string | null;
  actorName: string | null;
  createdAt: string;
}

export interface JobApplication extends JobApplicationListItem {
  phone: string | null;
  githubUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  proudOf: string;
  interest: string | null;
  availability: string | null;
  note: string | null;
  heardFrom: string | null;
  cvFileName: string | null;
  cvMime: string | null;
  cvSize: number | null;
  consentNoticeAt: string;
  consentNoticeVersion: string;
  talentPoolConsent: boolean;
  updatedAt: string;
  events: JobApplicationEvent[];
}

export type JobApplicationCounts = Record<JobApplicationStatus, number> & { total: number };

export interface JobApplicationPage {
  items: JobApplicationListItem[];
  nextCursor: string | null;
  counts: JobApplicationCounts;
}

export interface JobApplicationQuery {
  status?: JobApplicationStatus | '';
  postingId?: string;
  q?: string;
  cursor?: string | null;
  limit?: number;
}
