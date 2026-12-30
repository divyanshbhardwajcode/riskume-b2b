import type { ReactNode } from 'react';

export function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-2xl font-semibold">Risk-Ume</h1>
      <p className="mt-2">Resume claims, checked against evidence.</p>
      {children}
    </main>
  );
}
