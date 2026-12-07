"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ROLES, roleOf, normalizeRole } from "@/lib/permissions";
import { usePageGuard } from "@/components/usePageGuard";
import AnnouncementTabs from "@/components/letters/AnnouncementTabs";
import AnnouncementRegister from "@/components/letters/AnnouncementRegister";

// Announcement Register — sub-page of Announcement (same access: Super Admin / State Admin, or the "announcement_letters"
// Page Access grant; the API enforces the same key).
export default function Page() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const role = session ? normalizeRole(roleOf(session)) : null;
  const { ready, allowed } = usePageGuard("announcement_letters", role === ROLES.SUPER_ADMIN || role === ROLES.STATE_ADMIN);
  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);
  if (!ready || !allowed) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  return <div className="space-y-3"><div className="no-print"><AnnouncementTabs /></div><AnnouncementRegister /></div>;
}
