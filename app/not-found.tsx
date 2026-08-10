import styles from "./status.module.css";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className={styles.shell}>
      <section className={styles.panel}>
        <div className={styles.mark}>404</div>
        <p className={styles.eyebrow}>UNKNOWN OBSERVATORY ROUTE</p>
        <h1>This surface does not exist.</h1>
        <p>Return to the unified run overview. A telemetry connection in the current URL will remain available when navigating within the application.</p>
        <div className={styles.actions}><Link href="/">OPEN OBSERVATORY</Link></div>
      </section>
    </main>
  );
}
