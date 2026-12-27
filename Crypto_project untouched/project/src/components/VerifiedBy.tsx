import { BadgeCheck } from 'lucide-react';
import { useReveal } from '@/hooks/useReveal';

/**
 * Landing-page verification band.
 *
 * This used to list invented audit and insurance partners. None of those
 * engagements exist, so the band now says plainly that no independent
 * verification has been completed yet.
 */
export default function VerifiedBy() {
  const { ref, inView } = useReveal();

  return (
    <section className="py-12 lg:py-16 bg-surface-light-2 dark:bg-surface-dark border-y border-gray-200/50 dark:border-white/5">
      <div
        ref={ref}
        className={`reveal ${inView ? 'in-view' : ''} max-w-7xl mx-auto px-4 sm:px-6 lg:px-8`}
      >
        <div className="flex flex-col items-center text-center">
          <BadgeCheck className="w-6 h-6 text-gray-300 dark:text-gray-600 mb-3" />
          <p className="text-sm font-medium text-gray-500 dark:text-gray-400">
            No independent audits or certifications yet
          </p>
          <p className="mt-2 text-xs text-gray-400 dark:text-gray-500 max-w-xl">
            The platform is in development. No auditor, insurer or certification body has
            reviewed it, so no partner names are shown.
          </p>
        </div>
      </div>
    </section>
  );
}
