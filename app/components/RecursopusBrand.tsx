import styles from "./RecursopusBrand.module.css";

export function RecursopusBrand() {
  return (
    <div className={styles.brand} aria-label="Recursopus">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/recursopus.svg" alt="" />
      <span className={styles.copy}>
        <b>RECURSOPUS</b>
      </span>
    </div>
  );
}

export default RecursopusBrand;
