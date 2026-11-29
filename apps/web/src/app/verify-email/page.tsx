import type { Metadata } from "next";
import { Suspense } from "react";
import { VerifyEmail } from "@/components/account-recovery";

export const metadata: Metadata = { title: "Confirm your email" };

export default function VerifyEmailPage() {
  return (
    <Suspense>
      <VerifyEmail />
    </Suspense>
  );
}
