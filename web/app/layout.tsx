import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = {
  title: 'ADHD Coffee Time | Focus History',
  description: 'A quiet, private focus history dashboard for all your connected PCs.',
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ja"><body>{children}</body></html>;
}
