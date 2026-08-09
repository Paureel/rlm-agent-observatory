import styles from "./progress.module.css";

const tracks = [
  { name: "Control surface", owner: "Primary", state: "Integrated", detail: "Shell, inspector, activity stream" },
  { name: "Circular topology", owner: "Topology", state: "Complete", detail: "Radial 5-layer agent graph" },
  { name: "Execution timeline", owner: "Timeline", state: "Complete", detail: "Live task spans and filters" },
  { name: "Prime telemetry", owner: "Runtime", state: "Complete", detail: "Live Luna/max daemon stream, redaction, provenance" },
  { name: "Visual critic", owner: "Fresh pass", state: "Complete", detail: "Blind winner · Datadog-best bar passed" },
];

export const metadata = {
  title: "Build Progress",
};

export default function ProgressPage() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.brand}>
          {/* The bundled SVG is already optimized and must inherit the dashboard filter. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/prime-butterfly.svg" alt="" />
          <span>PRIME / BUILD CONTROL</span>
        </div>
        <div className={styles.live}><i /> BUILD WAVE 05 · COMPLETE</div>
      </header>

      <section className={styles.hero}>
        <p className={styles.eyebrow}>OBSERVABILITY COMMAND CENTER</p>
        <h1>Turning a deep agent run<br />into one legible system.</h1>
        <p className={styles.summary}>
          The command center passed its final blind product review. Circular five-layer
          topology, synchronized causal replay, navigable traces, activity filtering,
          and the source-accurate Prime daemon path are validated under a real Luna/max run.
        </p>
        <div className={styles.meter} aria-label="Build progress, 100 percent">
          <span style={{ width: "100%" }} />
        </div>
        <div className={styles.meterLabel}><b>100%</b><span>Release gate passed</span></div>
      </section>

      <section className={styles.tracks} aria-label="Work tracks">
        <div className={styles.sectionHeader}>
          <span>WORK TRACKS</span>
          <span>UPDATED LIVE</span>
        </div>
        {tracks.map((track, index) => (
          <article className={styles.track} key={track.name}>
            <span className={styles.index}>{String(index + 1).padStart(2, "0")}</span>
            <div><h2>{track.name}</h2><p>{track.detail}</p></div>
            <span className={styles.owner}>{track.owner}</span>
            <span className={`${styles.state} ${styles[track.state.toLowerCase()]}`}><i />{track.state}</span>
          </article>
        ))}
      </section>

      <aside className={styles.note}>
        <span>FINAL VERDICT</span>
        <p>Prime won the blind comparison and met the Datadog-best bar within the daemon telemetry and strict-redaction boundary.</p>
      </aside>
    </main>
  );
}
