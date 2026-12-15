'use client';

import { useParams } from 'next/navigation';
import { FunctionDetail } from '@/components/functions/function-detail';

export default function ProjectFunctionDetailPage() {
  const { id, slug } = useParams<{ id: string; slug: string }>();
  return <FunctionDetail projectId={id} slug={decodeURIComponent(slug)} />;
}
