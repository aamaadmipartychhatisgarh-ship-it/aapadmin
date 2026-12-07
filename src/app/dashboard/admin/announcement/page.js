"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ROLES, roleOf, normalizeRole } from "@/lib/permissions";
import { usePageGuard } from "@/components/usePageGuard";
import LetterEditor from "@/components/letters/LetterEditor";
import AnnouncementTabs from "@/components/letters/AnnouncementTabs";

// Announcement — party-letterhead announcements / letters / forms with PDF export. Super Admin and State Admin by role;
// anyone else through a Page Access grant of "announcement_letters" (the API enforces the same key).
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
  return <div className="space-y-3"><AnnouncementTabs /><LetterEditor /></div>;
}
