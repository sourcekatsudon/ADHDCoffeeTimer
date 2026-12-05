import { auth, signIn, signOut } from '../auth';
import Dashboard from './dashboard';
import { storeReady } from '../lib/store';

export const dynamic = 'force-dynamic';

function Cup({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M9 19h26v8a13 13 0 0 1-26 0v-8Z" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round"/>
    <path d="M35 21h3a5 5 0 0 1 0 10h-3M7 42h34M18 13c-3-4 3-5 0-9M27 13c-3-4 3-5 0-9"
      stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/>
    <path d="M12 23h20" stroke="#dfae74" strokeWidth="2" strokeLinecap="round"/>
  </svg>;
}

export default async function Home() {
  const user = (await auth())?.user as { id?: string } | undefined;
  const ready = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET && process.env.AUTH_SECRET);
  return (
    <main className="page">
      <header className="site-header">
        <a className="brand" href="/" aria-label="ADHD Coffee Time Focus ホーム">
          <Cup className="brand-symbol"/>
          <span>ADHD Coffee Time<span className="brand-focus">Focus</span></span>
        </a>
        {user?.id && <details className="account-menu">
          <summary className="account-icon" aria-label="アカウント">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="8" r="3.3"/><path d="M5.5 20v-2.1a6.5 6.5 0 0 1 13 0V20"/>
            </svg>
            <i className="account-online" aria-hidden="true"/>
          </summary>
          <div className="account-popover">
            <span className="account-caption"><i/>ログイン中</span>
            <form action={async () => { 'use server'; await signOut(); }}>
              <button className="account-logout" type="submit">ログアウト <span aria-hidden="true">↗</span></button>
            </form>
          </div>
        </details>}
      </header>
      <div className="wrap">
        {!user?.id ? (
          <section className="hero">
            <div className="hero-copy">
              <h1>あなたのペースで、<br/>積み重ねる。</h1>
              <p>どのPCで作業しても、集中の記録をひとつに。<br className="desktop-break"/>今日の小さな積み重ねを、いつでも振り返れます。</p>
              {ready ? <form action={async () => { 'use server'; await signIn('google', { redirectTo: '/' }); }}>
                <button className="google-button" type="submit">
                  <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#4285F4" d="M43.61 24.46c0-1.36-.12-2.66-.35-3.92H24v7.42h11a9.4 9.4 0 0 1-4.08 6.17v5.14h6.61c3.87-3.57 6.08-8.81 6.08-14.81Z"/>
                    <path fill="#34A853" d="M24 44c5.51 0 10.13-1.83 13.53-4.73l-6.61-5.14c-1.83 1.23-4.17 1.96-6.92 1.96-5.33 0-9.85-3.6-11.46-8.44H5.72v5.3A20 20 0 0 0 24 44Z"/>
                    <path fill="#FBBC05" d="M12.54 27.65A12 12 0 0 1 11.9 24c0-1.27.22-2.5.64-3.65v-5.3H5.72A20 20 0 0 0 4 24c0 3.23.77 6.28 2.14 8.95l6.4-5.3Z"/>
                    <path fill="#EA4335" d="M24 11.91c3 0 5.69 1.03 7.81 3.05l5.86-5.86A19.63 19.63 0 0 0 24 4 20 20 0 0 0 5.72 15.05l6.82 5.3c1.61-4.84 6.13-8.44 11.46-8.44Z"/>
                  </svg> Googleでログイン
                </button>
              </form> : <div className="setup">Googleログインの設定がまだ完了していません。</div>}
              <p className="hero-fine">入力内容や閲覧サイトは記録しません。<br/>履歴を閲覧できるのは、ログインしたあなた自身です。</p>
            </div>
            <div className="hero-art" aria-hidden="true">
              <svg viewBox="0 0 360 320" fill="none">
                <ellipse cx="181" cy="261" rx="133" ry="15" fill="#e8e2d8"/>
                <ellipse cx="181" cy="239" rx="139" ry="35" fill="#f4efe6" stroke="#c9b9a6" strokeWidth="1.5"/>
                <path d="M85 130h181v37c0 48-37 79-90 79s-91-31-91-79v-37Z" fill="#fffdf8" stroke="#776b5c" strokeWidth="2"/>
                <path d="M266 145h15a26 26 0 1 1-17 48" stroke="#776b5c" strokeWidth="2"/>
                <ellipse cx="175.5" cy="130" rx="90.5" ry="24" fill="#d4b18c" stroke="#776b5c" strokeWidth="2"/>
                <ellipse cx="175.5" cy="133" rx="77" ry="16" fill="#a77751"/>
                <path d="M126 135c25-14 76-15 99-3" stroke="#f2d7b5" strokeWidth="3" strokeLinecap="round"/>
                <path d="M143 88c-20-24 22-34 4-61M194 88c-20-24 22-34 4-61" stroke="#b2a294" strokeWidth="2" strokeLinecap="round" strokeDasharray="4 7"/>
                <path d="m283 79 4 10 10 4-10 4-4 10-4-10-10-4 10-4 4-10ZM63 188l3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8Z" fill="#d6aa68"/>
              </svg>
              <span>ひと息つきながら。</span>
            </div>
          </section>
        ) : <Dashboard storageConfigured={storeReady()} />}
      </div>
      <footer className="site-footer"><span>ADHD Coffee Time</span><span>あなたの記録は、あなたのもの。</span></footer>
    </main>
  );
}
