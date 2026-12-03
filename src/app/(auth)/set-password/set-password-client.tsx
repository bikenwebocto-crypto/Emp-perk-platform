"use client";
import { RequiredMark } from '@/components/ui/info-tip'
import { useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { clearClientSession } from "@/lib/auth/clear-client-session";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LoginLayoutRenderer } from "@/components/login-layouts";
import { PasswordRules } from "@/components/shared/password-rules";
import { getPasswordError } from "@/lib/validation/credentials";
import type { PublicBranding } from "@/features/admin/settings/login-branding/services/login-branding.service";

/** Email from an invite token, for display only (the server verifies the token). */
function emailFromToken(token: string): string | null {
  try {
    const body = (token.split(".")[0] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    const email = JSON.parse(atob(body))?.email;
    return typeof email === "string" ? email : null;
  } catch {
    return null;
  }
}

interface SetPasswordClientProps {
  branding: PublicBranding;
}

export function SetPasswordClient({ branding }: SetPasswordClientProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Employees cannot sign in on the web, so they stay here and are sent to the app.
  const [useMobileApp, setUseMobileApp] = useState(false);

  // Invite links (/auth/invite) pass their signed token as `t`; the server
  // checks it and spends it only when the password is saved. Other flows
  // (/auth/confirm) arrive with a one-time Supabase session instead.
  const inviteToken = useSearchParams().get("t");

  useEffect(() => {
    if (inviteToken) {
      setEmail(emailFromToken(inviteToken));
      setChecking(false);
      return;
    }
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) {
        router.replace("/login?error=link_invalid");
        return;
      }
      setEmail(data.user.email ?? null);
      setChecking(false);
    });
  }, [router, inviteToken]);

  const passwordError = getPasswordError(password);
  const mismatch = confirmPassword.length > 0 && password !== confirmPassword;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (passwordError) return setError(passwordError);
    if (password !== confirmPassword) return setError("Passwords do not match.");

    setSubmitting(true);
    if (inviteToken) {
      try {
        const res = await fetch("/api/auth/invite/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ t: inviteToken, password }),
        });
        const json = await res.json().catch(() => null);
        const code = json?.error?.code;
        if (code === "LINK_USED" || code === "LINK_INVALID") {
          router.replace(`/login?error=link_invalid${email ? `&email=${encodeURIComponent(email)}` : ""}`);
          return;
        }
        if (!res.ok || !json?.success) throw new Error(json?.error?.message ?? "Failed to set password.");
        if (json.data?.kind === "employee") {
          setUseMobileApp(true);
          return;
        }
        const params = new URLSearchParams({ notice: "password_set" });
        if (email) params.set("email", email);
        router.replace(`/login?${params.toString()}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to set password.");
        setSubmitting(false);
      }
      return;
    }

    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      // Drop the one-time invite session; the user signs in with the new password.
      await supabase.auth.signOut();
      clearClientSession(queryClient);
      const params = new URLSearchParams({ notice: "password_set" });
      if (email) params.set("email", email);
      router.replace(`/login?${params.toString()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to set password.");
      setSubmitting(false);
    }
  };

  return (
    <LoginLayoutRenderer
      branding={{
        ...branding,
        heading: useMobileApp ? "Welcome to Perks & More" : "Set your password",
        description: useMobileApp
          ? "Your account is ready"
          : email ? `Choose a password for ${email}` : "Choose a password for your account",
      }}
    >
      {error && (
        <div className="mb-4 flex w-full items-center gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="w-full max-w-sm">
        {useMobileApp ? (
          <div className="rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-700">
            Your password has been set. Open the Perks &amp; More mobile app and sign in
            {email ? ` with ${email}` : ""}.
          </div>
        ) : checking ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="set-password" className="text-sm font-medium">
                Password<RequiredMark />
              </label>
              <div className="relative">
                <Input
                  id="set-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  className="pr-10"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <PasswordRules password={password} />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="set-password-confirm" className="text-sm font-medium">
                Confirm password<RequiredMark />
              </label>
              <Input
                id="set-password-confirm"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                aria-invalid={mismatch}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              {mismatch && <p className="text-xs text-red-600">Passwords do not match.</p>}
            </div>
            <Button
              type="submit"
              className="w-full"
              disabled={submitting || !!passwordError || password !== confirmPassword}
            >
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Set password
            </Button>
          </form>
        )}
      </div>
    </LoginLayoutRenderer>
  );
}
