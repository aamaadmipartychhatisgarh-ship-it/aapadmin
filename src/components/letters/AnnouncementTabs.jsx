"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Megaphone, BookOpenText, ClipboardList } from "lucide-react";

// Sub-pages of Announcement: the letter editor, Announcement Pending and the Announcement Register.
const TABS = [
  { href: "/dashboard/admin/announcement", label: "Announcement Letters", icon: Megaphone, testId: "ann-tab-letters" },
  { href: "/dashboard/admin/announcement/pending", label: "Announcement Pending", icon: ClipboardList, testId: "ann-tab-pending" },
  { href: "/dashboard/admin/announcement/register", label: "Announcement Register", icon: BookOpenText, testId: "ann-tab-register" },
];
export default function AnnouncementTabs() {
  const path = usePathname();
  return (
    <div className="flex items-center gap-1.5 flex-wrap" data-testid="announcement-tabs">
      {TABS.map(({ href, label, icon: Icon, testId }) => {
        const on = href === TABS[0].href ? path === href : path.startsWith(href);
        return (
          <Link key={href} href={href} data-testid={testId}
            className={`h-9 px-3.5 rounded-lg text-sm font-semibold inline-flex items-center gap-1.5 no-underline border ${on ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50"}`}>
            <Icon size={15} /> {label}
          </Link>
        );
      })}
    </div>
  );
}
