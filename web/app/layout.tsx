import type { Metadata } from "next";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import SignOut from "@/components/SignOut";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pre-Ship Match Check",
  description: "Catch a coin/order mismatch before the box is sealed, and confirm it again on arrival.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  return (
    <html lang="en">
      <body>
        <header className="no-print border-b border-stone-200 dark:border-stone-800">
          <nav className="mx-auto flex max-w-5xl items-center gap-4 px-4 py-3 text-sm">
            <Link href="/" className="font-semibold">Pre-Ship Match Check</Link>
            {s?.role === "seller" && <Link href="/orders" className="text-stone-600 hover:underline dark:text-stone-300">Orders</Link>}
            {(s?.role === "intake" || s?.role === "admin") && <Link href="/intake" className="text-stone-600 hover:underline dark:text-stone-300">Intake queue</Link>}
            <span className="ml-auto text-stone-500">{s ? `${s.email} (${s.role})` : "demo build, fake data"}</span>
            {s && <SignOut />}
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
        <footer className="no-print mx-auto max-w-5xl px-4 pb-8 text-xs text-stone-500">
          Demo with fake accounts and public photos. Not affiliated with any grading service or marketplace.
        </footer>
      </body>
    </html>
  );
}
