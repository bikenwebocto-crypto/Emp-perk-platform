'use client';

import { RequiredMark } from '@/components/ui/info-tip'
import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';

export function MfaVerifyClient() {
  const router = useRouter();
  const didInitializeRef = useRef(false);
  const [factorId, setFactorId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isNavigating, startNavigation] = useTransition();

  useEffect(() => {
    if (didInitializeRef.current) return;
    didInitializeRef.current = true;

    const loadFactor = async () => {
      try {
        const { data, error: factorsError } = await supabase.auth.mfa.listFactors();

        if (factorsError) {
          throw factorsError;
        }

        const verifiedTotpFactor = (data?.all ?? []).find(
          (factor) => factor.factor_type === 'totp' && factor.status === 'verified',
        );

        if (!verifiedTotpFactor) {
          router.replace('/mfa/setup');
          return;
        }

        setFactorId(verifiedTotpFactor.id);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load MFA factor.');
      } finally {
        setIsLoading(false);
      }
    };

    void loadFactor();
  }, [router]);

  const isBusy = isVerifying || isNavigating;

  const handleVerify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isBusy) return;

    // Show loading immediately; it stays on until /admin has rendered.
    flushSync(() => {
      setError('');
      setIsVerifying(true);
    });

    try {
      const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (verifyError) {
        throw verifyError;
      }

      // isNavigating stays true until the /admin route finishes rendering.
      startNavigation(() => {
        router.replace('/admin');
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
      setIsVerifying(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-xl items-center justify-center px-4 py-12">
      <div className="w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="text-2xl font-semibold text-slate-900">Verify your authenticator code</h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter the 6-digit code from your authenticator app to continue to the dashboard.
        </p>

        {error && (
          <div className="mt-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}

        {isLoading ? (
          <div className="mt-6 text-sm text-slate-500">Loading verification…</div>
        ) : (
          <form onSubmit={handleVerify} className="mt-6 space-y-4">
            <label className="block text-sm font-medium text-slate-700">
              6-digit code<RequiredMark />
              <input
                value={code}
                onChange={(event) => setCode(event.target.value.trim())}
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-base outline-none focus:border-slate-500"
                placeholder="123456"
                required
              />
            </label>

            <button
              type="submit"
              disabled={isBusy || !factorId}
              aria-busy={isBusy}
              className="flex w-full items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-400"
            >
              {isBusy && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden />
              )}
              {isVerifying && !isNavigating ? 'Verifying code…' : isNavigating ? 'Redirecting…' : 'Verify code'}
            </button>
          </form>
        )}

        <div className="mt-6 border-t border-slate-200 pt-4 text-center text-sm">
          <a href="/mfa/recovery" className="font-medium text-slate-700 underline hover:text-slate-900">
            Lost access to authenticator?
          </a>
        </div>
      </div>
    </div>
  );
}
