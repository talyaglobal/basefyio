'use client';

import { useParams } from 'next/navigation';
import { FunctionsPage } from '@/components/functions/functions-page';

export default function ProjectFunctionsPage() {
  const { id } = useParams<{ id: string }>();
  return <FunctionsPage projectId={id} />;
}
