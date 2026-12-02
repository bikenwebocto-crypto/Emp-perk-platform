"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

interface CancellationRequest {
  id: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reason: string;
  createdAt: string;
}

/** Pending company cancellation request with approve / reject (super admin review). */
export function CancellationRequestBanner({
  companyId,
  canReview,
  onReviewed,
}: {
  companyId: string;
  canReview: boolean;
  onReviewed?: () => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const key = ["admin", "company-cancellation-requests", companyId];

  const { data } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const res = await fetch(`/api/admin/company-cancellation-requests?companyId=${encodeURIComponent(companyId)}`);
      const body = await res.json();
      if (!res.ok || !body.success) throw new Error(body.error?.message ?? "Failed to load cancellation requests");
      return body.data as CancellationRequest[];
    },
  });

  const review = useMutation({
    mutationFn: async (input: { id: string; decision: "APPROVED" | "REJECTED" }) => {
      const res = await fetch(`/api/admin/company-cancellation-requests/${input.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: input.decision, reviewNote: note.trim() || undefined }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) throw new Error(body.error?.message ?? "Failed to review request");
      return body;
    },
    onSuccess: () => {
      setNote("");
      setError(null);
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: ["admin", "companies"] });
      onReviewed?.();
    },
    onError: (e: Error) => setError(e.message),
  });

  const pending = data?.find((r) => r.status === "PENDING");
  if (!pending) return null;

  return (
    <Card className="border-destructive/40">
      <CardContent className="space-y-3 pt-6">
        <div className="flex items-center gap-2 text-sm font-medium text-destructive">
          <AlertTriangle className="h-4 w-4" /> Cancellation requested
        </div>
        <p className="text-sm">
          The company asked to cancel on {new Date(pending.createdAt).toLocaleDateString("en-GB")}. It stays active until you approve.
        </p>
        <p className="rounded-md bg-muted p-3 text-sm">{pending.reason}</p>
        {canReview ? (
          <>
            <textarea
              rows={2}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              placeholder="Review note (optional, shown to the company on rejection)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                disabled={review.isPending}
                onClick={() => review.mutate({ id: pending.id, decision: "REJECTED" })}
              >
                Reject
              </Button>
              <Button
                variant="destructive"
                disabled={review.isPending}
                onClick={() => review.mutate({ id: pending.id, decision: "APPROVED" })}
              >
                Approve cancellation
              </Button>
            </div>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Only a Super Admin can review this request.</p>
        )}
      </CardContent>
    </Card>
  );
}
