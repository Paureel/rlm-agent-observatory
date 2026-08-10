"use client";

import styles from "./status.module.css";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main className={styles.shell}>
          <section className={styles.panel} role="alert">
            <div className={styles.mark}>!</div>
            <p className={styles.eyebrow}>APPLICATION SHELL ERROR</p>
            <h1>The observatory could not start.</h1>
            <p>No command was sent to Prime Agent. Retry the shell or restart the local observatory process.</p>
            <div className={styles.actions}><button onClick={reset}>RETRY APPLICATION</button><button onClick={() => window.location.assign("/")}>RELOAD</button></div>
          </section>
        </main>
      </body>
    </html>
  );
}
