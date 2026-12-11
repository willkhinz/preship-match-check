"use client";
export default function SignOut() {
  return (
    <button className="text-stone-500 underline" onClick={async () => { await fetch("/api/login", { method: "DELETE" }); location.href = "/login"; }}>
      Sign out
    </button>
  );
}
