"use client";

import { useEffect } from "react";
import styles from "./status.module.css";

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("RLM Agent Observatory render failure", { message: error.message, digest: error.digest });
  }, [error]);

  return (
    <main className={styles.shell}>
      <section className={styles.panel} role="alert">
        <div className={styles.mark}>!</div>
        <p className={styles.eyebrow}>RECOVERABLE APPLICATION ERROR</p>
        <h1>This view could not be rendered.</h1>
        <p>The live Prime run was not modified. Retry the view; if the problem continues, preserve a redacted reproduction and run the repository release checks.</p>
        <div className={styles.actions}><button onClick={reset}>RETRY VIEW</button><button onClick={() => window.location.assign("/")}>RETURN TO OVERVIEW</button></div>
      </section>
    </main>
  );
}
