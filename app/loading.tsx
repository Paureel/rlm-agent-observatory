import styles from "./status.module.css";

export default function Loading() {
  return (
    <main className={styles.shell} aria-busy="true" aria-live="polite">
      <section className={styles.panel}>
        <div className={styles.mark}>RLM</div>
        <p className={styles.eyebrow}>RLM AGENT OBSERVATORY</p>
        <h1>Preparing the investigation surface.</h1>
        <p>Restoring the application shell and local project index.</p>
        <div className={styles.loader} />
      </section>
    </main>
  );
}
