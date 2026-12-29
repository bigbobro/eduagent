'use client';

import { useRouter } from 'next/navigation';
import { RecordsPage } from '@/components/records/RecordsPage';
import { useLearningRecords } from '@/components/records/useLearningRecords';
import { saveCurrentLearnerId } from '@/lib/current-learner';
import { clearChildSkipped } from '@/lib/onboarding-entry';

export default function Page() {
  const router = useRouter();
  const { data, error, learnerChoices, reload } = useLearningRecords({ includeStats: true });
  return (
    <RecordsPage
      key={data?.learnerId}
      name={data?.name ?? ''}
      progress={data?.progress ?? null}
      stats={data?.stats ?? null}
      sessions={data?.sessions ?? null}
      error={error}
      learnerChoices={learnerChoices}
      onRetry={reload}
      onStart={() => router.push('/')}
      onPickLearner={learner => saveCurrentLearnerId(learner.id)}
      onAddLearner={() => {
        clearChildSkipped();
        router.push('/onboarding?step=3');
      }}
    />
  );
}
