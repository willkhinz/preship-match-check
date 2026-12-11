"use client";
import { useEffect, useState } from "react";

interface U { id: string; email: string; role: string }

export default function Login() {
  const [users, setUsers] = useState<U[]>([]);
  useEffect(() => { fetch("/api/demo-users").then((r) => r.json()).then((d) => setUsers(d.users ?? [])); }, []);
  async function go(id: string) {
    const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId: id }) });
    if (r.ok) location.href = "/";
  }
  return (
    <div className="max-w-lg space-y-4">
      <h1 className="text-2xl font-semibold">Sign in with a demo account</h1>
      <p className="text-sm text-stone-600 dark:text-stone-400">
        There are no passwords because there is no real data. Sellers prepare shipments; intake staff check what arrives.
      </p>
      <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
        {users.map((u) => (
          <li key={u.id}>
            <button onClick={() => go(u.id)} className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-stone-100 dark:hover:bg-stone-900">
              <span>{u.email}</span><span className="rounded-full bg-stone-200 px-2 py-0.5 text-xs dark:bg-stone-800">{u.role}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
