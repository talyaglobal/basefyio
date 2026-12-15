import { Zap } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';

/** Neutral state for a project where Functions is not open: no error, no call to action that cannot work. */
export function FunctionsUnavailable() {
  return (
    <EmptyState
      icon={Zap}
      title="Functions is not available for this project"
      description="It is not turned on for this project or its plan. Nothing is wrong with your project."
    />
  );
}
