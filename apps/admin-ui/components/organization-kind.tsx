'use client';

import type { ElementType } from 'react';
import {
  Briefcase,
  Building2,
  Code2,
  GraduationCap,
  HeartHandshake,
  Rocket,
  Shapes,
  User,
} from 'lucide-react';
import type { OrganizationKind } from '@/lib/types';

/** A kind without its name: the name and description are messages, `organizations.kind.<value>` (organization-kind-badge.tsx). */
export interface OrganizationKindMeta {
  value: OrganizationKind;
  icon: ElementType;
}

/** The kinds a person can pick; PERSONAL is reserved for the organization made at sign-up. */
export const SELECTABLE_ORGANIZATION_KINDS: OrganizationKindMeta[] = [
  { value: 'COMPANY', icon: Building2 },
  { value: 'STARTUP', icon: Rocket },
  { value: 'AGENCY', icon: Briefcase },
  { value: 'EDUCATION', icon: GraduationCap },
  { value: 'NONPROFIT', icon: HeartHandshake },
  { value: 'OPEN_SOURCE', icon: Code2 },
  { value: 'OTHER', icon: Shapes },
];

const PERSONAL: OrganizationKindMeta = {
  value: 'PERSONAL',
  icon: User,
};

export function kindMeta(kind?: OrganizationKind | null): OrganizationKindMeta {
  if (kind === 'PERSONAL') return PERSONAL;
  return SELECTABLE_ORGANIZATION_KINDS.find((k) => k.value === kind) ?? SELECTABLE_ORGANIZATION_KINDS[0];
}

export function OrganizationKindIcon({ kind, className }: { kind?: OrganizationKind | null; className?: string }) {
  const Icon = kindMeta(kind).icon;
  return <Icon className={className} aria-hidden="true" />;
}
