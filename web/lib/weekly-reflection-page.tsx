import Link from "next/link";

export const WEEKLY_REFLECTION_NAV = [
  { href: "/admin/weekly-reflection", label: "Schedule & next post" },
  { href: "/admin/weekly-reflection/quotes", label: "Quote pool" },
  { href: "/admin/weekly-reflection/message", label: "Post message" },
] as const;

/** Heading and section nav shared by the three pages. */
export function WeeklyReflectionShell({
  current,
  description,
  children,
}: {
  current: (typeof WEEKLY_REFLECTION_NAV)[number]["href"];
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 p-8">
      <div>
        <Link href="/admin" className="text-sm text-muted-foreground hover:underline">
          ← Back to Admin
        </Link>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Weekly Reflection</h1>
        <p className="text-muted-foreground">{description}</p>
      </div>
      <nav aria-label="Weekly Reflection sections" className="flex flex-wrap gap-2">
        {WEEKLY_REFLECTION_NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={item.href === current ? "page" : undefined}
            className={`rounded-full px-3 py-1 text-sm ${
              item.href === current ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"
            }`}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {children}
    </main>
  );
}
