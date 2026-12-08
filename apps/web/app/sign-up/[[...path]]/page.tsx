import { redirect } from "next/navigation";
import { ClerkSignUp } from "@/components/login/ClerkSignUp";
import { BrandLockup } from "@/components/brand/BrandMark";
import { config } from "@/lib/config";

export default function SignUpPage() {
  if (config.authMode() !== "clerk") redirect("/login");
  return (
    <main
      className="flex min-h-screen flex-col items-center justify-center px-4 py-10"
      style={{ background: "linear-gradient(180deg, #04595A 0%, #043C3C 55%, #031616 100%)" }}
    >
      <div className="mb-6">
        <BrandLockup size="lg" className="text-white" />
      </div>
      <ClerkSignUp />
    </main>
  );
}